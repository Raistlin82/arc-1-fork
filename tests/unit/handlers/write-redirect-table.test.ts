/**
 * No write tool says "done" when SAP answers one of its writes with a redirect or with its logon page.
 * Each row first runs against a healthy local SAP; then every write it sent is answered in turn with a redirect
 * (302, 307) or with HTTP 200 and the logon page, on both routes, and the caller must see an error.
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdtClient } from '../../../src/adt/client.js';
import { AdtApiError } from '../../../src/adt/errors.js';
import { AdtHttpClient } from '../../../src/adt/http.js';
import { unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG as WRITER } from '../../../src/extensions/nova-object-writer/config.js';
import { createNovaObjectWriterTools } from '../../../src/extensions/nova-object-writer/tools.js';
import { readConfig as retrofitConfig } from '../../../src/extensions/nova-retrofit/config.js';
import { createNovaRetrofitTools } from '../../../src/extensions/nova-retrofit/tools.js';
import { DEFAULT_CONFIG as NOTES } from '../../../src/extensions/nova-sap-notes/config.js';
import { createNovaSapNotesTools } from '../../../src/extensions/nova-sap-notes/tools.js';
import { DEFAULT_CONFIG as SPAU } from '../../../src/extensions/nova-spau/config.js';
import { createNovaSpauTools } from '../../../src/extensions/nova-spau/tools.js';
import { getToolRegistry, handleToolCall } from '../../../src/handlers/dispatch.js';
import { resetCachedFeatures, setCachedFeatures } from '../../../src/handlers/feature-cache.js';
import { registerPluginTool } from '../../../src/server/plugin-loader.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { featuresOff } from './handler-test-config.js';

const LOGON = '<!DOCTYPE html><html><body><form name="logonform" action="/sap/public/logon"></form></body></html>';
const LOCATION = '/logon?SAMLRequest=secret-value';
const fixture = (path: string) => readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8');
const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

type Answer = string | { status?: number; body?: string; type?: string; headers?: Record<string, string> };
type Request = { method: string; path: string; query: URLSearchParams; body: string };
/** `done`: the writes this SAP has carried out so far. */
type Sap = (request: Request, done: string[]) => Answer | undefined;
interface Row {
  name: string;
  tool: string;
  args: Record<string, unknown>;
  sap?: Sap;
  /** Package answered by ADT for the objects an extension checks. */
  packages?: (url: string) => string;
  /** Writes that may fail without an error, because SAP already confirmed what the caller asked. */
  afterConfirmed?: RegExp;
}

const LOCK =
  '<?xml version="1.0"?><asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><LOCK_HANDLE>LH</LOCK_HANDLE><CORRNR/><IS_LOCAL>X</IS_LOCAL></DATA></asx:values></asx:abap>';
const ACTIVATED = '<?xml version="1.0"?><chkl:messages xmlns:chkl="http://www.sap.com/abapxml/checklist"/>';
const ADTCORE = 'xmlns:adtcore="http://www.sap.com/adt/core"';
const task = (id: string, status = 'D') =>
  `<tm:task tm:number="${id}" tm:owner="DEV" tm:desc="t" tm:status="${status}"><tm:abap_object tm:pgmid="R3TR" tm:type="PROG" tm:name="ZOLD" tm:position="000001" tm:lock_status="X"/></tm:task>`;
const request = (status = 'D', taskStatus = 'D', attributes = '') =>
  `<?xml version="1.0"?><tm:root xmlns:tm="http://www.sap.com/cts/adt/tm"><tm:request tm:number="A4HK900100" tm:owner="DEV" tm:desc="r" tm:type="K" tm:status="${status}">${attributes}${task('A4HK900101', taskStatus)}</tm:request></tm:root>`;
const released = (done: string[], id: string) => (done.some((w) => w.includes(`${id}/newreleasejobs`)) ? 'R' : 'D');
const attribute = '<tm:attributes tm:attribute="Z_TICKET" tm:value="T1" tm:position="000001"/>';
const cts: Sap = ({ method, path }, done) => {
  if (path.endsWith('/system/components'))
    return '<feed><entry><id>SAP_BASIS</id><title>758;SP;00;SAP Basis</title></entry></feed>';
  if (method === 'PUT')
    return `<tm:root xmlns:tm="http://www.sap.com/cts/adt/tm" tm:number="A4HK900100" tm:useraction="addattribute"><tm:request>${attribute.replace(/ tm:position="\d+"/, '')}</tm:request></tm:root>`;
  if (method !== 'GET' || !path.includes('/cts/transportrequests')) return undefined;
  const attributed = done.some((w) => w.startsWith('PUT'));
  return request(released(done, 'A4HK900100'), released(done, 'A4HK900101'), attributed ? attribute : '');
};
const LOCK_FREE = '<ioc:inactiveObjects xmlns:ioc="http://www.sap.com/abapxml/inactiveCtsObjects"/>';
const release: Sap = (r, done) => {
  if (r.path.includes('inactiveobjects')) return LOCK_FREE;
  if (r.path.endsWith('/newreleasejobs')) {
    const id = r.path.split('/').at(-2);
    return fixture('xml/transport-release-report-success.xml').replaceAll('A4HK906303', id ?? '');
  }
  return cts(r, done);
};
const odata = (d: Record<string, unknown>) => ({ body: JSON.stringify({ d }), type: 'application/json', status: 201 });
const flp: Sap = ({ method, path }) =>
  method === 'DELETE'
    ? { status: 204 }
    : method === 'POST' && path.endsWith('/Catalogs')
      ? odata({ id: 'X-SAP-UI2-CATALOGPAGE:ZCAT', domainId: 'ZCAT', title: 't' })
      : odata({ id: 'ZGRP', pageId: 'ZGRP', instanceId: 'I1', title: 't', chipId: 'C' });
const abapgit: Sap = ({ method, path }, done) => {
  if (path === '/sap/bc/adt/abapgit/repos' && method === 'GET') {
    const xml = fixture('xml/abapgit-repos-v2.xml');
    return done.some((w) => w.startsWith('DELETE'))
      ? xml.replace(/<abapgitrepo:repository>[\s\S]*?<\/abapgitrepo:repository>/, '')
      : xml;
  }
  if (path.endsWith('/stage')) return fixture('xml/abapgit-staging.xml');
  if (path.endsWith('/pull') || path === '/sap/bc/adt/abapgit/repos')
    return fixture('xml/abapgit-objects.xml').replaceAll(/msgType>[EAX]</g, 'msgType>S<');
  if (method === 'DELETE') return { body: '' };
  return undefined;
};
const PUBLISHED =
  '<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><SEVERITY>OK</SEVERITY></DATA></asx:values></asx:abap>';
const binding: Sap = ({ method, path }, done) =>
  path.includes('publishjobs')
    ? PUBLISHED
    : method === 'GET' && path.includes('/bindings/')
      ? fixture('xml/publish-failure/active.xml').replace(
          'published="false"',
          `published="${done.some((w) => w.includes('/publishjobs'))}"`,
        )
      : undefined;
const nova = (service: string) => ({ service, contractVersion: 1, servicePackage: '$ZNOVA' });
const json = (body: unknown) => ({ body: JSON.stringify(body), type: 'application/json' });
const service = (url: string) => (url.includes('/oo/classes/') || url.includes('znova') ? '$ZNOVA' : 'SUPG');
const CLASS = `CLASS zcl_once DEFINITION PUBLIC.
  PUBLIC SECTION.
    METHODS run.
ENDCLASS.
CLASS zcl_once IMPLEMENTATION.
  METHOD run.
  ENDMETHOD.
ENDCLASS.`;

const ROWS: Row[] = [
  {
    name: 'SAPWrite create (with source)',
    tool: 'SAPWrite',
    args: { action: 'create', type: 'PROG', name: 'ZONCE', source: 'REPORT zonce.', package: '$TMP' },
  },
  {
    name: 'SAPWrite update',
    tool: 'SAPWrite',
    args: { action: 'update', type: 'PROG', name: 'ZONCE', source: 'REPORT zonce.' },
  },
  {
    name: 'SAPWrite delete',
    tool: 'SAPWrite',
    args: { action: 'delete', type: 'INTF', name: 'ZIF_ONCE' },
    afterConfirmed: / UNLOCK$/,
  },
  {
    name: 'SAPWrite edit_method',
    tool: 'SAPWrite',
    args: {
      action: 'edit_method',
      type: 'CLAS',
      name: 'ZCL_ONCE',
      method: 'run',
      source: '    WRITE 1.',
    },
    sap: ({ method, path }) => (method === 'GET' && path.endsWith('/source/main') ? CLASS : undefined),
  },
  {
    name: 'SAPWrite batch_create (2 objects, activated at the end)',
    tool: 'SAPWrite',
    args: {
      action: 'batch_create',
      package: '$TMP',
      activateAtEnd: true,
      objects: [
        { type: 'PROG', name: 'ZONCE1', source: 'REPORT zonce1.' },
        { type: 'PROG', name: 'ZONCE2', source: 'REPORT zonce2.' },
      ],
    },
  },
  {
    name: 'SAPWrite batch_create (2 objects, activated one by one)',
    tool: 'SAPWrite',
    args: {
      action: 'batch_create',
      package: '$TMP',
      objects: [
        { type: 'PROG', name: 'ZONCE1', source: 'REPORT zonce1.' },
        { type: 'PROG', name: 'ZONCE2', source: 'REPORT zonce2.' },
      ],
    },
  },
  { name: 'SAPActivate (one)', tool: 'SAPActivate', args: { type: 'PROG', name: 'ZONCE' } },
  {
    name: 'SAPActivate (group)',
    tool: 'SAPActivate',
    args: {
      objects: [
        { type: 'PROG', name: 'ZONCE1' },
        { type: 'PROG', name: 'ZONCE2' },
      ],
    },
  },
  {
    name: 'SAPTransport create',
    tool: 'SAPTransport',
    args: { action: 'create', description: 'x', package: 'ZPKG' },
    sap: (r, s) =>
      r.method === 'POST' ? { body: '/com.sap.cts/object_record/A4HK900100', type: 'text/plain' } : cts(r, s),
  },
  {
    name: 'SAPTransport release',
    tool: 'SAPTransport',
    args: { action: 'release', id: 'A4HK900101', timeoutSeconds: 1 },
    sap: release,
  },
  {
    name: 'SAPTransport release_recursive',
    tool: 'SAPTransport',
    args: { action: 'release_recursive', id: 'A4HK900100', timeoutSeconds: 1 },
    sap: release,
  },
  {
    name: 'SAPTransport delete (recursive, locked objects removed)',
    tool: 'SAPTransport',
    args: { action: 'delete', id: 'A4HK900100', recursive: true, removeLockedObjects: true },
    sap: cts,
  },
  {
    name: 'SAPTransport reassign (recursive)',
    tool: 'SAPTransport',
    args: { action: 'reassign', id: 'A4HK900100', owner: 'OTHER', recursive: true },
    sap: cts,
  },
  {
    name: 'SAPTransport remove_object',
    tool: 'SAPTransport',
    args: { action: 'remove_object', id: 'A4HK900100', pgmid: 'R3TR', type: 'PROG', name: 'ZOLD' },
    sap: cts,
  },
  {
    name: 'SAPTransport add_attribute',
    tool: 'SAPTransport',
    args: { action: 'add_attribute', id: 'A4HK900100', attribute: 'Z_TICKET', value: 'T1' },
    sap: cts,
  },
  {
    name: 'SAPManage change_package',
    tool: 'SAPManage',
    args: {
      action: 'change_package',
      objectName: 'ZONCE',
      objectType: 'PROG/P',
      oldPackage: '$TMP',
      newPackage: 'ZPKG',
      objectUri: '/sap/bc/adt/programs/programs/zonce',
      transport: 'A4HK900100',
    },
  },
  {
    name: 'SAPManage create_package',
    tool: 'SAPManage',
    args: { action: 'create_package', name: '$ZONCE', description: 'x', superPackage: '$TMP', responsible: 'DEV' },
  },
  {
    name: 'SAPManage delete_package',
    tool: 'SAPManage',
    args: { action: 'delete_package', name: '$ZONCE' },
    afterConfirmed: / UNLOCK$/,
  },
  {
    name: 'SAPManage set_api_state',
    tool: 'SAPManage',
    args: { action: 'set_api_state', objectUri: '/sap/bc/adt/oo/classes/zcl_once', apiState: 'RELEASED' },
    sap: ({ path }, done) =>
      path.includes('/apireleases/')
        ? fixture('xml/api-release-state.xml')
            .replaceAll('apirelease:', 'ars:')
            .replace('xmlns:apirelease', 'xmlns:ars')
            .replace(
              '<ars:c1Release',
              '<ars:behaviour><ars:c1Release ars:useInSAPCloudPlatformDefault="true" ars:useInKeyUserAppsDefault="true"/></ars:behaviour><ars:c1Release',
            )
            .replace('state="RELEASED"', `state="${done.length ? '' : 'NOT_'}RELEASED"`)
        : undefined,
  },
  {
    name: 'SAPManage flp_create_catalog',
    tool: 'SAPManage',
    args: { action: 'flp_create_catalog', domainId: 'ZCAT', title: 't' },
    sap: flp,
  },
  {
    name: 'SAPManage flp_create_group',
    tool: 'SAPManage',
    args: { action: 'flp_create_group', groupId: 'ZGRP', title: 't' },
    sap: flp,
  },
  {
    name: 'SAPManage flp_create_tile',
    tool: 'SAPManage',
    args: {
      action: 'flp_create_tile',
      catalogId: 'ZCAT',
      tile: { id: 'ZT', title: 't', semanticObject: 'Order', semanticAction: 'show' },
    },
    sap: flp,
  },
  {
    name: 'SAPManage flp_add_tile_to_group',
    tool: 'SAPManage',
    args: { action: 'flp_add_tile_to_group', groupId: 'ZGRP', catalogId: 'ZCAT', tileInstanceId: 'I1' },
    sap: flp,
  },
  {
    name: 'SAPManage flp_delete_catalog',
    tool: 'SAPManage',
    args: { action: 'flp_delete_catalog', catalogId: 'ZCAT' },
    sap: flp,
  },
  {
    name: 'SAPActivate publish_srvb',
    tool: 'SAPActivate',
    args: { action: 'publish_srvb', name: 'ZUI_ONCE' },
    sap: binding,
  },
  {
    name: 'SAPActivate unpublish_srvb',
    tool: 'SAPActivate',
    args: { action: 'unpublish_srvb', name: 'ZUI_ONCE' },
    sap: binding,
  },
  {
    name: 'SAPGit clone',
    tool: 'SAPGit',
    args: { action: 'clone', backend: 'abapgit', package: '$TUTORIALS', url: 'https://github.com/example/tutorials' },
    sap: abapgit,
  },
  {
    name: 'SAPGit pull',
    tool: 'SAPGit',
    args: { action: 'pull', backend: 'abapgit', repoId: '000000000001' },
    sap: abapgit,
  },
  {
    name: 'SAPGit push',
    tool: 'SAPGit',
    args: { action: 'push', backend: 'abapgit', repoId: '000000000001', message: 'm' },
    sap: abapgit,
  },
  {
    name: 'SAPGit switch_branch',
    tool: 'SAPGit',
    args: { action: 'switch_branch', backend: 'abapgit', repoId: '000000000001', branch: 'main' },
    sap: abapgit,
  },
  {
    name: 'SAPGit create_branch',
    tool: 'SAPGit',
    args: { action: 'create_branch', backend: 'abapgit', repoId: '000000000001', branch: 'new' },
    sap: abapgit,
  },
  {
    name: 'SAPGit unlink',
    tool: 'SAPGit',
    args: { action: 'unlink', backend: 'abapgit', repoId: '000000000001' },
    sap: abapgit,
  },
  {
    name: 'nova-sap-notes download',
    tool: 'Custom_NovaSapNotesDownload',
    args: { notes: ['2267308'] },
    packages: service,
    sap: ({ method }) =>
      method === 'POST'
        ? json({ ...nova('nova-sap-notes'), results: [{ note: '0002267308', outcome: 'scheduled' }] })
        : undefined,
  },
  {
    name: 'nova-object-writer view write',
    tool: 'Custom_NovaViewWrite',
    args: {
      operation: 'create',
      name: 'ZV_ONCE',
      package: 'ZMIG',
      transport: 'DEVK900001',
      definition: {
        kind: 'VIEW_DATABASE',
        description: 'x',
        baseTables: ['ZORDER'],
        fields: [{ name: 'MANDT', table: 'ZORDER', field: 'MANDT', key: true }],
        joins: [],
      },
    },
    packages: (url) => {
      if (url.includes('viewdv')) throw new AdtApiError('not found', 404, url);
      return '$ZNOVA';
    },
    sap: ({ method }) =>
      method === 'POST'
        ? json({
            ...nova('nova-object-writer'),
            result: {
              objectType: 'VIEW',
              name: 'ZV_ONCE',
              kind: 'VIEW_DATABASE',
              outcome: 'created',
              package: 'ZMIG',
              transport: 'DEVK900001',
              activation: 'active',
            },
          })
        : undefined,
  },
  {
    name: 'nova-retrofit import',
    tool: 'Custom_NovaRetrofitImport',
    args: { request: 'ECCK900010', targetRequest: 'DEVK900001' },
    packages: service,
    sap: ({ method, path }) =>
      path.endsWith('/preview')
        ? json({
            ...nova('nova-retrofit'),
            request: 'ECCK900010',
            sourceSystem: 'ECC',
            requestType: 'K',
            owner: 'DEV',
            description: 'x',
            inTransportDirectory: true,
            alreadyImported: false,
            objects: [{ pgmid: 'R3TR', type: 'PROG', name: 'ZPRICING', verdict: 'allowed' }],
            keyCount: 0,
            verdict: 'importable',
            reasons: [],
          })
        : method === 'POST'
          ? json({
              ...nova('nova-retrofit'),
              request: 'ECCK900010',
              outcome: 'imported',
              returnCode: 0,
              messages: [],
              targetRequest: 'DEVK900001',
            })
          : undefined,
  },
  {
    name: 'nova-spau worklist (runs a class)',
    tool: 'Custom_NovaSpauWorklist',
    args: {},
    packages: service,
    sap: ({ method, path }) =>
      method === 'POST'
        ? `NOVA-SPAU|H|${JSON.stringify({ ...nova('nova-spau'), operation: 'worklist', outcome: 'ok', total: 0, truncated: false })}\nNOVA-SPAU|E|0`
        : path.endsWith('/source/main')
          ? repo('docs/extensions/nova-spau/abap/zcl_nova_spau_worklist.clas.abap')
          : path.includes('/includes/')
            ? { body: '', type: 'text/plain' }
            : undefined,
  },
];

for (const tool of [
  ...createNovaSapNotesTools(NOTES),
  ...createNovaObjectWriterTools({ ...WRITER, enabledKinds: ['VIEW_DATABASE'] }),
  ...createNovaRetrofitTools({ ...retrofitConfig({ NOVA_RETROFIT_SOURCE_SYSTEM: 'ECC' }), liveQualified: true }),
  ...createNovaSpauTools(SPAU),
])
  registerPluginTool(getToolRegistry(), 'nova', tool);

let server: Server;
let writes: string[];
let fault: { at: number; status: number } | undefined;
let row: Row;
let done: string[];

beforeAll(async () => {
  setCachedFeatures(featuresOff({ abapGit: true, transport: true, flp: true }));
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url ?? '/', 'http://sap.invalid');
    const r: Request = { method: req.method ?? '', path: url.pathname, query: url.searchParams, body };
    if (r.path === '/logon') return void res.writeHead(200, { 'content-type': 'text/html' }).end(LOGON);
    const isWrite = !['GET', 'HEAD'].includes(r.method);
    if (isWrite) {
      const action = r.query.get('_action') ?? r.query.get('method') ?? r.query.get('step');
      writes.push(`${r.method} ${decodeURIComponent(r.path)}${action ? ` ${action}` : ''}`);
      if (fault && writes.length - 1 === fault.at) {
        if (fault.status === 200) return void res.writeHead(200, { 'content-type': 'text/html' }).end(LOGON);
        return void res.writeHead(fault.status, { location: LOCATION }).end('moved');
      }
      done.push(writes.at(-1) as string);
    }
    const answer = row.sap?.(r, done) ?? standard(r);
    const full = typeof answer === 'string' ? { body: answer } : answer;
    res
      .writeHead(full.status ?? 200, {
        'content-type': full.type ?? 'application/xml',
        'x-csrf-token': 'T',
        ...full.headers,
      })
      .end(full.body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => {
  resetCachedFeatures();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function standard(r: Request): Answer {
  if (r.query.get('_action') === 'LOCK') return LOCK;
  if (r.path === '/sap/bc/adt/activation') return ACTIVATED;
  if (r.method === 'GET')
    return `<?xml version="1.0"?><adtcore:mainObject ${ADTCORE} adtcore:name="ZONCE" adtcore:type="PROG/P"><adtcore:packageRef adtcore:name="$TMP"/></adtcore:mainObject>`;
  return { body: '' };
}

async function call(via: string, minimalErrors = false) {
  const port = (server.address() as AddressInfo).port;
  const sap = new AdtClient({
    baseUrl: 'http://virtual.example:443',
    safety: { ...unrestrictedSafetyConfig(), ...(row.packages ? { allowedPackages: ['ZMIG'] } : {}) },
  });
  const http = new AdtHttpClient(
    via === 'direct'
      ? { baseUrl: `http://127.0.0.1:${port}` }
      : {
          baseUrl: 'http://virtual.example:443',
          btpProxy: { protocol: 'http', host: '127.0.0.1', port, getProxyToken: async () => 'token' },
        },
  );
  Object.assign(sap, { http });
  if (row.packages) vi.spyOn(sap, 'resolveObjectPackage').mockImplementation(async (url) => row.packages!(url));
  writes = [];
  done = [];
  const config = {
    ...DEFAULT_CONFIG,
    allowWrites: true,
    allowTransportWrites: true,
    allowGitWrites: true,
    allowPluginRawWrites: true,
    allowPluginExecute: true,
    allowedPackages: ['*'],
    minimalErrors,
  };
  const result = await handleToolCall(sap, config, row.tool, row.args);
  return { isError: result.isError === true, text: result.content.map((c) => c.text ?? '').join('\n') };
}

/** What a tool says when SAP carried out the request; abapGit steps without a check of their own say "accepted". */
const confirmed = (r: { isError: boolean; text: string }) => !r.isError || r.text.includes('"accepted":true');

describe.each(ROWS)('$name', (current) => {
  it('a healthy SAP confirms it; a redirect or a logon page at any write does not', async () => {
    row = current;
    fault = undefined;
    const healthy = await call('direct');
    expect(confirmed(healthy), healthy.text).toBe(true);
    const sent = [...writes];
    expect(sent.length).toBeGreaterThan(0);
    for (const [at, write] of sent.entries()) {
      if (current.afterConfirmed?.test(write)) continue;
      for (const status of [302, 307, 200])
        for (const via of ['direct', 'Connectivity']) {
          fault = { at, status };
          const seen = await call(via);
          const label = `${status} at ${write} (${via}): ${seen.text}`;
          expect(confirmed(seen), label).toBe(false);
          expect(writes.filter((w) => w === write).length, label).toBe(
            sent.filter((w, i) => w === write && i <= at).length,
          );
          if (status !== 200) expect(seen.text, label).toMatch(/redirect|unknown|unconfirmed|unverified/);
          expect(seen.text, label).not.toMatch(/SAMLRequest|secret-value|logonform/);
        }
    }
  }, 60_000);
});
