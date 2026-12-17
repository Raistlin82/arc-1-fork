import { describe, expect, it, vi } from 'vitest';
import type { AdtHttpClient, AdtResponse } from '../../../src/adt/http.js';
import { defaultSafetyConfig, type SafetyConfig, unrestrictedSafetyConfig } from '../../../src/adt/safety.js';
import { DEFAULT_CONFIG, MAX_NOTES_PER_CALL, readConfig } from '../../../src/extensions/nova-sap-notes/config.js';
import {
  CONTRACT_VERSION,
  MAX_RESPONSE_BYTES,
  MAX_TEXT_CHARS,
  normalizeNoteList,
  normalizeNoteNumber,
  SERVICE_ID,
} from '../../../src/extensions/nova-sap-notes/contract.js';
import plugin, { createNovaSapNotesPlugin } from '../../../src/extensions/nova-sap-notes/index.js';
import { createNovaSapNotesTools } from '../../../src/extensions/nova-sap-notes/tools.js';
import { AdtSafetyError, type PluginToolDefinition, type ToolContext } from '../../../src/public/index.js';
import { createMockToolContext } from '../../../src/public/testing.js';
import { createSafeHttpClient } from '../../../src/server/safe-http-client.js';

const SERVICE = DEFAULT_CONFIG.servicePath;
const env = { service: SERVICE_ID, contractVersion: CONTRACT_VERSION, servicePackage: '$ZNOVA' };

function tool(name: string, config = DEFAULT_CONFIG): PluginToolDefinition {
  const found = createNovaSapNotesTools(config).find((t) => t.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

const download = () => tool('Custom_NovaSapNotesDownload');
const status = () => tool('Custom_NovaSapNotesStatus');
const text = () => tool('Custom_NovaSapNotesText');

function mockCtx(responses: Record<string, unknown>, pkg: string | Error = '$ZNOVA') {
  const resolveObjectPackage = vi.fn(async () => {
    if (pkg instanceof Error) throw pkg;
    return pkg;
  });
  const ctx = createMockToolContext({
    responses: Object.fromEntries(
      Object.entries(responses).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
    ),
    client: { resolveObjectPackage } as unknown as ToolContext['client'],
    requestId: 'req-1\r\nX-Evil: 1',
  });
  return { ctx, resolveObjectPackage };
}

function parse(result: { content: { text: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

describe('nova-sap-notes: note numbers', () => {
  it('normalizes to the 10-digit SNOTE form, de-duplicates and keeps order', () => {
    expect(normalizeNoteNumber(' 2267308 ')).toBe('0002267308');
    expect(normalizeNoteList(['2267308', '0002267308', '12'], 20)).toEqual(['0002267308', '0000000012']);
  });

  it.each(['', 'abc', '12a', '-1', '+5', '12345678901', '0000', '1 2', 'KBA123', '1e3'])('refuses %j', (raw) => {
    expect(() => normalizeNoteNumber(raw)).toThrow(/Invalid SAP note number/);
  });

  it('enforces the per-call cap after de-duplication', () => {
    const many = Array.from({ length: 21 }, (_, i) => String(i + 1));
    expect(() => normalizeNoteList(many, 20)).toThrow(/at most 20/);
    expect(() => normalizeNoteList([], 20)).toThrow(/at least one/);
  });
});

describe('nova-sap-notes: configuration', () => {
  it('uses safe defaults', () => {
    expect(readConfig({})).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG.localPackage).toBe('$ZNOVA');
    expect(DEFAULT_CONFIG.maxNotesPerCall).toBe(20);
  });

  it('accepts a lower cap and an ICF path', () => {
    const c = readConfig({
      NOVA_SAP_NOTES_SERVICE_PATH: '/sap/bc/znova/sap_notes',
      NOVA_SAP_NOTES_PACKAGE: '$znova_dev',
      NOVA_SAP_NOTES_HANDLER_CLASS: 'zcl_x',
      NOVA_SAP_NOTES_MAX_PER_CALL: '5',
    });
    expect(c).toEqual({
      servicePath: '/sap/bc/znova/sap_notes',
      localPackage: '$ZNOVA_DEV',
      handlerClass: 'ZCL_X',
      maxNotesPerCall: 5,
    });
  });

  it.each([
    ['NOVA_SAP_NOTES_SERVICE_PATH', '/sap/bc/adt/oo/classrun/zx'],
    ['NOVA_SAP_NOTES_SERVICE_PATH', '/sap/bc/ADT'],
    ['NOVA_SAP_NOTES_SERVICE_PATH', '/sap/bc/../adt/x'],
    ['NOVA_SAP_NOTES_SERVICE_PATH', 'https://evil.example/sap/x'],
    ['NOVA_SAP_NOTES_SERVICE_PATH', '/sap/x?y=1'],
    ['NOVA_SAP_NOTES_SERVICE_PATH', '/other/path'],
    ['NOVA_SAP_NOTES_PACKAGE', 'ZNOVA'],
    ['NOVA_SAP_NOTES_PACKAGE', '$TMP/../Z'],
    ['NOVA_SAP_NOTES_HANDLER_CLASS', 'ZCL X'],
    ['NOVA_SAP_NOTES_MAX_PER_CALL', '21'],
    ['NOVA_SAP_NOTES_MAX_PER_CALL', '0'],
    ['NOVA_SAP_NOTES_MAX_PER_CALL', '2.5'],
  ])('refuses %s=%j at load time', (key, value) => {
    expect(() => readConfig({ [key]: value })).toThrow(/nova-sap-notes/);
  });

  it('exports a valid FEAT-61 plugin (apiVersion 1, three Custom_ tools, on-prem only)', () => {
    expect(plugin.apiVersion).toBe(1);
    expect(plugin.name).toBe('nova-sap-notes');
    expect(plugin.tools.map((t) => t.name)).toEqual([
      'Custom_NovaSapNotesDownload',
      'Custom_NovaSapNotesStatus',
      'Custom_NovaSapNotesText',
    ]);
    expect(plugin.tools.every((t) => t.availableOn === 'onprem')).toBe(true);
    expect(createNovaSapNotesPlugin(DEFAULT_CONFIG).tools).toHaveLength(3);
  });

  it('declares write scope only for the download and data scope for the reads', () => {
    expect(download().policy).toEqual({ scope: 'write', opType: 'W' });
    expect(status().policy).toEqual({ scope: 'data', opType: 'Q' });
    expect(text().policy).toEqual({ scope: 'data', opType: 'Q' });
  });

  it('input schemas reject extra keys (no implement/delete flag can be smuggled in)', () => {
    expect(download().schema.safeParse({ notes: ['1'], implement: true }).success).toBe(false);
    expect(download().schema.safeParse({ notes: Array.from({ length: 21 }, () => '1') }).success).toBe(false);
    expect(text().schema.safeParse({ note: '1', language: 'E' }).success).toBe(false);
  });
});

describe('nova-sap-notes: download', () => {
  it('POSTs only the normalized note list to the service and reports outcomes', async () => {
    const { ctx, resolveObjectPackage } = mockCtx({
      [`${SERVICE}/download`]: {
        ...env,
        results: [
          { note: '0002267308', outcome: 'scheduled', jobName: 'ZNOVA_NOTE_0002267308', jobCount: '10101010' },
          { note: '0000000012', outcome: 'refused', message: 'already downloaded in the current version' },
        ],
      },
    });
    const out = parse(await download().handler({ notes: ['2267308', '12', '0002267308'] }, ctx));
    expect(resolveObjectPackage).toHaveBeenCalledWith('/sap/bc/adt/oo/classes/zcl_nova_sap_notes_http');
    expect(ctx.httpCalls).toEqual([
      { method: 'POST', path: `${SERVICE}/download`, body: '{"notes":["0002267308","0000000012"]}' },
    ]);
    expect(out.implemented).toBe(false);
    expect(out.results).toHaveLength(2);
    expect(out.unconfirmed).toBeUndefined();
  });

  it('reports notes the service did not confirm', async () => {
    const { ctx } = mockCtx({
      [`${SERVICE}/download`]: { ...env, results: [{ note: '0000000001', outcome: 'scheduled' }] },
    });
    const out = parse(await download().handler({ notes: ['1', '2'] }, ctx));
    expect(out.unconfirmed).toEqual(['0000000002']);
  });

  it('refuses an answer naming notes that were not requested', async () => {
    const { ctx } = mockCtx({
      [`${SERVICE}/download`]: { ...env, results: [{ note: '0000000009', outcome: 'scheduled' }] },
    });
    await expect(download().handler({ notes: ['1'] }, ctx)).rejects.toThrow(/not requested/);
  });

  it.each([
    ['not JSON', '<html>logon</html>', /not JSON/],
    ['wrong service id', { service: 'other', contractVersion: 1, results: [] }, /unrecognized download answer/],
    ['wrong contract version', { service: SERVICE_ID, contractVersion: 2, results: [] }, /unrecognized/],
    ['unknown outcome', { ...env, results: [{ note: '0000000001', outcome: 'implemented' }] }, /unrecognized/],
  ])('refuses an answer that is %s', async (_label, body, error) => {
    const { ctx } = mockCtx({ [`${SERVICE}/download`]: body });
    await expect(download().handler({ notes: ['1'] }, ctx)).rejects.toThrow(error);
  });

  it('refuses an answer from a service that reports another package', async () => {
    const { ctx } = mockCtx({
      [`${SERVICE}/download`]: { ...env, servicePackage: 'ZTRANSPORTABLE', results: [] },
    });
    await expect(download().handler({ notes: ['1'] }, ctx)).rejects.toThrow(/package 'ZTRANSPORTABLE'/);
  });

  it('refuses an oversized answer before parsing', async () => {
    const { ctx } = mockCtx({ [`${SERVICE}/download`]: 'x'.repeat(MAX_RESPONSE_BYTES + 1) });
    await expect(download().handler({ notes: ['1'] }, ctx)).rejects.toThrow(/exceeds/);
  });

  it('never reaches the service when the handler class is not in the local package', async () => {
    for (const pkg of ['ZNOVA', '$TMP', '', new Error('404 not found')]) {
      const { ctx } = mockCtx({}, pkg);
      await expect(download().handler({ notes: ['1'] }, ctx)).rejects.toBeInstanceOf(AdtSafetyError);
      expect(ctx.httpCalls).toEqual([]);
    }
  });

  it('validates note numbers before any SAP call', async () => {
    const { ctx, resolveObjectPackage } = mockCtx({});
    await expect(download().handler({ notes: ['12;DROP'] }, ctx)).rejects.toThrow(/Invalid SAP note number/);
    expect(resolveObjectPackage).not.toHaveBeenCalled();
    expect(ctx.httpCalls).toEqual([]);
  });

  it('honours a lower operator cap', async () => {
    const low = tool('Custom_NovaSapNotesDownload', { ...DEFAULT_CONFIG, maxNotesPerCall: 2 });
    const { ctx } = mockCtx({});
    await expect(low.handler({ notes: ['1', '2', '3'] }, ctx)).rejects.toThrow(/at most 2/);
  });
});

describe('nova-sap-notes: download through the real ctx.http gates', () => {
  function gatedCtx(safety: SafetyConfig, allowRawWrites: boolean, scope: 'write' | 'data' = 'write') {
    const post = vi.fn(
      async (): Promise<AdtResponse> => ({
        statusCode: 200,
        headers: {},
        body: JSON.stringify({ ...env, results: [{ note: '0000000001', outcome: 'scheduled' }] }),
      }),
    );
    const underlying = { post, get: vi.fn(), head: vi.fn(), put: vi.fn(), delete: vi.fn() } as unknown as AdtHttpClient;
    const base = createMockToolContext({
      client: { resolveObjectPackage: async () => '$ZNOVA' } as unknown as ToolContext['client'],
    });
    const ctx: ToolContext = {
      ...base,
      http: createSafeHttpClient(underlying, safety, 'Custom_NovaSapNotesDownload', scope, allowRawWrites),
    };
    return { ctx, post };
  }

  it('is refused while SAP_ALLOW_PLUGIN_RAW_WRITES is off', async () => {
    const { ctx, post } = gatedCtx(unrestrictedSafetyConfig(), false);
    await expect(download().handler({ notes: ['1'] }, ctx)).rejects.toThrow(/SAP_ALLOW_PLUGIN_RAW_WRITES/);
    expect(post).not.toHaveBeenCalled();
  });

  it('is refused while SAP_ALLOW_WRITES is off (server ceiling)', async () => {
    const { ctx, post } = gatedCtx(defaultSafetyConfig(), true);
    await expect(download().handler({ notes: ['1'] }, ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    expect(post).not.toHaveBeenCalled();
  });

  it('runs only with both opt-ins and the write scope', async () => {
    const { ctx, post } = gatedCtx(unrestrictedSafetyConfig(), true);
    const out = parse(await download().handler({ notes: ['1'] }, ctx));
    expect(out.results).toEqual([{ note: '0000000001', outcome: 'scheduled' }]);
    expect(post).toHaveBeenCalledTimes(1);
    const [path, body, contentType, headers] = post.mock.calls[0] as unknown as [string, string, string, object];
    expect([path, body, contentType]).toEqual([`${SERVICE}/download`, '{"notes":["0000000001"]}', 'application/json']);
    expect(headers).toEqual({ Accept: 'application/json', 'X-Nova-Request-Id': 'test-request' });
  });

  it('always sends the correlation header the service requires on POST (CSRF barrier)', async () => {
    const { ctx, post } = gatedCtx(unrestrictedSafetyConfig(), true);
    await download().handler({ notes: ['1'] }, { ...ctx, requestId: '\r\n' });
    const headers = (post.mock.calls[0] as unknown as [string, string, string, Record<string, string>])[3];
    expect(headers['X-Nova-Request-Id']).toBe('nova');
  });
});

describe('nova-sap-notes: status and text', () => {
  it('GETs the status of the normalized notes and forwards only declared fields', async () => {
    const { ctx } = mockCtx({
      [`${SERVICE}/status?notes=0002267308,0000000012`]: {
        ...env,
        notes: [
          {
            note: '0002267308',
            downloaded: true,
            version: '0012',
            language: 'E',
            title: 'Some title',
            processingStatus: 'NEW',
            implementationStatus: '-',
            validityRanges: 3,
            correctionObjects: 7,
            jobs: [{ jobName: 'ZNOVA_NOTE_0002267308', jobCount: '10101010', status: 'F' }],
            secret: 'dropped',
          },
          { note: '0000000012', downloaded: false },
        ],
      },
    });
    const out = parse(await status().handler({ notes: ['2267308', '12'] }, ctx));
    expect(ctx.httpCalls[0]).toEqual({ method: 'GET', path: `${SERVICE}/status?notes=0002267308,0000000012` });
    const notes = out.notes as Record<string, unknown>[];
    expect(notes[0].correctionObjects).toBe(7);
    expect(notes[0]).not.toHaveProperty('secret');
    expect(notes[1].downloaded).toBe(false);
  });

  it('reads one note text and cuts it at the character limit', async () => {
    const long = 'a'.repeat(MAX_TEXT_CHARS + 5);
    const { ctx } = mockCtx({
      [`${SERVICE}/text?note=0002267308`]: { ...env, note: '0002267308', format: 'html', text: long },
    });
    const out = parse(await text().handler({ note: '2267308' }, ctx));
    expect((out.text as string).length).toBe(MAX_TEXT_CHARS);
    expect(out.truncated).toBe(true);
    expect(out.totalChars).toBe(MAX_TEXT_CHARS + 5);
  });

  it('does not split a surrogate pair at the cut', async () => {
    const body = `${'a'.repeat(MAX_TEXT_CHARS - 1)}😀tail`;
    const { ctx } = mockCtx({
      [`${SERVICE}/text?note=0000000001`]: { ...env, note: '0000000001', format: 'text', text: body },
    });
    const out = parse(await text().handler({ note: '1' }, ctx));
    expect(out.text).toBe('a'.repeat(MAX_TEXT_CHARS - 1));
  });

  it('refuses a text answer for another note', async () => {
    const { ctx } = mockCtx({
      [`${SERVICE}/text?note=0000000001`]: { ...env, note: '0000000002', format: 'text', text: 'x' },
    });
    await expect(text().handler({ note: '1' }, ctx)).rejects.toThrow(/not 0000000001/);
  });

  it('read tools also stop when the service class is not local', async () => {
    const { ctx } = mockCtx({}, 'ZTRANSPORTABLE');
    await expect(status().handler({ notes: ['1'] }, ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    await expect(text().handler({ note: '1' }, ctx)).rejects.toBeInstanceOf(AdtSafetyError);
    expect(ctx.httpCalls).toEqual([]);
  });

  it('read tools never POST', async () => {
    const { ctx } = mockCtx({
      [`${SERVICE}/status?notes=0000000001`]: { ...env, notes: [] },
      [`${SERVICE}/text?note=0000000001`]: { ...env, note: '0000000001', format: 'text', text: 'x' },
    });
    await status().handler({ notes: ['1'] }, ctx);
    await text().handler({ note: '1' }, ctx);
    expect(ctx.httpCalls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('keeps the per-call cap at 20', () => {
    expect(MAX_NOTES_PER_CALL).toBe(20);
  });
});
