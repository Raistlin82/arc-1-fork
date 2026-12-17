import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';
import { sanitizeConfigForUi, sanitizeSafetyConfig } from '../../../src/server/ui-state.js';

describe('ui-state: data-read opt-ins are visible to operators', () => {
  it('shows SAP_ALLOW_PLUGIN_DATA_READ and SAP_ALLOW_TRANSPORT_HISTORY_READ, off by default', () => {
    expect(sanitizeSafetyConfig(DEFAULT_CONFIG)).toMatchObject({
      allowTransportHistoryRead: false,
      allowPluginDataRead: false,
    });
    expect(sanitizeConfigForUi(DEFAULT_CONFIG)).toMatchObject({ plugins: { allowDataRead: false } });
  });

  it('reports them when an administrator turns them on', () => {
    const config = { ...DEFAULT_CONFIG, allowTransportHistoryRead: true, allowPluginDataRead: true };
    expect(sanitizeSafetyConfig(config)).toMatchObject({ allowTransportHistoryRead: true, allowPluginDataRead: true });
    expect(sanitizeConfigForUi(config)).toMatchObject({ plugins: { allowDataRead: true } });
  });
});
