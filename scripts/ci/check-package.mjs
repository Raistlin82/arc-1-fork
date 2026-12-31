#!/usr/bin/env node
/**
 * The last command of the Build stage of the SAP Continuous Integration and Delivery job (.sap_cid/config.yaml), with plain
 * Node and no dependency: stops the job on an archive that is not there, holds anything unexpected or does not say its commit,
 * before the Release stage hands it to SAP Cloud Transport Management. Its messages are in Italian because the product owner
 * reads them in the build log.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

/** Four times the archive of 23/12/2026 (2.5 MB): room to grow, and far below one with a binary of the job (40 MB). */
const MAX_BYTES = 10 * 1024 * 1024;
const SERVER = 'arc1-mcp-server/data.zip';
const OUTER = new Set(['META-INF/MANIFEST.MF', 'META-INF/mtad.yaml', 'xs-security.json', SERVER]);
const NEEDED = ['bin/start-cf.sh', 'dist/build.json', 'dist/index.js', 'package.json', 'package-lock.json'];
/** The files of the server: compiled code, launchers and package data. Anything else stops the job. */
const ALLOWED = /^(LICENSE|package\.json|package-lock\.json|plugin\.json|prepare\.mjs|bin\/[\w-]+\.(js|sh)|dist\/.+)$/;
const PRIVATE = /(^|\/)\.|service-key|\.(key|pem|p12|pfx|pse|jks|keystore|mtaext)$/i;

/** The .mtar of the job: SAP documents no path, mbt uses mta_archives. */
function archives(root) {
  for (const dir of ['mta_archives', '.']) {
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
    `Pacchetto ${basename(path)}: commit ${commit}, ${bytes.length} byte, sha256 ${createHash('sha256').update(bytes).digest('hex')}, ${server.size} file controllati`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    check(process.cwd());
  } catch (error) {
    console.error(`ERRORE: ${error.message}`);
    process.exitCode = 1;
  }
}
