#!/usr/bin/env node
/**
 * Used only by the SAP Continuous Integration and Delivery job (.sap_cid/config.yaml), with plain Node and no dependency:
 *   prepare  last command of the Build stage: puts the .mtar in `cloudcitransfer`, the folder SAP hands to later stages;
 *   upload   Release stage, the only one that receives the token: creates a DRAFT release in the company copy.
 * It never publishes and never changes a release, a tag or an asset that exists: a person checks the draft and publishes it.
 * The messages are in Italian because the product owner reads them in the build log.
 *
 * The job works on a copy without .git, so the commit is not known there. `upload` finds it by comparing every file with
 * the last commits of main in the company copy (git blob hashes); no commit that matches, no draft.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const COPY = ['grendina-key2', 'nova-arc-1'].join('/');
const API = `https://api.github.com/repos/${COPY}`;
const UPLOADS = `https://uploads.github.com/repos/${COPY}`;
const TRANSFER = 'cloudcitransfer';
export const TOKEN_VARIABLE = 'NOVA_ARC1_RELEASE_TOKEN';
/** What the credential holds until the product owner pastes the token (SAP does not say what a missing credential does). */
const PLACEHOLDER = 'da-creare';
const MAX_BYTES = 50 * 1024 * 1024;
const COMMITS = 10;
/** Files the stash of the job leaves out (default excludes of Jenkins). */
const NOT_IN_STASH = new Set(['.gitignore', '.gitattributes', '.gitmodules']);

const digest = (algorithm, ...parts) => {
  const hash = createHash(algorithm);
  for (const part of parts) hash.update(part);
  return hash.digest('hex');
};

/** The .mtar files the job may have left: SAP documents no path, mbt uses mta_archives, the transfer folder is ours. */
function archives(root) {
  for (const dir of [TRANSFER, 'mta_archives', '.']) {
    const path = join(root, dir);
    if (!existsSync(path)) continue;
    const found = readdirSync(path).filter((name) => name.endsWith('.mtar'));
    if (found.length > 1) throw new Error(`più di un .mtar in ${dir}: ${found.join(', ')}`);
    if (found.length === 1) return join(path, found[0]);
  }
  return undefined;
}

export function prepare(root, log = console.error) {
  const path = archives(root);
  if (!path) {
    log('ATTENZIONE: alla fine dello stage Build il .mtar non è visibile: lo cerca lo stage Release.');
    return;
  }
  const bytes = readFileSync(path);
  mkdirSync(join(root, TRANSFER), { recursive: true });
  const target = join(root, TRANSFER, basename(path));
  if (target !== path) copyFileSync(path, target);
  log(`Pacchetto ${basename(path)}: ${bytes.length} byte, sha256 ${digest('sha256', bytes)}`);
}

/** Whether the files in `root` are those of a commit, given its tree as the GitHub API lists it. */
function sameFiles(root, tree) {
  return tree
    .filter((entry) => entry.type === 'blob' && !NOT_IN_STASH.has(basename(entry.path)))
    .every((entry) => {
      const path = join(root, entry.path);
      if (!existsSync(path) || !lstatSync(path).isFile()) return false;
      const bytes = readFileSync(path);
      return digest('sha1', `blob ${bytes.length}\0`, bytes) === entry.sha;
    });
}

export async function upload(root, { env = process.env, fetchImpl = fetch, log = console.error } = {}) {
  const token = (env[TOKEN_VARIABLE] ?? '').trim();
  if (token === '' || token === PLACEHOLDER) {
    log('BOZZA NON CREATA: la credenziale con il token GitHub non c’è ancora. La build è comunque valida.');
    return { created: false };
  }
  if (!token.startsWith('github_pat_')) {
    throw new Error('la credenziale non è un token GitHub a grana fine: bozza non creata');
  }

  const call = async (url, { method = 'GET', body, type = 'application/json', missing = false } = {}) => {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
        headers: {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'nova-arc1-draft-release',
          authorization: `Bearer ${token}`,
          ...(body ? { 'content-type': type } : {}),
        },
      });
    } catch (error) {
      // the cause may quote the request: only its code is said
      throw new Error(`GitHub non risponde (${method} ${new URL(url).pathname}): ${error?.cause?.code ?? error?.name}`);
    }
    if (missing && response.status === 404) return undefined;
    if (!response.ok) {
      throw new Error(`GitHub ha risposto ${response.status} a ${method} ${new URL(url).pathname}`);
    }
    return response.json();
  };

  const path = archives(root);
  if (!path) throw new Error('il .mtar non è arrivato allo stage Release: bozza non creata');
  const bytes = readFileSync(path);
  if (bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error(`peso del .mtar inatteso: ${bytes.length} byte`);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('versione di package.json inattesa');

  let commit;
  for (const candidate of await call(`${API}/commits?sha=main&per_page=${COMMITS}`)) {
    const { tree, truncated } = await call(`${API}/git/trees/${candidate.commit.tree.sha}?recursive=1`);
    if (truncated) throw new Error('GitHub ha troncato l’elenco dei file: il commit non si può controllare');
    if (tree.length > 0 && sameFiles(root, tree)) {
      commit = candidate.sha;
      break;
    }
  }
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    throw new Error(`i sorgenti del job non sono quelli di uno degli ultimi ${COMMITS} commit di main: bozza non creata`);
  }

  const name = `nova-arc1-${version}-${commit.slice(0, 12)}`;
  const file = `${name}.mtar`;
  const sha256 = digest('sha256', bytes);

  // drafts are only in the list, not under /releases/tags
  for (let page = 1; ; page++) {
    const releases = await call(`${API}/releases?per_page=100&page=${page}`);
    const existing = releases.find((release) => release.tag_name === name || release.name === name);
    if (existing) {
      const complete = [file, `${file}.sha256`].every((asset) =>
        existing.assets?.some((a) => a.name === asset && a.state === 'uploaded'),
      );
      if (!complete) throw new Error(`la release ${name} esiste già ma è incompleta: una persona la guarda e la cancella`);
      log(`La release ${name} esiste già (${existing.draft ? 'bozza' : 'pubblicata'}): non è stata toccata.`);
      return { created: false, name };
    }
    if (releases.length < 100) break;
  }
  if (await call(`${API}/git/ref/tags/${name}`, { missing: true })) {
    throw new Error(`il tag ${name} esiste già senza una release: bozza non creata`);
  }

  const body = [
    `Nova ARC-1 ${version}, costruito da SAP Continuous Integration and Delivery.`,
    '',
    `- commit: ${commit}`,
    `- file: ${file}`,
    `- sha256: ${sha256}`,
    `- peso: ${bytes.length} byte`,
  ].join('\n');
  const draft = await call(`${API}/releases`, {
    method: 'POST',
    body: JSON.stringify({ tag_name: name, target_commitish: commit, name, body, draft: true, prerelease: false }),
  });
  if (draft.draft !== true || !Number.isInteger(draft.id)) throw new Error('GitHub non ha creato una bozza: controllare subito');

  try {
    const add = (asset, content) =>
      call(`${UPLOADS}/releases/${draft.id}/assets?name=${encodeURIComponent(asset)}`, {
        method: 'POST',
        body: content,
        type: 'application/octet-stream',
      });
    const stored = await add(file, bytes);
    if (stored.size !== bytes.length || (stored.digest && stored.digest !== `sha256:${sha256}`)) {
      throw new Error('GitHub ha salvato un file diverso da quello costruito');
    }
    await add(`${file}.sha256`, `${sha256}  ${file}\n`);
  } catch (error) {
    throw new Error(`${error.message}. La bozza ${name} è rimasta incompleta: non pubblicarla, cancellarla`);
  }
  log(`BOZZA CREATA: ${name}\n  commit ${commit}\n  sha256 ${sha256}\n  peso ${bytes.length} byte\nUna persona la controlla e la pubblica.`);
  return { created: true, name, commit, sha256, size: bytes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = { prepare, upload }[process.argv[2]];
  try {
    if (!action) throw new Error('uso: nova-draft-release.mjs prepare|upload');
    await action(process.cwd());
  } catch (error) {
    console.error(`ERRORE: ${error.message}`);
    process.exitCode = 1;
  }
}
