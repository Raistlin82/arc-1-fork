/** SAP_ALLOW_UI5_DEPLOY: off by default, invisible while off, and closed on every path that could lose it (ADR-0019). */
import { describe, expect, it } from 'vitest';
import {
  checkUi5Deploy,
  defaultSafetyConfig,
  deriveUserSafety,
  deriveUserSafetyFromProfile,
  type SafetyConfig,
  unrestrictedSafetyConfig,
} from '../../../src/adt/safety.js';
import { getToolDefinitions } from '../../../src/handlers/tools.js';
import { sanitizeArgs } from '../../../src/server/audit.js';
import { API_KEY_PROFILES, parseArgs } from '../../../src/server/config.js';
import { detectContradictions } from '../../../src/server/effective-policy-log.js';
import { DEFAULT_CONFIG, type ServerConfig } from '../../../src/server/types.js';
import { features, fullConfig } from './handler-test-config.js';

const on = (extra: Partial<SafetyConfig> = {}): SafetyConfig => ({
  ...unrestrictedSafetyConfig(),
  allowUi5Deploy: true,
  ...extra,
});
const tools = (config: ServerConfig) => getToolDefinitions(config, true, features());

describe('SAP_ALLOW_UI5_DEPLOY', () => {
  it('is off by default and read from the environment and the command line', () => {
    expect(DEFAULT_CONFIG.allowUi5Deploy).toBe(false);
    expect(parseArgs([]).allowUi5Deploy).toBe(false);
    expect(parseArgs(['--allow-ui5-deploy', 'true']).allowUi5Deploy).toBe(true);
    process.env.SAP_ALLOW_UI5_DEPLOY = 'true';
    try {
      expect(parseArgs([]).allowUi5Deploy).toBe(true);
    } finally {
      delete process.env.SAP_ALLOW_UI5_DEPLOY;
    }
  });

  it.each([false, true])('leaves no trace in the tool list while off (btp=%s)', (isBtp) => {
    const off = tools({ ...fullConfig(isBtp), allowUi5Deploy: false });
    expect(JSON.stringify(off)).not.toMatch(/ui5_?deploy|deploy_ui5|check_ui5|upload_ui5|archiveSha256|downloadId/i);
    // It also needs both write switches: alone it advertises nothing.
    for (const missing of [{ allowWrites: false }, { allowTransportWrites: false }]) {
      const config = { ...fullConfig(isBtp), ...missing };
      expect(tools(config)).toEqual(tools({ ...config, allowUi5Deploy: false }));
    }
  });

  it('adds only to SAPManage, and the parts of a large file to SAPRead, when on', () => {
    const off = tools({ ...fullConfig(false), allowUi5Deploy: false });
    const all = tools(fullConfig(false));
    const others = (list: typeof all) => list.filter((tool) => !['SAPManage', 'SAPRead'].includes(tool.name));
    expect(others(all)).toEqual(others(off));
    const readKeys = (list: typeof all) =>
      Object.keys((list.find((tool) => tool.name === 'SAPRead')!.inputSchema as any).properties);
    expect(readKeys(all).filter((key) => !readKeys(off).includes(key))).toEqual(['downloadId', 'offset', 'length']);
    const actions = (all.find((tool) => tool.name === 'SAPManage')!.inputSchema as any).properties.action.enum;
    expect(actions.slice(-4)).toEqual(['upload_ui5', 'check_ui5', 'deploy_ui5', 'undeploy_ui5']);
  });

  it('warns when it cannot work', () => {
    expect(detectContradictions({ ...DEFAULT_CONFIG, allowUi5Deploy: true }).join()).toContain('allowUi5Deploy=true');
  });
});

describe('checkUi5Deploy', () => {
  it('needs its switch, writes, transport writes and an allowed request', () => {
    expect(() => checkUi5Deploy(on(), 'x', 'DEVK900001')).not.toThrow();
    expect(() => checkUi5Deploy(unrestrictedSafetyConfig(), 'x')).toThrow('allowUi5Deploy=false');
    expect(() => checkUi5Deploy({ ...defaultSafetyConfig(), allowUi5Deploy: true }, 'x')).toThrow('allowWrites=false');
    expect(() => checkUi5Deploy(on({ allowTransportWrites: false }), 'x')).toThrow('allowTransportWrites=false');
    expect(() => checkUi5Deploy(on({ allowedTransports: ['QASK*'] }), 'x', 'DEVK900001')).toThrow('blocked');
    expect(() => checkUi5Deploy(on({ userAllowedPackages: [] }), 'x')).toThrow('arc1_packages');
  });

  it('is closed on multi-target routes', () => {
    const multiTargetWrite = {
      target: 'T',
      enabled: true,
      allowedPackages: ['*'],
      allowedTransports: ['*'],
      serverAllowedTransports: [],
    };
    expect(() => checkUi5Deploy(on({ multiTargetWrite }), 'x')).toThrow('allowUi5Deploy=false');
  });

  it('a caller without the transports scope, or a read-only key, does not have it', () => {
    expect(() => checkUi5Deploy(deriveUserSafety(on(), ['write']), 'x')).toThrow('allowTransportWrites=false');
    const key = (profile: string, server = on()) =>
      deriveUserSafetyFromProfile(server, API_KEY_PROFILES[profile]!.safety);
    expect(() => checkUi5Deploy(key('unattended-reader'), 'x')).toThrow('allowWrites=false');
    expect(() => checkUi5Deploy(key('unattended-writer'), 'x')).not.toThrow();
    expect(() => checkUi5Deploy(key('admin', unrestrictedSafetyConfig()), 'x')).toThrow('allowUi5Deploy=false');
  });
});

it.each(['archive', 'chunk'])('the %s never reaches the audit log', (key) => {
  const archive = 'QUJD'.repeat(50);
  expect(JSON.stringify(sanitizeArgs({ action: 'deploy_ui5', [key]: archive }))).not.toContain('QUJD');
  expect(sanitizeArgs({ params: { [key]: archive } })).toEqual({ params: { [key]: '[REDACTED content 200 chars]' } });
});
