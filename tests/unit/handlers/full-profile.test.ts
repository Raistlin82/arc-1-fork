/**
 * PO decision 2026-12-17 (ADR-0017, "One full profile"): there is ONE "full" profile, `FULL`, and it
 * turns on every server-ceiling gate that shapes the tool surface — transport history read included.
 * No parallel "full" variants: a new gate flag joins `FULL`, not a new profile.
 */
import { describe, expect, it } from 'vitest';
import { getToolDefinitions } from '../../../src/handlers/tools.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { FULL, fullConfig } from './handler-test-config.js';

// Gates that do not shape the built-in tool surface (HTTP auth bypass, plugin execution tiers).
const NOT_TOOL_SURFACE = new Set([
  'allowHttpNoAuth',
  'allowPluginExecute',
  'allowPluginRawWrites',
  'allowPluginDataRead',
]);

describe('the single FULL profile', () => {
  const gateFlags = Object.entries(DEFAULT_CONFIG)
    .filter(([key, value]) => /^allow[A-Z]/.test(key) && typeof value === 'boolean' && !NOT_TOOL_SURFACE.has(key))
    .map(([key]) => key);

  it('covers the known gates', () => {
    expect(gateFlags).toEqual(
      expect.arrayContaining([
        'allowWrites',
        'allowDataPreview',
        'allowFreeSQL',
        'allowTransportWrites',
        'allowTransportHistoryRead',
        'allowGitWrites',
      ]),
    );
  });

  it.each(gateFlags)('turns on %s', (flag) => {
    expect((FULL as Record<string, unknown>)[flag]).toBe(true);
  });

  it.each([false, true])('advertises SAPTransport import_status (btp=%s)', (isBtp) => {
    const tool = getToolDefinitions(fullConfig(isBtp)).find((t) => t.name === 'SAPTransport')!;
    const actions = (tool.inputSchema as Record<string, any>).properties.action.enum as string[];
    expect(actions).toContain('import_status');
  });
});
