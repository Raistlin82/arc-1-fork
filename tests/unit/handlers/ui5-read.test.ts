/** Exact bytes and service state of deployed UI5 apps (ADR-0019). They do not need the deployment switch. */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { FakeUi5Sap, icfInactive, pathClosed, sapError } from '../../helpers/fake-ui5-sap.js';
import { sha256 } from '../../helpers/ui5-zip.js';
import { AdtClient, mockFetch } from './setup-undici-mock.js';

const { defaultSafetyConfig } = await import('../../../src/adt/safety.js');
const { handleToolCall } = await import('../../../src/handlers/dispatch.js');

const ALL_BYTES = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
let sap: FakeUi5Sap;
beforeEach(() => {
  sap = new FakeUi5Sap();
  mockFetch.mockReset();
  mockFetch.mockImplementation(sap.fetch);
});

async function read(args: Record<string, unknown>) {
  const client = new AdtClient({
    baseUrl: 'http://sap:8000',
    username: 'u',
    password: 'p',
    safety: defaultSafetyConfig(),
  });
  return handleToolCall(client, DEFAULT_CONFIG, 'SAPRead', args);
}
const exact = async (include: string | undefined, name = 'ZAPP') => {
  const result = await read({ type: 'BSP', name, include, format: 'structured' });
  return { isError: result.isError, text: result.content[0]!.text, json: () => JSON.parse(result.content[0]!.text) };
};

describe('SAPRead BSP format=structured', () => {
  it.each([
    ['every byte value', ALL_BYTES],
    ['CRLF, trailing spaces and a long line', Buffer.from(`a  \r\n${'x'.repeat(400)}\r\n`)],
    ['UTF-8 with a byte order mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('però')])],
    ['Latin-1 text', Buffer.from([0x70, 0x65, 0x72, 0xf2])],
    ['an empty file', Buffer.alloc(0)],
  ])('returns %s unchanged', async (_name, bytes) => {
    sap.addApp('ZAPP', 'ZPKG', { 'i18n/File.bin': bytes });
    const file = (await exact('i18n/File.bin')).json();
    expect(Buffer.from(file.contentBase64, 'base64').equals(bytes)).toBe(true);
    expect(file).toMatchObject({
      kind: 'file',
      app: 'ZAPP',
      path: 'i18n/File.bin',
      size: bytes.length,
      sha256: sha256(bytes),
    });
  });

  it('reads an index.html served as HTML: it is a file, not a logon page', async () => {
    const page = '<!DOCTYPE html><html><script id="sap-ui-bootstrap"></script></html>';
    sap.addApp('ZAPP', 'ZPKG', { 'index.html': page });
    const file = (await exact('index.html')).json();
    expect(Buffer.from(file.contentBase64, 'base64').toString()).toBe(page);
  });

  const saml =
    '<html><body onload="document.forms[0].submit()"><form method="post" action="https://idp.example/sso">' +
    '<input type="hidden" name="SAMLRequest" value="x"/></form></body></html>';
  it.each([
    ['the SAP logon form', 'index.html', '<html><form id="loginForm"><input name="sap-password"></form></html>'],
    ['a SAML form in place of a script', 'Component.js', saml],
    ['a SAML form in place of a page', 'index.html', saml],
    ['the logon error page', 'index.html', '<html><head><title>Logon Error Message</title></head></html>'],
    [
      'an identity provider page',
      'a.htm',
      '<html><form action="/saml2/idp/sso"><input name="j_username"></form></html>',
    ],
    ['any page in place of another type', 'manifest.json', '<html><body>Maintenance</body></html>'],
    ['an empty page: it proves nothing', 'index.html', ''],
  ])('never returns as a file: %s', async (_name, path, page) => {
    sap.addApp('ZAPP', 'ZPKG', { [path]: page });
    sap.contentType = () => 'text/html; charset=utf-8';
    const answer = await exact(path);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('Nothing was read');
  });

  it.each([
    ['manifest.json', 'application/json', '{"a":1}'],
    ['view/a.fragment.html', 'application/octet-stream', '<div>x</div>'],
    ['a.xsl', 'text/plain', '<html><body/></html>'],
    ['empty.js', 'application/javascript', ''],
  ])('the checks of the transport do not touch %s sent as %s', async (path, type, text) => {
    sap.addApp('ZAPP', 'ZPKG', { [path]: text });
    sap.contentType = () => type;
    expect((await exact(path)).json()).toMatchObject({ kind: 'file', size: text.length });
  });

  it.each([
    ['no type', () => new Response(new TextEncoder().encode('x'))],
    ['JSON', () => new Response('{}', { headers: { 'content-type': 'application/json' } })],
    ['Atom without a feed', () => new Response('<error/>', { headers: { 'content-type': 'application/atom+xml' } })],
    ['an empty Atom', () => new Response('', { headers: { 'content-type': 'application/atom+xml' } })],
  ])('the root of an app is a listing or an error: %s', async (_name, fault) => {
    sap.addApp('ZAPP', 'ZPKG', { 'a.js': 'x' });
    sap.filesFault = fault;
    const answer = await exact(undefined);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('folder listing');
  });

  it('lists a folder', async () => {
    sap.addApp('ZAPP', 'ZPKG', { 'manifest.json': '{}', 'i18n/a.properties': 'x' });
    expect((await exact(undefined)).json()).toMatchObject({
      kind: 'folder',
      entries: [
        { name: 'manifest.json', path: '/manifest.json', type: 'file' },
        { name: 'i18n', path: '/i18n', type: 'folder' },
      ],
    });
  });

  it('reads a namespaced app', async () => {
    sap.addApp('/ACME/APP', 'ZPKG', { 'a.js': 'x' });
    expect((await exact('a.js', '/ACME/APP')).json()).toMatchObject({ app: '/ACME/APP', size: 1 });
  });

  it('leaves the text read as it was', async () => {
    sap.addApp('ZAPP', 'ZPKG', { 'a.js': 'let a;' });
    expect((await read({ type: 'BSP', name: 'ZAPP', include: 'a.js' })).content[0]!.text).toBe('let a;');
  });
});

describe('SAPRead BSP_DEPLOY format=structured', () => {
  const state = async () =>
    JSON.parse((await read({ type: 'BSP_DEPLOY', name: 'zapp', format: 'structured' })).content[0]!.text);

  it('says present and absent', async () => {
    expect(await state()).toMatchObject({ service: 'active', app: 'absent' });
    sap.addApp('ZAPP', 'ZPKG', {});
    expect(await state()).toMatchObject({ service: 'active', app: 'present', info: { package: 'ZPKG' } });
  });

  it.each([
    ['fresh when SAP says so', { 'sap-cache-control': '+0' }, false],
    ['possibly old otherwise, also on the first read', undefined, true],
  ])('calls an absent app %s', async (_name, headers, stale) => {
    const body = JSON.stringify({ error: { code: '/IWBEP/CM_MGW_RT/020', message: { value: 'Resource not found' } } });
    sap.appFault = () => new Response(body, { status: 404, headers });
    expect(await state()).toMatchObject({ service: 'active', app: 'absent', absentMayBeStale: stale });
  });

  it('a folder path starts with a slash and can be sent back as it is', async () => {
    sap.addApp('ZAPP', 'ZPKG', { 'i18n/a.properties': 'x' });
    const path = (await exact('i18n')).json().entries[0].path;
    expect(path).toBe('/i18n/a.properties');
    expect((await exact(path)).json()).toMatchObject({ kind: 'file', path: 'i18n/a.properties' });
  });

  it.each([
    ['inactive', () => icfInactive(404)],
    ['inactive', () => sapError(403, '/IWFND/MED/170', 'No service')],
    ['path_closed', () => pathClosed()],
    ['not_authorized', () => sapError(403, '/IWFND/CM_CONSUMER/101', 'No authorization')],
    ['unknown', () => new Response('', { status: 404 })],
  ])('says %s and never "absent"', async (service, fault) => {
    sap.serviceFault = fault;
    expect(await state()).toMatchObject({ service, app: 'unknown' });
  });

  it('writes nothing and leaves the plain read as it was', async () => {
    const plain = await read({ type: 'BSP_DEPLOY', name: 'ZAPP' });
    expect(plain.content[0]!.text).toBe('App "ZAPP" not found in ABAP Repository.');
    expect(sap.writes).toHaveLength(0);
  });
});
