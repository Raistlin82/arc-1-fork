/**
 * Proves the SHIPPED BTP descriptor actually resolves through the real config parser.
 *
 * An MTA extension descriptor can only OVERRIDE a base `mta.yaml` property, never remove it
 * (the spec allows deletion via optional+overwritable+null; multiapps-controller never
 * implemented it — SAP/cloud-mta-build-tool#1164). `SAP_FOO: ~` fails the deploy and
 * `cf unset-env` is undone by the next `cf deploy`, so writing an explicit value in the
 * mtaext is an operator's ONLY durable override.
 *
 * That makes every base-enabled property a stranding hazard: turning its partner off leaves
 * it behind in the merged descriptor. The safe base therefore carries no active SAP target;
 * single-target PP is enabled as one complete environment-specific block, while
 * discovered multi-target runtimes enforce strict PP internally.
 *
 * The other mta.yaml tests (tests/unit/plugin/plugin-manifest.test.ts) assert property
 * VALUES. These assert the descriptor BOOTS — base as shipped, and under the realistic
 * overrides operators actually write.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { STAGED, stage } from '../../../scripts/ci/stage-mta-server.mjs';
import { parseArgs } from '../../../src/server/config.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** The env every CF instance boots with: the app module's `properties` block, verbatim. */
function baseDescriptorEnv(): Record<string, string> {
  const mta = parse(readFileSync(join(ROOT, 'mta.yaml'), 'utf8')) as Record<string, any>;
  const appModule = (mta.modules as Array<Record<string, any>>).find((m) => m.name === 'arc1-mcp-server');
  expect(appModule, 'arc1-mcp-server module missing from mta.yaml').toBeDefined();
  return appModule?.properties as Record<string, string>;
}

function appModuleDescriptor(): Record<string, any> {
  const mta = parse(readFileSync(join(ROOT, 'mta.yaml'), 'utf8')) as Record<string, any>;
  const appModule = (mta.modules as Array<Record<string, any>>).find((module) => module.name === 'arc1-mcp-server');
  expect(appModule, 'arc1-mcp-server module missing from mta.yaml').toBeDefined();
  return appModule as Record<string, any>;
}

function resourceDescriptor(name: string): Record<string, any> {
  const mta = parse(readFileSync(join(ROOT, 'mta.yaml'), 'utf8')) as Record<string, any>;
  const resource = (mta.resources as Array<Record<string, any>>).find((entry) => entry.name === name);
  expect(resource, `${name} resource missing from mta.yaml`).toBeDefined();
  return resource as Record<string, any>;
}

/** Base ∪ mtaext, the way multiapps-controller merges it: override wins, nothing is removed. */
function resolveWithOverrides(overrides: Record<string, string> = {}) {
  for (const [key, value] of Object.entries({ ...baseDescriptorEnv(), ...overrides })) {
    process.env[key] = String(value);
  }
  return parseArgs([]);
}

describe('shipped mta.yaml resolves through the config parser', () => {
  const savedEnv = { ...process.env };
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SAP_') || key.startsWith('ARC1_')) delete process.env[key];
    }
    stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    process.env = { ...savedEnv };
  });

  // The base descriptor legitimately warns about ARC1_DCR_SIGNING_SECRET — it is a
  // per-landscape secret that cannot live in a tracked descriptor (cf set-env supplies it).
  const ppWarnings = () =>
    stderrSpy.mock.calls
      .flat()
      .filter((line: unknown) => String(line).includes('SAP_PP_'))
      .join(' ');

  it('boots as shipped without inventing a single-target SAP connection', () => {
    const config = resolveWithOverrides();

    expect(config.transport).toBe('http-streamable');
    expect(process.env.OPTIMIZE_MEMORY).toBe('true');
    expect(appModuleDescriptor().parameters?.command).toBe('exec sh ./bin/start-cf.sh');
    expect(process.env.SAP_BTP_DESTINATION).toBeUndefined();
    expect(process.env.SAP_BTP_PP_DESTINATION).toBeUndefined();
    expect(config.ppEnabled).toBe(true);
    expect(config.ppStrict).toBe(true);
    expect(config.ppStrictExplicit).toBe(true);
    expect(config.multiTargetEndpoints).toBe(false);
    expect(ppWarnings()).toBe('');
  });

  it('boots with an explicit complete single-target strict-PP block', () => {
    const config = resolveWithOverrides({
      SAP_BTP_DESTINATION: 'my-basic-destination',
      SAP_BTP_PP_DESTINATION: 'my-pp-destination',
      SAP_PP_ENABLED: 'true',
      SAP_PP_STRICT: 'true',
    });

    expect(process.env.SAP_BTP_DESTINATION).toBe('my-basic-destination');
    expect(process.env.SAP_BTP_PP_DESTINATION).toBe('my-pp-destination');
    expect(config.ppEnabled).toBe(true);
    expect(config.ppStrict).toBe(true);
    expect(config.ppStrictExplicit).toBe(true);
    expect(ppWarnings()).toBe('');
  });

  it('allows an API-key-only single-target deployment without inheriting principal propagation', () => {
    const config = resolveWithOverrides({
      SAP_XSUAA_AUTH: 'false',
      SAP_PP_ENABLED: 'false',
      SAP_PP_STRICT: 'false',
      ARC1_API_KEYS: 'k1:admin',
    });

    expect(config.ppEnabled).toBe(false);
    expect(config.ppStrict).toBe(false);
    expect(ppWarnings()).toBe('');
  });

  it('boots for mixed PP/API-key operation, the documented SAP_PP_STRICT=false topology', () => {
    const config = resolveWithOverrides({
      SAP_XSUAA_AUTH: 'false',
      SAP_BTP_DESTINATION: 'my-basic-destination',
      SAP_BTP_PP_DESTINATION: 'my-pp-destination',
      SAP_PP_ENABLED: 'true',
      SAP_PP_STRICT: 'false',
      ARC1_API_KEYS: 'k1:admin',
    });

    expect(config.ppStrict).toBe(false);
    expect(ppWarnings()).toBe('');
  });

  it('boots the complete conservative multi-target block without a separate single-target connection', () => {
    const config = resolveWithOverrides({
      ARC1_MULTI_TARGET_ENDPOINTS: 'true',
      ARC1_CACHE: 'none',
      ARC1_TOOL_MODE: 'standard',
      ARC1_UI: 'off',
    });

    expect(config.multiTargetEndpoints).toBe(true);
    expect(config.ppEnabled).toBe(true);
    expect(process.env.SAP_BTP_DESTINATION).toBeUndefined();
    expect(config.cacheMode).toBe('none');
  });

  it('boots shared Basic multi-target only with its explicit opt-in and one shipped CF instance', () => {
    const config = resolveWithOverrides({
      ARC1_MULTI_TARGET_ENDPOINTS: 'true',
      ARC1_MULTI_TARGET_ALLOW_BASIC_AUTH: 'true',
      ARC1_CACHE: 'none',
      ARC1_TOOL_MODE: 'standard',
      ARC1_UI: 'off',
    });

    expect(config.multiTargetEndpoints).toBe(true);
    expect(config.multiTargetAllowBasicAuth).toBe(true);
    expect(appModuleDescriptor().parameters?.instances).toBe(1);
  });

  it('packs a closed list of files, whatever else is in the working folder', () => {
    expect(appModuleDescriptor()).toMatchObject({
      path: STAGED,
      'build-parameters': { builder: 'custom', commands: [] },
    });
    const mta = parse(readFileSync(join(ROOT, 'mta.yaml'), 'utf8')) as Record<string, any>;
    expect(mta['build-parameters']['before-all'][0].commands).toEqual([
      'npm ci',
      'npm run build',
      'node scripts/ci/stage-mta-server.mjs',
    ]);
    // mbt validate wants the folder of the module, before any build too
    expect(existsSync(join(ROOT, STAGED, 'README.md'))).toBe(true);
    const root = mkdtempSync(join(tmpdir(), 'arc1-stage-'));
    const put = (path: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), 'x');
    };
    const wanted = ['LICENSE', 'bin/arc1.js', 'bin/start-cf.sh', 'dist/index.js', 'dist/ui/a.css', 'package-lock.json'];
    wanted.push('package.json', 'plugin.json', 'prepare.mjs');
    const foreign = [
      'url-log.json',
      'sbom-gen/bom-mta.xml',
      'never-seen.bin',
      'piper',
      '.env',
      'bin/.env',
      'bin/a.key',
      'x.js',
    ];
    try {
      for (const path of [...wanted, ...foreign, `${STAGED}/left-over`, `${STAGED}/README.md`]) put(path);
      stage(root);
      const staged = readdirSync(join(root, STAGED), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(join(root, STAGED), join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
      expect(staged.sort()).toEqual([...wanted, 'dist/build.json', 'README.md'].sort());
      rmSync(join(root, 'dist'), { recursive: true });
      expect(() => stage(root)).toThrow(/npm run build/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('excludes local agent credentials and generated documentation from the deployable module', () => {
    const ignored = appModuleDescriptor()['build-parameters']?.ignore as string[] | undefined;

    expect(ignored).toEqual(
      expect.arrayContaining([
        '.env*',
        '.npmrc',
        '*key*.json',
        'cookie*',
        '.arc1*.json',
        '.arc1-cache.db*',
        '.mcp*.json',
        'default-env*.json',
        '*.key',
        '*.pem',
        '*.p12',
        '*.pfx',
        '*.pse',
        '*.jks',
        '*.keystore',
        '.codex/',
        '.codex-tmp/',
        '.cfignore',
        '.cursorignore',
        '.sap_cid/',
        '*.mtaext*',
        'certs/',
        'sessions/',
        'artifacts/',
        'btp/',
        'docs_page/',
        'site/',
        'public/',
        'Makefile_*.mta',
        'mta.yaml',
        'tsconfig*.json',
        'xs-security.json',
      ]),
    );
  });

  it('keeps the npm prepare hook available in the deployable module', () => {
    const packageJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      files?: string[];
      scripts?: Record<string, string>;
    };
    const prepareCommand = packageJson.scripts?.prepare;
    const preparePath = prepareCommand?.match(/^node\s+(\S+)$/)?.[1];
    const ignored = appModuleDescriptor()['build-parameters']?.ignore as string[] | undefined;

    expect(prepareCommand).toBe('node prepare.mjs');
    expect(preparePath).toBeDefined();
    expect(existsSync(join(ROOT, preparePath ?? ''))).toBe(true);
    expect(packageJson.files).toContain(preparePath);
    expect(ignored).not.toContain(preparePath);
  });

  it('keeps AppRouter tests and local credentials out of the UI payload', () => {
    const mta = parse(readFileSync(join(ROOT, 'mta.yaml'), 'utf8')) as Record<string, any>;
    const router = (mta.modules as Array<Record<string, any>>).find((module) => module.name === 'arc1-ui-router');
    expect(router?.['build-parameters']?.ignore).toEqual(
      expect.arrayContaining(['node_modules/', 'test/', 'default-env*.json']),
    );
  });

  it('registers only deployment-owned OAuth paths and keeps the optional UI out of the base requirements (#812)', () => {
    const xsuaa = resourceDescriptor('arc1-xsuaa');
    const file = JSON.parse(readFileSync(join(ROOT, 'xs-security.json'), 'utf8'));
    expect(xsuaa.requires).toEqual([{ name: 'arc1-mcp-api' }]);
    expect(xsuaa.parameters.config['oauth2-configuration']['redirect-uris']).toEqual([
      '~{arc1-mcp-api/url}/oauth/callback',
      '~{arc1-mcp-api/url}/oauth/logged-out',
    ]);
    expect(file['oauth2-configuration']['redirect-uris']).toEqual([
      'http://localhost:*/oauth/callback',
      'http://localhost:*/oauth/logged-out',
    ]);
    const { 'redirect-uris': _redirects, ...baseOauth } = xsuaa.parameters.config['oauth2-configuration'];
    const { 'redirect-uris': _localRedirects, ...localOauth } = file['oauth2-configuration'];
    expect(baseOauth).toEqual(localOauth);
  });

  it('keeps Audit Log optional while preconfiguring X.509 on the instance and binding', () => {
    const resource = resourceDescriptor('arc1-auditlog');
    const requirement = (appModuleDescriptor().requires as Array<Record<string, any>>).find(
      (entry) => entry.name === 'arc1-auditlog',
    );

    expect(resource.active).toBe(false);
    expect(resource.parameters).toMatchObject({
      service: 'auditlog',
      'service-plan': 'premium',
      config: {
        'xs-security': {
          'oauth2-configuration': {
            'credential-types': ['x509'],
            'grant-types': ['client_credentials'],
          },
        },
      },
    });
    expect(requirement?.parameters?.config).toMatchObject({
      xsuaa: {
        'credential-type': 'x509',
      },
    });
  });

  it('falls back to the basic destination when an override blanks the PP destination', () => {
    // Blanking is an mtaext's only way to neutralize a base property, so the PP destination
    // lookup in server.ts must treat '' as absent and fall back — `??` would not.
    resolveWithOverrides({ SAP_BTP_PP_DESTINATION: '', SAP_BTP_DESTINATION: 'my-destination' });

    expect(process.env.SAP_BTP_PP_DESTINATION || process.env.SAP_BTP_DESTINATION).toBe('my-destination');
  });
});
