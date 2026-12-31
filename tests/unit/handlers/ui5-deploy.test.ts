/** SAPManage check_ui5 / deploy_ui5 / undeploy_ui5 against a pretend SAP that keeps the files (ADR-0019). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type SafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { TempFile } from '../../../src/adt/temp-file.js';
import { inspectUi5Archive } from '../../../src/adt/ui5-archive.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';
import { FakeUi5Sap, icfInactive, missingResource, pathClosed, sapError } from '../../helpers/fake-ui5-sap.js';
import { buildZip, sha256, type ZipFiles } from '../../helpers/ui5-zip.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { handleToolCall } = await import('../../../src/handlers/dispatch.js');
const { logger } = await import('../../../src/server/logger.js');

const APP = 'ZAPP';
const REQUEST = 'DEVK900001';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
const manifest = (id = 'my.app') => JSON.stringify({ 'sap.app': { id } });
const FILES: ZipFiles = { 'manifest.json': manifest(), 'index.html': '<!DOCTYPE html>new', 'img/a.png': PNG };
const OLD: ZipFiles = { 'manifest.json': manifest(), 'index.html': 'old', 'gone.js': 'x' };

const config: ServerConfig = {
  ...DEFAULT_CONFIG,
  systemType: 'onprem',
  allowWrites: true,
  allowTransportWrites: true,
  allowUi5Deploy: true,
};

let sap: FakeUi5Sap;
beforeEach(() => {
  sap = new FakeUi5Sap();
  sap.addRequest(REQUEST);
  mockFetch.mockReset();
  mockFetch.mockImplementation(sap.fetch);
});

interface Options {
  safety?: Partial<SafetyConfig>;
  config?: Partial<ServerConfig>;
  scopes?: string[];
  perUser?: boolean;
}

async function call(args: Record<string, unknown>, options: Options = {}): Promise<Record<string, any>> {
  const safety = { ...unrestrictedSafetyConfig(), allowUi5Deploy: true, ...options.safety };
  const client = new AdtClient({ baseUrl: 'http://sap:8000', username: 'admin', password: 'secret', safety });
  const auth = options.scopes && { token: 't', clientId: 'c', scopes: options.scopes };
  const cfg = { ...config, ...options.config };
  const result = await handleToolCall(
    client,
    cfg,
    'SAPManage',
    args,
    auth || undefined,
    undefined,
    undefined,
    options.perUser,
  );
  const text = result.content[0]!.text;
  try {
    return { isError: result.isError === true, ...JSON.parse(text) };
  } catch {
    return { isError: result.isError === true, text };
  }
}

function upload(action: string, mode: 'create' | 'update', extra: Record<string, unknown> = {}, files = FILES) {
  const zip = buildZip(files);
  return {
    action,
    mode,
    name: APP,
    package: 'ZPKG',
    transport: REQUEST,
    archive: zip.toString('base64'),
    archiveSha256: sha256(zip),
    ...(mode === 'create' ? { description: 'My app' } : {}),
    ...extra,
  };
}
const removal = (extra: Record<string, unknown> = {}) => ({
  action: 'undeploy_ui5',
  name: APP,
  package: 'ZPKG',
  transport: REQUEST,
  ...extra,
});

/** The refusal happened before any write and before SAP could change. */
function expectNothingSent(answer: Record<string, any>, code: string): void {
  expect(answer).toMatchObject({ isError: true, outcome: 'refused', changed: 'no', code, sent: false });
  expect(sap.writes).toHaveLength(0);
}

describe('deploy_ui5', () => {
  it('creates a new app with one POST and keeps every byte', async () => {
    const answer = await call(upload('deploy_ui5', 'create'));
    expect(answer).toMatchObject({
      isError: false,
      outcome: 'deployed',
      changed: 'yes',
      code: 'ok',
      sent: true,
      package: { requested: 'ZPKG', actual: 'ZPKG', changed: false },
      transport: { requested: REQUEST, actual: REQUEST, source: 'transport_check' },
    });
    expect(sap.writes.map((write) => write.method)).toEqual(['POST']);
    const app = sap.apps.get(APP)!;
    expect(app.description).toBe('My app');
    expect([...app.files.keys()]).toEqual(Object.keys(FILES));
    expect(app.files.get('img/a.png')!.equals(PNG)).toBe(true);
  });

  it('updates an existing app with one PUT and keeps the description of SAP', async () => {
    sap.addApp(APP, 'ZPKG', OLD, 'Name & <tag>');
    const answer = await call(upload('deploy_ui5', 'update'));
    expect(answer).toMatchObject({ outcome: 'deployed', changed: 'yes' });
    expect(sap.writes.map((write) => write.method)).toEqual(['PUT']);
    expect(sap.writes[0]!.body).toContain('<d:Description>Name &amp; &lt;tag&gt;</d:Description>');
    expect(sap.apps.get(APP)!.files.get('index.html')!.toString()).toBe('<!DOCTYPE html>new');
  });

  it('always sends SafeMode and never TestMode', async () => {
    await call(upload('deploy_ui5', 'create'));
    const { query } = sap.writes[0]!;
    expect(query.get('SafeMode')).toBe('true');
    expect(query.has('TestMode')).toBe(false);
    expect(query.get('TransportRequest')).toBe(REQUEST);
    expect(query.get('CodePage')).toBe("'UTF8'");
    expect(query.get('CondenseMessagesInHttpResponseHeader')).toBe('X');
  });

  it('writes a namespaced app and encodes its name', async () => {
    const answer = await call(upload('deploy_ui5', 'create', { name: '/acme/app' }));
    expect(answer).toMatchObject({ outcome: 'deployed', app: '/ACME/APP' });
    sap.requests.get(REQUEST)!.objects.length = 0;
    expect(await call(upload('deploy_ui5', 'update', { name: '/ACME/APP' }))).toMatchObject({ outcome: 'deployed' });
    expect(sap.calls).toContain("PUT /sap/opu/odata/UI5/ABAP_REPOSITORY_SRV/Repositories('/ACME/APP')");
  });

  it('needs no request in a local package and refuses one', async () => {
    const local = { package: '$TMP', transport: undefined };
    expect(await call(upload('deploy_ui5', 'create', local))).toMatchObject({
      outcome: 'deployed',
      transport: { requested: null, actual: null, source: 'not_applicable' },
    });
    expect(sap.writes[0]!.query.has('TransportRequest')).toBe(false);
    sap.writes.length = 0;
    expectNothingSent(await call(upload('deploy_ui5', 'update', { package: '$TMP' })), 'transport_not_applicable');
  });

  it('reports a file that SAP skipped', async () => {
    const answer = await call(upload('deploy_ui5', 'create', {}, { ...FILES, 'data.unknown': 'x' }));
    expect(answer.outcome).toBe('deployed');
    expect(answer.messages).toContainEqual({
      severity: 'warning',
      code: '/UI5/UI5_REP_LOAD/020',
      text: 'File data.unknown not uploaded',
    });
  });

  it('does not infer create or update', async () => {
    expectNothingSent(await call(upload('deploy_ui5', 'update')), 'app_not_found');
    sap.addApp(APP, 'ZPKG', OLD);
    expectNothingSent(await call(upload('deploy_ui5', 'create')), 'app_exists');
    expectNothingSent(await call({ ...upload('deploy_ui5', 'update'), mode: undefined }), 'invalid_request');
  });

  it('does not create on an old "not found": the repository is asked too', async () => {
    sap.addApp(APP, 'ZSECRET', OLD);
    sap.appFault = () => sapError(404, '/IWBEP/CM_MGW_RT/020', 'Resource not found');
    const answer = await call(upload('deploy_ui5', 'create'));
    expectNothingSent(answer, 'app_exists');
    expect(answer.foundPackage).toBe('ZSECRET');
    // The file store alone is enough, when the search does not answer.
    sap.searchBroken = true;
    expectNothingSent(await call(upload('deploy_ui5', 'create')), 'app_exists');
  });

  it('does not create over a classic BSP application of the same name', async () => {
    sap.classic.set(APP, 'ZOTHER');
    const answer = await call(upload('deploy_ui5', 'create'));
    expectNothingSent(answer, 'app_exists');
    expect(answer.foundPackage).toBe('ZOTHER');
  });

  it('does not create when only the service says "not found" and nothing else answers', async () => {
    sap.searchBroken = true;
    const forbidden = () => new Response('', { status: 403 });
    // A 404 proves that the name is free only when ADT itself says it, and freshly.
    const other404 = [
      () => icfInactive(404),
      () => pathClosed(404),
      () => new Response('', { status: 404 }),
      () => new Response('<html>Service off</html>', { status: 404, headers: { 'sap-cache-control': '+0' } }),
      () => missingResource(APP, {}),
    ];
    for (const fault of [forbidden, ...other404]) {
      sap.filesFault = fault;
      expectNothingSent(await call(upload('deploy_ui5', 'create')), 'app_state_unclear');
    }
    sap.filesFault = undefined;
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ outcome: 'deployed' });
  });

  it('stops when the app appears between the caller’s check and the upload', async () => {
    sap.writeFault = (_write, save) => {
      sap.addApp(APP, 'ZOTHER', OLD);
      return save();
    };
    const answer = await call(upload('deploy_ui5', 'create'));
    expect(answer).toMatchObject({ isError: true, code: 'sap_rejected', changed: 'unknown' });
    expect(sap.apps.get(APP)!.package).toBe('ZOTHER');
  });
});

describe('another app id', () => {
  it('is a refusal with 412, and nothing forces it', async () => {
    sap.addApp(APP, 'ZPKG', { 'manifest.json': manifest('other.app') });
    const answer = await call(upload('deploy_ui5', 'update'));
    expect(answer).toMatchObject({
      outcome: 'refused',
      changed: 'no',
      code: 'different_app_id',
      httpStatus: 412,
      sent: true,
    });
    expect(sap.writes).toHaveLength(1);
    expect(sap.apps.get(APP)!.files.size).toBe(1);
    for (const force of [{ safeMode: false }, { force: true }]) {
      expect((await call(upload('deploy_ui5', 'update', force))).text).toMatch(/safeMode|force/);
    }
    expect(sap.writes).toHaveLength(1);
  });
});

describe('check_ui5', () => {
  it('reads the 403 of a good test run as a good check and saves nothing', async () => {
    const answer = await call(upload('check_ui5', 'create'));
    expect(answer).toMatchObject({
      isError: false,
      outcome: 'checked',
      changed: 'no',
      code: 'ok',
      testResult: 'ok',
      httpStatus: 403,
      archiveFiles: 3,
      filesComplete: true,
      filesNotInLog: [],
      messagesComplete: false,
    });
    expect(answer.log).toContain('. Create img/a.png');
    expect(answer.log).not.toMatch(/CDATA|<br/);
    expect(sap.writes[0]!.query.get('TestMode')).toBe('true');
    expect(sap.writes[0]!.query.get('SafeMode')).toBe('true');
    expect(sap.apps.size).toBe(0);
  });

  it('says when the log does not name every file', async () => {
    sap.shortLog = true;
    expect(await call(upload('check_ui5', 'create'))).toMatchObject({
      testResult: 'ok',
      filesComplete: false,
      filesNotInLogCount: 2,
      filesNotInLog: ['index.html', 'img/a.png'],
    });
  });

  it.each([
    ['part of a longer path', { 'a.js': 'x', 'lib/a.js': 'x' }, ['. Create lib/a.js'], ['a.js']],
    [
      'part of a longer name',
      { 'Component.js': 'x', 'Component.json': 'x' },
      ['. Create Component.json'],
      ['Component.js'],
    ],
    ['end of a name with a space', { 'b.js': 'x', 'a b.js': 'x' }, ['. Create a b.js'], ['b.js']],
    ['refused', { 'data.unknown': 'x' }, ['. File data.unknown not uploaded'], ['data.unknown']],
    ['in a line without a known meaning', { 'a.js': 'x' }, ['. Checking a.js'], ['a.js']],
    ['created, then failed', { 'x.js': 'x' }, ['. Create x.js', '. Create x.js failed'], ['x.js']],
    ['failed, then created', { 'x.js': 'x' }, ['. Upload of x.js: error', '. Create x.js'], ['x.js']],
    [
      'created, then a word we do not know',
      { 'x.js': 'x' },
      ['. Create x.js', '. Create x.js fehlgeschlagen'],
      ['x.js'],
    ],
    [
      'refused, with a longer name that is fine',
      { 'x.js': 'x', 'a x.js': 'x' },
      ['. Create a x.js', '. Create x.js', '. File x.js not uploaded'],
      ['x.js'],
    ],
    ['with a negative word in its own name', { 'no/error.js': 'x' }, ['. Create no/error.js'], []],
    ['named with quotes', { 'a.js': 'x' }, ['. Upload file "a.js"'], []],
    ['updated', { 'a.js': 'x' }, ['. Update File : a.js'], []],
  ])('counts a file in the log only by its own line: %s', async (_name, files, lines, missing) => {
    const log = ['. Create manifest.json', ...lines].join('<br />');
    sap.writeFault = () =>
      sapError(403, '/UI5/UI5_REP_LOAD/004', 'ok', [{ code: '', message: `<![CDATA[${log}]]>`, severity: '' }]);
    const answer = await call(upload('check_ui5', 'create', {}, { 'manifest.json': manifest(), ...files } as ZipFiles));
    expect(answer).toMatchObject({ filesNotInLog: missing, filesComplete: missing.length === 0 });
  });

  it('reports a failed test run and the other app id', async () => {
    sap.addApp(APP, 'ZPKG', { 'manifest.json': manifest('other.app') });
    expect(await call(upload('check_ui5', 'update'))).toMatchObject({
      outcome: 'checked',
      testResult: 'errors',
      code: 'different_app_id',
      changed: 'no',
    });
  });

  it('reads errordetails placed directly in innererror (SAP_UI 7.54)', async () => {
    sap.writeFault = () =>
      new Response(
        JSON.stringify({
          error: {
            code: '/UI5/UI5_REP_LOAD/004',
            message: { value: 'ok' },
            innererror: [{ code: '', message: '<![CDATA[a<br />b]]>' }],
          },
        }),
        { status: 403 },
      );
    expect(await call(upload('check_ui5', 'create'))).toMatchObject({
      testResult: 'ok',
      log: 'a\nb',
      filesComplete: false,
    });
  });

  it.each([
    [
      'SAP Gateway',
      () => sapError(403, '/IWFND/CM_CONSUMER/101', 'No authorization to access service'),
      'not_authorized',
      'no',
    ],
    [
      'a server page',
      () => new Response('<html><title>403 Forbidden</title></html>', { status: 403 }),
      'check_unclear',
      'unknown',
    ],
  ])('does not take a real 403 of %s for a good check', async (_name, fault, code, changed) => {
    sap.writeFault = fault;
    expect(await call(upload('check_ui5', 'create'))).toMatchObject({ isError: true, code, changed });
  });

  it('is unclear without the test-run message, whatever the status', async () => {
    sap.writeFault = () => new Response(JSON.stringify({ d: { Name: APP } }), { status: 201 });
    expect(await call(upload('check_ui5', 'create'))).toMatchObject({
      code: 'check_unclear',
      changed: 'unknown',
      isError: true,
    });
    sap.writeFault = () => sapError(403, '/UI5/UI5_REP_LOAD/099', 'Something else');
    expect(await call(upload('check_ui5', 'create'))).toMatchObject({ code: 'check_unclear', changed: 'unknown' });
  });
});

describe('unknown outcome: one send, no second attempt', () => {
  const lost = () => {
    throw new TypeError('fetch failed');
  };
  it.each([
    ['before SAP saved', false],
    ['after SAP saved', true],
  ])('connection lost %s', async (_when, saved) => {
    sap.writeFault = (_write, save) => {
      if (saved) save();
      return lost();
    };
    const answer = await call(upload('deploy_ui5', 'create'));
    expect(answer).toMatchObject({
      isError: true,
      outcome: 'unknown',
      changed: 'unknown',
      code: 'no_answer',
      sent: true,
    });
    expect(sap.apps.has(APP)).toBe(saved);
    expect(sap.writes).toHaveLength(1);
  });

  it.each([408, 429, 500, 502, 503, 504])('HTTP %i', async (status) => {
    sap.writeFault = () => new Response('gateway', { status, headers: { 'retry-after': '0' } });
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({
      code: 'no_answer',
      changed: 'unknown',
      httpStatus: status,
    });
    expect(sap.writes).toHaveLength(1);
  });

  it('broken database connection text is not replayed either', async () => {
    sap.writeFault = () => new Response('database connection is not open', { status: 500 });
    await call(upload('deploy_ui5', 'create'));
    expect(sap.writes).toHaveLength(1);
  });

  it.each([
    ['401', () => new Response('', { status: 401 }), 'not_authorized', 'no'],
    [
      'a stale token',
      () => new Response('x', { status: 403, headers: { 'x-csrf-token': 'Required' } }),
      'csrf_rejected',
      'no',
    ],
    ['415', () => new Response('x', { status: 415 }), 'sap_rejected', 'unknown'],
    [
      'a redirect',
      () => new Response(null, { status: 302, headers: { location: '/login' } }),
      'unexpected_answer',
      'unknown',
    ],
    [
      'a logon page',
      () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      'unexpected_answer',
      'unknown',
    ],
    [
      'a page without a type',
      () => new Response(new TextEncoder().encode('<html><body>x</body></html>'), { status: 200 }),
      'unexpected_answer',
      'unknown',
    ],
    [
      'a refusal inside the upload',
      () => sapError(403, '/UI5/UI5_REP_LOAD/050', 'No authorization S_DEVELOP'),
      'not_authorized',
      'unknown',
    ],
    ['400 with details', () => sapError(400, '/UI5/UI5_REP_LOAD/030', 'Virus found'), 'sap_rejected', 'unknown'],
  ])('%s', async (_name, fault, code, changed) => {
    sap.writeFault = fault;
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ isError: true, code, changed, sent: true });
    expect(sap.writes).toHaveLength(1);
  });

  it.each([
    ['Gateway business exception', '/IWBEP/CX_MGW_BUSI_EXCEPTION', []],
    ['Gateway technical exception', '/IWBEP/CX_MGW_TECH_EXCEPTION', []],
    ['transport message', 'TK/136', []],
    ['short dump text', 'SY/530', [{ code: '/UI5/UI5_REP_LOAD/050', message: 'x', severity: 'error' }]],
    [
      'a detail of the upload',
      '/IWFND/CM_MGW/096',
      [{ code: '/UI5/UI5_REP_LOAD/050', message: 'x', severity: 'error' }],
    ],
    ['no SAP code at all', undefined, []],
  ])('a 403 after SAP saved is never "no": %s', async (_name, code, details) => {
    sap.writeFault = (_write, save) => {
      save();
      return code ? sapError(403, code, 'Refused', details) : new Response('<html>403</html>', { status: 403 });
    };
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ outcome: 'unknown', changed: 'unknown' });
    expect(sap.apps.has(APP)).toBe(true);
  });

  it.each([
    ['401', () => new Response('', { status: 401 })],
    ['Gateway authorization', () => sapError(403, '/IWFND/CM_CONSUMER/101', 'No authorization')],
    ['Cloud Connector', () => pathClosed()],
    ['ICF node off', () => icfInactive(403)],
  ])('%s proves that nothing was processed', async (_name, fault) => {
    sap.writeFault = fault;
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ outcome: 'refused', changed: 'no' });
  });

  const message = (severity: string) => JSON.stringify({ code: 'X/1', message: 'half', severity });
  it.each([
    ['text that is not JSON', { 'sap-message': 'Upload finished with problems' }],
    ['cut JSON', { 'sap-message': message('error').slice(0, -5) }],
    ['two messages in one header', { 'sap-message': `${message('success')}, ${message('error')}` }],
    ['severity E', { 'sap-message': message('E') }],
    ['severity A', { 'sap-message': message('A') }],
    ['severity X', { 'sap-message': message('X') }],
  ])('a 2xx is not a success with %s', async (_name, headers) => {
    sap.writeFault = (_write, save) => {
      save();
      return new Response(null, { status: 204, headers });
    };
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ outcome: 'unknown', changed: 'unknown' });
  });

  it('two good messages in one header are still a success', async () => {
    sap.writeFault = (_write, save) => {
      save();
      return new Response(null, { status: 204, headers: { 'sap-message': `${message('S')},${message('W')}` } });
    };
    const answer = await call(upload('deploy_ui5', 'create'));
    expect(answer).toMatchObject({ outcome: 'deployed', messages: [{ severity: 'S' }, { severity: 'W' }] });
  });

  it('a 200 that carries an error is not a success', async () => {
    sap.writeFault = (_write, save) => {
      save();
      return new Response(JSON.stringify({ error: { code: 'X/2', message: { value: 'late' } } }), { status: 200 });
    };
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({
      changed: 'unknown',
      code: 'sap_reported_errors',
      messages: [{ code: 'X/2', text: 'late' }],
    });
  });

  const ok =
    (body: string | null, status = 200, headers: Record<string, string> = {}) =>
    () =>
      new Response(body === null ? null : new TextEncoder().encode(body), { status, headers });
  const ENTRY = '<?xml version="1.0"?><entry xmlns="http://www.w3.org/2005/Atom"><id>x</id></entry>';
  it.each([
    ['text of a proxy', ok('OK', 200, { 'content-type': 'text/plain' })],
    ['other JSON', ok('{"status":"ok"}', 200, { 'content-type': 'application/json' })],
    ['JSON where d is empty', ok('{"d":null}', 200, { 'content-type': 'application/json' })],
    ['other XML', ok('<x/>', 200, { 'content-type': 'application/xml' })],
    ['an entry that is not Atom', ok('<entry/>', 200, { 'content-type': 'application/xml' })],
    ['202 without a body', ok(null, 202)],
    ['200 without a body', ok('', 200)],
    ['206 with text', ok('part', 206)],
  ])('a 2xx that the service did not write is not a success: %s', async (_name, fault) => {
    // The app is there before, so rereading it would seem to confirm the write.
    sap.addApp(APP, 'ZPKG', OLD);
    sap.writeFault = fault;
    const unknown = { outcome: 'unknown', changed: 'unknown', code: 'unexpected_answer', sent: true };
    expect(await call(upload('deploy_ui5', 'update'))).toMatchObject(unknown);
    sap.apps.clear();
    sap.addApp(APP, 'ZPKG', OLD);
    sap.writeFault = (_write, _save) => {
      sap.apps.clear();
      return fault();
    };
    expect(await call(removal())).toMatchObject(unknown);
  });

  it.each([
    ['204', ok(null, 204)],
    ['the entity in JSON', ok('{"d":{"Name":"ZAPP"}}', 200, { 'content-type': 'application/json' })],
    ['the entity in Atom', ok(ENTRY, 200, { 'content-type': 'application/atom+xml' })],
    ['sap-message', ok(null, 202, { 'sap-message': '{"code":"X/1","message":"ok","severity":"success"}' })],
  ])('the service confirms with %s', async (_name, fault) => {
    sap.addApp(APP, 'ZPKG', OLD);
    sap.writeFault = fault;
    expect(await call(upload('deploy_ui5', 'update'))).toMatchObject({ outcome: 'deployed', changed: 'yes' });
  });

  it('a confirmed upload of an app that nobody sees afterwards is not a success', async () => {
    sap.writeFault = () => new Response(null, { status: 204 });
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ changed: 'unknown', code: 'not_visible' });
  });

  it('an old 404 of the service does not hide an app that the repository has', async () => {
    const old = () => sapError(404, '/IWBEP/CM_MGW_RT/020', 'Resource not found');
    sap.appFault = old;
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({
      outcome: 'deployed',
      package: { requested: 'ZPKG', actual: 'ZPKG', changed: false },
    });
  });

  it('a 2xx with an error message is not a success', async () => {
    sap.writeFault = () =>
      new Response(null, {
        status: 204,
        headers: { 'sap-message': JSON.stringify({ code: 'X', message: 'half', severity: 'error' }) },
      });
    sap.addApp(APP, 'ZPKG', OLD);
    expect(await call(upload('deploy_ui5', 'update'))).toMatchObject({
      code: 'sap_reported_errors',
      changed: 'unknown',
    });
  });
});

describe('"not found" and "forbidden" before the write', () => {
  it.each([
    ['service not registered', () => sapError(403, '/IWFND/MED/170', 'No service found'), 'service_inactive'],
    ['ICF node off, 403', () => icfInactive(403), 'service_inactive'],
    ['ICF node off, 404', () => icfInactive(404), 'service_inactive'],
    ['Cloud Connector path closed', () => pathClosed(), 'path_closed'],
    ['user refused', () => sapError(403, '/IWFND/CM_CONSUMER/101', 'No authorization'), 'not_authorized'],
    ['404 without evidence', () => new Response('nope', { status: 404 }), 'service_unclear'],
    ['logon page with 200', () => new Response('<html>', { status: 200 }), 'service_unclear'],
    [
      'logon page with 200 and its type',
      () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      'service_unclear',
    ],
  ])('%s is never "app absent"', async (_name, fault, code) => {
    sap.serviceFault = fault;
    expectNothingSent(await call(upload('deploy_ui5', 'create')), code);
  });

  it('a 404 on the app only, without an OData error, is not "app absent"', async () => {
    sap.appFault = () => new Response('proxy', { status: 404 });
    expectNothingSent(await call(upload('deploy_ui5', 'create')), 'service_unclear');
    sap.appFault = pathClosed;
    expectNothingSent(await call(upload('deploy_ui5', 'create')), 'path_closed');
  });

  it('an unreachable system sends nothing', async () => {
    mockFetch.mockRejectedValue(new TypeError('fetch failed'));
    expectNothingSent(await call(upload('deploy_ui5', 'create')), 'sap_unreachable');
  });
});

describe('package', () => {
  it('checks the package SAP returns, not the one of the caller', async () => {
    sap.addApp(APP, 'ZSECRET', OLD);
    const safety = { allowedPackages: ['ZPKG'] };
    const answer = await call(upload('deploy_ui5', 'update'), { safety });
    expectNothingSent(answer, 'package_mismatch');
    expect(answer.foundPackage).toBe('ZSECRET');
    expectNothingSent(await call(removal(), { safety }), 'package_mismatch');
    expectNothingSent(await call(removal({ package: 'ZSECRET' }), { safety }), 'package_not_allowed');
    expect(sap.apps.has(APP)).toBe(true);
  });

  it('refuses when SAP does not return it', async () => {
    sap.addApp(APP, '', OLD);
    expectNothingSent(await call(upload('deploy_ui5', 'update')), 'package_unreadable');
  });

  it('applies the server list and the per-user list to a new app', async () => {
    const args = upload('deploy_ui5', 'create');
    expectNothingSent(await call(args, { safety: { allowedPackages: ['ZA*'] } }), 'package_not_allowed');
    expectNothingSent(await call(args, { safety: { userAllowedPackages: ['ZA*'] } }), 'package_not_allowed');
    expect(await call(args, { safety: { allowedPackages: ['ZP*'] } })).toMatchObject({ outcome: 'deployed' });
  });
});

describe('transport request', () => {
  it.each([
    ['missing', { transport: undefined }, 'transport_required'],
    ['malformed', { transport: 'DEVK9' }, 'invalid_request'],
    ['unknown', { transport: 'DEVK900099' }, 'transport_not_found'],
    ['released', { transport: 'DEVK900002' }, 'transport_not_modifiable'],
    ['Customizing', { transport: 'DEVK900003' }, 'transport_not_modifiable'],
  ])('%s', async (_name, extra, code) => {
    sap.addRequest('DEVK900002', 'R');
    sap.addRequest('DEVK900003', 'D', 'W');
    expectNothingSent(await call(upload('deploy_ui5', 'create', extra)), code);
  });

  it('must be in the allowed list', async () => {
    const safety = { allowedTransports: ['DEVK9000009'] };
    expectNothingSent(await call(upload('deploy_ui5', 'create'), { safety }), 'transport_not_allowed');
  });

  it('names the other open request that holds the app', async () => {
    sap.addApp(APP, 'ZPKG', OLD);
    sap.addRequest('DEVK900007', 'D', 'K', [APP]);
    const answer = await call(upload('deploy_ui5', 'update'));
    expectNothingSent(answer, 'locked_in_other_transport');
    expect(answer.lockedIn).toEqual({ id: 'DEVK900007', owner: 'OTHER' });
  });

  it('refuses when SAP names more than one open request', async () => {
    sap.addApp(APP, 'ZPKG', OLD);
    sap.addRequest('DEVK900007', 'D', 'K', [APP]);
    sap.requests.get(REQUEST)!.objects.push(APP);
    expectNothingSent(await call(upload('deploy_ui5', 'update')), 'locked_in_other_transport');
  });

  it('returns the request in which SAP really recorded the change', async () => {
    sap.addRequest('DEVK900008');
    sap.recordIn = () => 'DEVK900008';
    expect((await call(upload('deploy_ui5', 'create'))).transport).toEqual({
      requested: REQUEST,
      actual: 'DEVK900008',
      source: 'transport_check',
    });
  });

  it.each([
    ['the check does not answer', true],
    ['the check names both requests', false],
  ])('does not name the request when it already had the app and %s', async (_name, broken) => {
    sap.addApp(APP, 'ZPKG', OLD);
    sap.addRequest('DEVK900008');
    sap.requests.get(REQUEST)!.objects.push(APP);
    sap.recordIn = () => 'DEVK900008';
    sap.lockCheckBroken = broken;
    const answer = await call(upload('deploy_ui5', 'update'));
    expect(answer.outcome).toBe('deployed');
    expect(answer.transport).toEqual({ requested: REQUEST, actual: null, source: 'not_known' });
  });

  it('reads the request contents when the check does not answer, and never guesses', async () => {
    sap.lockCheckBroken = true;
    expect((await call(upload('deploy_ui5', 'create'))).transport).toEqual({
      requested: REQUEST,
      actual: REQUEST,
      source: 'request_contents',
    });
    sap.requests.get(REQUEST)!.objects.length = 0;
    sap.recordIn = () => undefined;
    const answer = await call(upload('deploy_ui5', 'update'));
    expect(answer).toMatchObject({ outcome: 'deployed', changed: 'yes', lockKnown: false });
    expect(answer.transport).toEqual({ requested: REQUEST, actual: null, source: 'not_known' });
  });
});

describe('archive', () => {
  const broken = (change: (zip: Buffer) => Buffer) => {
    const zip = change(buildZip(FILES));
    return { archive: zip.toString('base64'), archiveSha256: sha256(zip) };
  };
  it.each([
    ['changed on the way', { archiveSha256: sha256(Buffer.from('x')) }, 'archive_hash_mismatch'],
    ['not base64', { archive: '***' }, 'archive_invalid'],
    ['cut', broken((zip) => zip.subarray(0, zip.length - 5)), 'archive_invalid'],
    ['with bytes after its end', broken((zip) => Buffer.concat([zip, Buffer.from('zz')])), 'archive_invalid'],
    ['larger than the limit', { archive: 'A'.repeat(16 * 1024 * 1024) }, 'archive_too_large'],
  ])('%s', async (_name, extra, code) => {
    expectNothingSent(await call(upload('deploy_ui5', 'create', extra)), code);
    expect(sap.calls).toEqual([]);
  });

  it.each([
    ['no manifest at the root', { 'webapp/manifest.json': manifest() }],
    ['path outside the app', { ...FILES, '../x.js': 'x' }],
    ['absolute path', { ...FILES, '/x.js': 'x' }],
    ['backslash', { ...FILES, 'a\\x.js': 'x' }],
    ['upload parameters file', { ...FILES, '.Ui5RepositoryUploadParameters': 'SafeMode = false' }],
  ])('%s', async (_name, files) => {
    expectNothingSent(await call(upload('deploy_ui5', 'create', {}, files as ZipFiles)), 'archive_invalid');
  });

  const zipped = (zip: Buffer) => ({ archive: zip.toString('base64'), archiveSha256: sha256(zip) });
  const many = Object.fromEntries(Array.from({ length: 50_000 }, (_, index) => [`f/${index}.js`, '']));
  const MIB = 1024 * 1024;
  /** Bytes that no entry of the directory describes, before file number `index` (3 = after the last one). */
  const gap = (index: number) => buildZip(FILES, { gapBefore: index });
  const commented = (text: string) => {
    const zip = Buffer.concat([buildZip(FILES), Buffer.from(text)]);
    zip.writeUInt16LE(text.length, zip.length - text.length - 2);
    return zip;
  };
  /** Only the central directory keeps the name: readers that trust the local headers see another file. */
  const renamed = (from: string, to: string) => {
    const zip = buildZip(FILES);
    zip.write(to, zip.indexOf(from));
    return zip;
  };
  it.each([
    ['the same path twice', () => buildZip(FILES, { twice: 'index.html' }), 'archive_invalid', 'same path twice'],
    ['paths that differ only in case', () => buildZip({ ...FILES, 'Index.html': 'x' }), 'archive_invalid', 'in case'],
    ['an encrypted file', () => buildZip(FILES, { flags: 0x0801 }), 'archive_invalid', 'Encrypted'],
    ['another name in the local header', () => renamed('index.html', 'indeX.html'), 'archive_invalid', 'local header'],
    ['bytes before the first file', () => gap(0), 'archive_invalid', 'outside'],
    ['bytes between two files', () => gap(1), 'archive_invalid', 'outside'],
    ['bytes before the directory', () => gap(3), 'archive_invalid', 'outside'],
    ['a comment', () => commented('hidden'), 'archive_invalid', 'comment'],
    ['a wrong data descriptor', () => buildZip(FILES, { descriptors: 'wrong' }), 'archive_invalid', 'outside'],
    ['a symbolic link', () => buildZip(FILES, { modes: { 'index.html': 0o120777 } }), 'archive_invalid', 'link'],
    ['more than 50,000 files', () => buildZip({ ...many, 'manifest.json': manifest() }), 'archive_too_large', '50000'],
    [
      'a file that unpacks to 400 times its size',
      () => buildZip({ ...FILES, 'z.js': Buffer.alloc(8 * MIB) }),
      'archive_too_large',
      '200 times',
    ],
    [
      'a file over 100 MiB',
      () => buildZip(FILES, { stored: true, declared: { 'index.html': 100 * MIB + 1 } }),
      'archive_too_large',
      '100 MiB',
    ],
    [
      'a file list that hides files',
      () => buildZip({ ...FILES, '.Ui5RepositoryIgnore': 'x' }),
      'archive_invalid',
      '.Ui5RepositoryIgnore',
    ],
  ])('refuses %s', async (_name, zip, code, text) => {
    const answer = await call(upload('deploy_ui5', 'create', zipped(zip())));
    expectNothingSent(answer, code);
    expect(answer.message).toContain(text);
    expect(sap.calls).toEqual([]);
  });

  it.each(['signed', 'plain'] as const)('accepts files with a %s data descriptor', async (descriptors) => {
    const answer = await call(upload('check_ui5', 'create', zipped(buildZip(FILES, { descriptors }))));
    expect(answer).toMatchObject({ testResult: 'ok', archiveFiles: 3 });
  });

  it('lets other calls run while it unpacks many small files', async () => {
    const mib = Buffer.alloc(MIB);
    const files = Object.fromEntries(Array.from({ length: 120 }, (_, index) => [`f/${index}.js`, mib]));
    const file = await TempFile.create();
    await file.append(buildZip({ ...files, 'manifest.json': manifest() }));
    const begin = performance.now();
    let last = begin;
    let longest = 0;
    let running = true;
    const turn = () => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
      if (running) setImmediate(turn);
    };
    setImmediate(turn);
    await inspectUi5Archive(file);
    running = false;
    longest = Math.max(longest, performance.now() - last);
    await file.close();
    // Without a pause almost the whole time is one block.
    expect(longest).toBeLessThan((performance.now() - begin) / 2);
  });

  it('accepts folders and executable files', async () => {
    const zip = buildZip({ ...FILES, 'f/': '' }, { modes: { 'index.html': 0o100755, 'f/': 0o040755 } });
    expect(await call(upload('check_ui5', 'create', zipped(zip)))).toMatchObject({ testResult: 'ok', archiveFiles: 3 });
  });

  it('accepts exactly 50,000 files', async () => {
    const { 'f/0.js': _first, ...rest } = many;
    const file = await TempFile.create();
    await file.append(buildZip({ ...rest, 'manifest.json': manifest() }));
    expect((await inspectUi5Archive(file)).files).toHaveLength(50_000);
    await file.close();
  });

  it('accepts the lists of text and binary types, which SAP documents for this service', async () => {
    const lists = { '.Ui5RepositoryTextFiles': '^.*\\.foo$', '.Ui5RepositoryBinaryFiles': '^.*\\.bar$' };
    sap.writeFault = () =>
      sapError(403, '/UI5/UI5_REP_LOAD/004', 'ok', [
        { code: '', message: '<![CDATA[. Create manifest.json<br />. Create a.foo]]>', severity: '' },
      ]);
    const files = { 'manifest.json': manifest(), 'a.foo': 'x', ...lists };
    expect(await call(upload('check_ui5', 'create', {}, files))).toMatchObject({
      archiveFiles: 2,
      filesComplete: true,
      controlFiles: Object.keys(lists),
    });
  });

  it('keeps long paths, CRLF and text that is not UTF-8', async () => {
    const files = {
      ...FILES,
      [`${'very-long-folder-name/'.repeat(12)}file.js`]: 'a\r\nb  \r\n',
      'latin1.properties': Buffer.from([0x70, 0x65, 0x72, 0xf2]),
    };
    expect(await call(upload('deploy_ui5', 'create', {}, files))).toMatchObject({ outcome: 'deployed' });
    const stored = sap.apps.get(APP)!.files;
    for (const [path, data] of Object.entries(files))
      expect(stored.get(path)!.equals(Buffer.from(data as string))).toBe(true);
  });
});

describe('undeploy_ui5', () => {
  it('removes the app with one DELETE and rereads', async () => {
    sap.addApp(APP, 'ZPKG', OLD);
    expect(await call(removal())).toMatchObject({ isError: false, outcome: 'removed', changed: 'yes', verified: true });
    expect(sap.apps.has(APP)).toBe(false);
    expect(sap.writes.map((write) => write.method)).toEqual(['DELETE']);
  });

  it('refuses a missing app and arguments of an upload', async () => {
    expectNothingSent(await call(removal()), 'app_not_found');
    sap.addApp(APP, 'ZPKG', OLD);
    expectNothingSent(await call(removal({ mode: 'update' })), 'invalid_request');
  });

  it('does not say removed while the app is still there', async () => {
    sap.addApp(APP, 'ZPKG', OLD);
    sap.writeFault = () => new Response(null, { status: 204 });
    expect(await call(removal())).toMatchObject({ isError: true, code: 'still_present', changed: 'unknown' });
  });

  it('does not repeat a 400, unlike SAP’s own client', async () => {
    sap.addApp(APP, 'ZPKG', OLD);
    sap.writeFault = () => sapError(400, '/UI5/UI5_REP_LOAD/040', 'rejected');
    expect(await call(removal())).toMatchObject({ code: 'sap_rejected', changed: 'unknown' });
    expect(sap.writes).toHaveLength(1);
  });
});

describe('switches, scopes and identity', () => {
  const args = () => upload('deploy_ui5', 'create');
  it.each([
    ['own switch off', { config: { allowUi5Deploy: false } }, 'ui5_deploy_disabled'],
    ['safety without the switch', { safety: { allowUi5Deploy: undefined } }, 'ui5_deploy_disabled'],
    ['writes off', { safety: { allowWrites: false } }, 'writes_disabled'],
    ['transport writes off', { safety: { allowTransportWrites: false } }, 'writes_disabled'],
  ])('%s', async (_name, options, code) => {
    sap.addApp('ZOLD', 'ZPKG', OLD);
    expectNothingSent(await call(args(), options as Options), code);
    expectNothingSent(await call({ ...args(), action: 'check_ui5' }, options as Options), code);
    expectNothingSent(await call(removal({ name: 'ZOLD' }), options as Options), code);
    expect(sap.calls).toEqual([]);
  });

  it('needs the write scope', async () => {
    expect((await call(args(), { scopes: ['read'] })).text).toContain("Insufficient scope: 'write'");
    expect((await call({ ...args(), action: 'check_ui5' }, { scopes: ['read'] })).text).toContain('Insufficient scope');
    expect(sap.calls).toEqual([]);
  });

  it('can be denied one action at a time', async () => {
    const denied = { config: { denyActions: ['SAPManage.undeploy_ui5'] } };
    expect((await call(removal(), denied)).text).toContain('denied by server policy');
    expect(await call(args(), denied)).toMatchObject({ outcome: 'deployed' });
  });

  it('on SAP Cloud a technical user can update but not create', async () => {
    const cloud: Options = { config: { systemType: 'btp' } };
    expectNothingSent(await call(args(), cloud), 'create_not_supported');
    expect(await call(args(), { ...cloud, perUser: true })).toMatchObject({ outcome: 'deployed' });
    expect(await call(upload('deploy_ui5', 'update'), cloud)).toMatchObject({ outcome: 'deployed' });
  });

  it('hides SAP text with minimal errors, and keeps the codes', async () => {
    const answer = await call({ ...args(), action: 'check_ui5' }, { config: { minimalErrors: true } });
    expect(answer).toMatchObject({ testResult: 'ok', log: '', logTruncated: true });
    expect(answer.messages[0]).toMatchObject({ code: '/UI5/UI5_REP_LOAD/004', text: '' });
  });
});

describe('no failure is silent', () => {
  const broken = (code: string) => {
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) });
  };

  it('says why there was no answer', async () => {
    sap.writeFault = () => broken('ECONNRESET');
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ code: 'no_answer', cause: 'ECONNRESET' });
    sap.writeFault = () => {
      throw new DOMException('too late', 'TimeoutError');
    };
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ code: 'no_answer', cause: 'timeout' });
    mockFetch.mockImplementation(async () => broken('ENOTFOUND'));
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ code: 'sap_unreachable', cause: 'ENOTFOUND' });
  });

  it('an unexpected fault after the send is unknown, never a plain error', async () => {
    sap.writeFault = (_write, save) => {
      sap.serviceFault = () => new Response('', { status: 500 });
      vi.spyOn(logger, 'warn').mockImplementationOnce(() => {
        throw new TypeError('a bug');
      });
      return save();
    };
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({
      isError: true,
      outcome: 'unknown',
      changed: 'unknown',
      code: 'unexpected_answer',
      sent: true,
      cause: 'TypeError',
    });
  });

  it('logs a read that failed around the write, and the answer says what is not known', async () => {
    const warn = vi.spyOn(logger, 'warn');
    sap.lockCheckBroken = true;
    expect(await call(upload('deploy_ui5', 'create'))).toMatchObject({ outcome: 'deployed', lockKnown: false });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('UI5 deployment'),
      expect.objectContaining({ step: 'transport lock', cause: 'HTTP 400' }),
    );
    sap.writeFault = (_write, save) => {
      sap.serviceFault = () => new Response('', { status: 500 });
      return save();
    };
    const answer = await call(upload('deploy_ui5', 'update'));
    expect(answer).toMatchObject({ outcome: 'deployed', package: { actual: null, changed: null } });
    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ step: 'package after the write' }));
  });
});

describe('security token', () => {
  it('comes from the repository service itself', async () => {
    await call(upload('deploy_ui5', 'create'));
    expect(sap.writes[0]!.headers.get('x-csrf-token')).toBe('service-token');
  });

  it('is fetched before the write when the service sends none, and nothing is sent without it', async () => {
    const noToken = () => new Response(JSON.stringify({ d: { EntitySets: [] } }), { status: 200 });
    sap.serviceFault = noToken;
    await call(upload('deploy_ui5', 'create'));
    const post = sap.calls.findIndex((entry) => entry.startsWith('POST /sap/opu'));
    expect(sap.calls[post - 1]).toMatch(/^(HEAD|GET) \/sap\/bc\/adt\/core\/discovery/);
    sap.writes.length = 0;
    mockFetch.mockImplementation(async (url: unknown, init: any) =>
      String(url).includes('/core/discovery') ? new Response('', { status: 500 }) : sap.fetch(url, init),
    );
    expectNothingSent(await call(upload('deploy_ui5', 'create')), 'sap_unreachable');
  });
});

describe('the write request', () => {
  it('has seven minutes, the reads around it one', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const limits: Record<string, number> = {};
    mockFetch.mockImplementation(async (url: unknown, init: any) => {
      limits[`${init.method} ${new URL(String(url)).pathname}`] = timeout.mock.lastCall![0];
      return sap.fetch(url, init);
    });
    await call(upload('deploy_ui5', 'create'));
    expect(limits['POST /sap/opu/odata/UI5/ABAP_REPOSITORY_SRV/Repositories']).toBe(420_000);
    expect(limits['GET /sap/opu/odata/UI5/ABAP_REPOSITORY_SRV/']).toBe(60_000);
    timeout.mockRestore();
  });

  it('keeps the archive out of the HTTP debug log', async () => {
    vi.stubEnv('ARC1_LOG_HTTP_DEBUG', 'true');
    const audit = vi.spyOn(logger, 'emitAudit');
    const args = upload('deploy_ui5', 'create');
    try {
      await call(args);
      sap.writeFault = () => sapError(400, 'X/1', 'no');
      await call({ ...args, mode: 'update', description: undefined });
      const written = JSON.stringify(audit.mock.calls);
      expect(written).toContain('/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV/Repositories');
      expect(written).not.toContain(args.archive.slice(0, 40));
    } finally {
      audit.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
