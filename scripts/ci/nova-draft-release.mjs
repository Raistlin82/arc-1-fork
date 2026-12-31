#!/usr/bin/env node
/**
 * Used only by the SAP Continuous Integration and Delivery job (.sap_cid/config.yaml), with plain Node and no dependency:
 *   check    last command of the Build stage: stops the job on an archive that is not there, holds anything unexpected or does not say its commit,
 *            before the Release stage hands it to SAP Cloud Transport Management;
 *   prepare, upload   the draft release of 22/12/2026, which the job does not use since 31/12/2026 (transport instead):
 *            prepare puts the .mtar in `cloudcitransfer`, upload creates a DRAFT release in the company copy with a token.
 * It never publishes and never changes a release, a tag or an asset that exists: a person checks the draft and publishes it.
 * The messages are in Italian because the product owner reads them in the build log.
 *
 * The job works on a copy without .git, so the commit is not known there. `upload` finds it by comparing the files, both
 * ways, with the last commits of main in the company copy (git blob hashes): none that matches, or more than one that the
 * copy cannot tell apart, no draft.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const COPY = ['grendina-key2', 'nova-arc-1'].join('/');
const API = `https://api.github.com/repos/${COPY}`;
const UPLOADS = `https://uploads.github.com/repos/${COPY}`;
const TRANSFER = 'cloudcitransfer';
export const TOKEN_VARIABLE = 'NOVA_ARC1_RELEASE_TOKEN';
/** What the credential holds until the product owner pastes the token (SAP does not say what a missing credential does). */
const PLACEHOLDER = 'da-creare';
/** Four times the archive of 23/12/2026 (2.5 MB): room to grow, and far below one with a binary of the job (40 MB). */
const MAX_BYTES = 10 * 1024 * 1024;
const SERVER = 'arc1-mcp-server/data.zip';
const OUTER = new Set(['META-INF/MANIFEST.MF', 'META-INF/mtad.yaml', 'xs-security.json', SERVER]);
const NEEDED = ['bin/start-cf.sh', 'dist/build.json', 'dist/index.js', 'package.json', 'package-lock.json'];
/** The files of the server: compiled code, launchers and package data. Anything else stops the job. */
const ALLOWED = /^(LICENSE|package\.json|package-lock\.json|plugin\.json|prepare\.mjs|bin\/[\w-]+\.(js|sh)|dist\/.+)$/;
const PRIVATE = /(^|\/)\.|service-key|\.(key|pem|p12|pfx|pse|jks|keystore|mtaext)$/i;
const COMMITS = 10;
/** Names in the root that no commit has: each costs one call. */
const MAX_FOREIGN = 20;
/** Files the stash of the job leaves out (default excludes of Jenkins). */
const NOT_IN_STASH = new Set(['.gitignore', '.gitattributes', '.gitmodules']);
/** What the job itself writes next to the sources; no file of the repository may match (nova-draft-release.test.ts). */
const GENERATED =
  /(^|\/)node_modules\/|^(\.git|\.pipeline|cloudcitransfer|dist|mta_archives|\.husky\/_|\.[^/]*_mta_build_tmp)\/|^mta-server\/(?!README\.md$).|^(\.mvn|output\.json|piper|telemetry)(\/|$)|^skills\/sap-erp-clean-core-refactor\/knowledge\/clean-core-extensibility\/graphify-out\/|^[^/]+\.mtar$|^Makefile_[^/]*\.mta$/;
export const isGenerated = (path) => GENERATED.test(path);
/** Files npm, tsc or mbt read by themselves from the root: one that the commit does not have could change the archive. */
const BUILD_INPUT = /^(\.npmrc|npm-shrinkwrap\.json|node_modules|tsconfig.*|mta.*\.yaml|makefile|.*\.(gypi?|mtaext.*))$/i;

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

/** The files of a ZIP, name to content, from its central directory. mbt writes neither ZIP64 nor encryption. */
function unzip(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error('il file non è un archivio');
  const files = new Map();
  let at = bytes.readUInt32LE(end + 16);
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left--) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('il file non è un archivio intero');
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + size);
    if (files.has(name)) throw new Error(`nell’archivio c’è due volte ${name}`);
    if (!name.endsWith('/')) {
      files.set(name, () => (method === 0 ? data : inflateRawSync(data, { maxOutputLength: 200 * 1024 * 1024 })));
    }
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return files;
}

/** Stops on an archive that holds anything but the server, however it came in (scripts/ci/stage-mta-server.mjs). */
function checkContent(bytes) {
  if (bytes.length === 0 || bytes.length > MAX_BYTES) {
    throw new Error(`peso del .mtar inatteso: ${bytes.length} byte (massimo ${MAX_BYTES})`);
  }
  const outer = unzip(bytes);
  const refuse = (names) => {
    if (names.length === 0) return;
    const more = names.length > 10 ? ` e altri ${names.length - 10}` : '';
    throw new Error(`nel pacchetto ci sono file che non devono esserci: ${names.slice(0, 10).join(', ')}${more}`);
  };
  refuse([...outer.keys()].filter((name) => !OUTER.has(name)));
  for (const name of OUTER) if (!outer.has(name)) throw new Error(`nel pacchetto manca ${name}`);
  const server = unzip(outer.get(SERVER)());
  refuse([...server.keys()].filter((name) => !ALLOWED.test(name) || PRIVATE.test(name)));
  for (const name of NEEDED) if (!server.has(name)) throw new Error(`nel pacchetto manca ${name}`);
  return server;
}

/** The gate before the transport: unlike `prepare`, no archive is an error, and nothing is copied (one .mtar for SAP to find). */
export function check(root, log = console.error) {
  const path = archives(root);
  if (!path) throw new Error('alla fine dello stage Build il .mtar non c’è: niente da trasportare');
  const bytes = readFileSync(path);
  const server = checkContent(bytes);
  // without it nobody could tell which commit is installed after an import: the version may be the same
  const { commit } = JSON.parse(server.get('dist/build.json')().toString('utf8'));
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    throw new Error('il pacchetto non dice da quale commit viene (SAPCID_GIT_HEAD non è arrivata alla build): non si trasporta');
  }
  log(
    `Pacchetto ${basename(path)}: commit ${commit}, ${bytes.length} byte, sha256 ${digest('sha256', bytes)}, ${server.size} file controllati`,
  );
}

export function prepare(root, log = console.error) {
  const path = archives(root);
  if (!path) {
    log('ATTENZIONE: alla fine dello stage Build il .mtar non è visibile: lo cerca lo stage Release.');
    return;
  }
  const bytes = readFileSync(path);
  const count = checkContent(bytes).size;
  mkdirSync(join(root, TRANSFER), { recursive: true });
  const target = join(root, TRANSFER, basename(path));
  if (target !== path) copyFileSync(path, target);
  log(`Pacchetto ${basename(path)}: ${bytes.length} byte, sha256 ${digest('sha256', bytes)}, ${count} file controllati`);
}

/** The files of the job that are not generated, each with its git blob hash. */
function sources(root) {
  const found = new Map();
  const visit = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!isGenerated(`${path}/`)) visit(path);
      } else if (!isGenerated(path) && !NOT_IN_STASH.has(entry.name)) {
        const bytes = entry.isFile() ? readFileSync(join(root, path)) : undefined;
        found.set(path, bytes ? digest('sha1', `blob ${bytes.length}\0`, bytes) : 'not a file');
      }
    }
  };
  visit('');
  return found;
}

/**
 * The paths that differ between the files of the job and those of a commit, in either direction. A file or folder in the
 * root that SAP's job wrote there is not a difference: its name is none of the commit's, nothing of the build reads it and
 * main never had it (`everInMain`), so it says nothing about the commit; the archive takes a closed list of files anyway.
 */
async function differences(local, tree, everInMain) {
  const committed = new Map(
    tree.filter((entry) => entry.type !== 'tree' && !NOT_IN_STASH.has(basename(entry.path))).map((e) => [e.path, e.sha]),
  );
  const top = (path) => path.split('/')[0];
  const ownNames = new Set([...committed.keys()].map(top));
  const different = [];
  const foreign = new Set();
  for (const path of new Set([...committed.keys(), ...local.keys()])) {
    if (committed.get(path) === local.get(path)) continue;
    const name = top(path);
    if (ownNames.has(name) || BUILD_INPUT.test(name) || (await everInMain(name))) different.push(path);
    else foreign.add(name);
  }
  return { different, foreign };
}

/** Says what the Release stage sees, with or without a token: SAP does not document it. */
function describe(root, path, log) {
  const top = readdirSync(root).sort();
  log(path ? `Lo stage Release vede il pacchetto ${basename(path)}: ${lstatSync(path).size} byte` : 'ATTENZIONE: lo stage Release non vede il .mtar');
  log(top.includes('package.json') ? 'Vede package.json' : 'ATTENZIONE: lo stage Release non vede package.json');
  log(top.includes('src') ? `Vede i sorgenti: ${sources(root).size} file` : 'ATTENZIONE: lo stage Release non vede i sorgenti');
  // `dist` is expected: SAP hands the result of the build to the later stages, and nothing here reads it
  log(
    top.includes('node_modules')
      ? 'ATTENZIONE: vede node_modules, cioè la cartella dello stage Build. Non creare il token finché non è stato valutato'
      : 'Non vede node_modules: la cartella dello stage Build non arriva qui',
  );
  log(`Nomi nella cartella: ${top.join(' ')}`);
}

export async function upload(root, { env = process.env, fetchImpl = fetch, log = console.error } = {}) {
  const path = archives(root);
  describe(root, path, log);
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

  if (!path) throw new Error('il .mtar non è arrivato allo stage Release: bozza non creata');
  const bytes = readFileSync(path);
  checkContent(bytes);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('versione di package.json inattesa');

  // newest first; commits with the same tree have the same files, so the newest of them stands for all (a merge that
  // changes nothing); different trees the copy cannot tell apart differ in what the stash leaves out
  const local = sources(root);
  const known = new Map();
  const everInMain = async (name) => {
    if (!known.has(name)) {
      if (known.size >= MAX_FOREIGN) throw new Error(`troppi nomi estranei nella cartella del job: ${[...known.keys()].join(', ')}`);
      const query = `sha=main&per_page=1&path=${encodeURIComponent(name)}`;
      known.set(name, (await call(`${API}/commits?${query}`)).length > 0);
    }
    return known.get(name);
  };
  const extra = new Set();
  const matching = new Map();
  let nearest;
  for (const candidate of await call(`${API}/commits?sha=main&per_page=${COMMITS}`)) {
    const treeSha = candidate.commit.tree.sha;
    if (matching.has(treeSha)) continue;
    const { tree, truncated } = await call(`${API}/git/trees/${treeSha}?recursive=1`);
    if (truncated) throw new Error('GitHub ha troncato l’elenco dei file: il commit non si può controllare');
    const { different, foreign } = await differences(local, tree, everInMain);
    if (tree.length > 0 && different.length === 0) {
      matching.set(treeSha, candidate.sha);
      for (const name of foreign) extra.add(name);
    } else if (!nearest || different.length < nearest.different.length) nearest = { sha: candidate.sha, different };
  }
  if (matching.size > 1) {
    const commits = [...matching.values()].map((sha) => sha.slice(0, 12)).join(', ');
    throw new Error(`i sorgenti del job sono uguali a quelli di più commit (${commits}): bozza non creata`);
  }
  const [commit] = matching.values();
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    const near = nearest
      ? `. Il più vicino è ${nearest.sha.slice(0, 12)}, con ${nearest.different.length} file diversi: ${nearest.different.slice(0, 10).join(', ')}`
      : '';
    throw new Error(`i sorgenti del job non sono quelli di uno degli ultimi ${COMMITS} commit di main: bozza non creata${near}`);
  }

  if (extra.size > 0) log(`Ignorati, scritti dal job e mai stati in main: ${[...extra].join(', ')}`);

  const name = `nova-arc1-${version}-${commit.slice(0, 12)}`;
  const file = `${name}.mtar`;
  const sha256 = digest('sha256', bytes);

  // drafts are only in the list, not under /releases/tags
  const sameName = async () => {
    const found = [];
    for (let page = 1; ; page++) {
      const releases = await call(`${API}/releases?per_page=100&page=${page}`);
      found.push(...releases.filter((release) => release.tag_name === name || release.name === name));
      if (releases.length < 100) return found;
    }
  };
  const double = (count) =>
    new Error(`ci sono ${count} release o bozze con il nome ${name}: non pubblicarne nessuna, cancellare le bozze e rilanciare il job`);
  const existing = await sameName();
  if (existing.length > 1) throw double(existing.length);
  if (existing.length === 1) {
    const complete = [file, `${file}.sha256`].every((asset) =>
      existing[0].assets?.some((a) => a.name === asset && a.state === 'uploaded'),
    );
    if (!complete) throw new Error(`la release ${name} esiste già ma è incompleta: una persona la guarda e la cancella`);
    log(`La release ${name} esiste già (${existing[0].draft ? 'bozza' : 'pubblicata'}): non è stata toccata.`);
    return { created: false, name };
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

  // two builds of the same commit at once: neither goes on, before any file is uploaded
  const now = await sameName();
  if (now.length > 1) throw double(now.length);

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
  const action = { check, prepare, upload }[process.argv[2]];
  try {
    if (!action) throw new Error('uso: nova-draft-release.mjs check|prepare|upload');
    await action(process.cwd());
  } catch (error) {
    console.error(`ERRORE: ${error.message}`);
    process.exitCode = 1;
  }
}
