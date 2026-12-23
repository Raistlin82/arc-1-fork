import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { TOKEN_VARIABLE } from '../../../scripts/ci/nova-draft-release.mjs';

const ROOT = join(import.meta.dirname, '../../..');
const TEXT = readFileSync(join(ROOT, '.sap_cid/config.yaml'), 'utf8');
const PACKAGE = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  engines: { node: string };
  scripts: Record<string, string>;
};

/** Every key the job may have. Deployment, transport and any other credential key are absent, so they are refused. */
const ALLOWED_KEYS = new Set([
  'stages',
  'stages.build',
  'stages.build.buildTool',
  'stages.build.buildToolVersion',
  'stages.build.buildDescriptor',
  'stages.build.runFirst',
  'stages.build.runFirst.command',
  'stages.build.runLast',
  'stages.build.runLast.command',
  'stages.release',
  'stages.release._additional',
  'stages.release._additional.credentialVariables',
  'stages.release._additional.credentialVariables.0',
  'stages.release._additional.credentialVariables.0.name',
  'stages.release._additional.credentialVariables.0.valueSource',
  'stages.release.runFirst',
  'stages.release.runFirst.command',
  'stages.malwareScan',
  'stages.malwareScan.scan',
]);
const FORBIDDEN_VALUE = /\bcf\s|\bdeploy|btp:|transport|\btms\b|\bnode(?:Name|Operation)\b|\b(?:curl|wget|publish)\b/i;
/** Shapes of secret values, looked for in the whole text, comments included. */
const SECRET =
  /-----BEGIN|\bgh[pousr]_\w{8,}|\bgithub_pat_\w+|\beyJ[\w-]{8,}|\b(?:password|passwd|secret|token|api[_-]?key|client_?secret)["']?\s*[:=]\s*\S|:\/\/[^\s/@]+:[^\s/@]+@|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;

function problems(text: string): string[] {
  const found: string[] = [];
  const visit = (value: unknown, path: string): void => {
    if (path && !ALLOWED_KEYS.has(path)) found.push(`key ${path}`);
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) visit(child, path ? `${path}.${key}` : key);
    } else if (FORBIDDEN_VALUE.test(String(value))) found.push(`value of ${path}`);
  };
  visit(parse(text), '');
  if (SECRET.test(text)) found.push('secret');
  return found;
}

describe('SAP Continuous Integration and Delivery job', () => {
  it('names no transport node, deployment or secret value', () => {
    expect(problems(TEXT)).toEqual([]);
  });

  it.each([
    [
      'a transport node',
      '    cloudTransportManagement:\n      nodeName: "X"\n',
      'key stages.release.cloudTransportManagement',
    ],
    ['a deployment', '  acceptance:\n    cfDeploy:\n      space: "dev"\n', 'key stages.acceptance'],
    ['a secret in a comment', '# password: hunter2\n', 'secret'],
    ['a GitHub token', `# ${['ghp', 'abcdefghijkl'].join('_')}\n`, 'secret'],
  ])('refuses %s', (_name, addition, problem) => {
    expect(problems(TEXT + addition)).toContain(problem);
  });

  it('refuses a credential variable and a deployment inside the command', () => {
    const variable = TEXT.replace(
      '    runFirst:\n',
      '    _additional:\n      credentialVariables: []\n    runFirst:\n',
    );
    expect(problems(variable)).toContain('key stages.build._additional');
    const deploy = TEXT.replace('npm run check:sizes"', 'npm run check:sizes && npm run btp:deploy"');
    expect(problems(deploy)).toContain('value of stages.build.runFirst.command');
  });

  it('builds the root descriptor on the Node version of the project', () => {
    const { build, malwareScan } = parse(TEXT).stages;
    expect(build).toMatchObject({ buildTool: 'mta', buildDescriptor: 'mta.yaml' });
    const major = /^>=(\d+)\./.exec(PACKAGE.engines.node)?.[1];
    expect(build.buildToolVersion).toMatch(new RegExp(`^MBTJ\\d+N${major}$`));
    expect(malwareScan).toEqual({ scan: false });
  });

  it('runs only the short checks, each a script that exists', () => {
    const steps = (parse(TEXT).stages.build.runFirst.command as string).split(' && ');
    expect(steps).toEqual([
      'npm ci --ignore-scripts --no-audit --no-fund',
      'npm run typecheck',
      'npm run lint -- --vcs-enabled=false',
      'npm run validate:policy',
      'npm run check:sizes',
    ]);
    for (const step of steps.slice(1)) expect(PACKAGE.scripts).toHaveProperty([step.split(' ')[2]]);
  });

  it('gives the token to the Release stage only, by the name of the credential, and only to the script of the commit', () => {
    // after a change of the script: sha256sum scripts/ci/nova-draft-release.mjs, and the new value in config.yaml
    const script = 'scripts/ci/nova-draft-release.mjs';
    const sha256 = createHash('sha256')
      .update(readFileSync(join(ROOT, script)))
      .digest('hex');
    const { build, release } = parse(TEXT).stages;
    expect(build).not.toHaveProperty('_additional');
    expect(build.runLast.command).toBe('node scripts/ci/nova-draft-release.mjs prepare');
    expect(release).toEqual({
      _additional: { credentialVariables: [{ name: TOKEN_VARIABLE, valueSource: 'novaarc1release' }] },
      runFirst: {
        command: `echo '${sha256}  ${script}' | sha256sum -c - && node ${script} upload`,
      },
    });
  });

  describe('in the copy SAP hands to the job, without .git and .gitignore', () => {
    let copy: string;
    const run = (command: string, args: string[]) =>
      spawnSync(process.execPath, [join(ROOT, command), ...args], { cwd: copy, encoding: 'utf8' });

    beforeEach(() => {
      copy = mkdtempSync(join(tmpdir(), 'arc1-sap-cid-'));
      for (const path of ['src', 'tests', 'bin', 'scripts', 'biome.json', 'AGENTS.md']) {
        cpSync(join(ROOT, path), join(copy, path), { recursive: true });
      }
    });
    afterEach(() => rmSync(copy, { recursive: true, force: true }));

    it('checks the file sizes, and still refuses a file over its budget', () => {
      const check = 'scripts/ci/check-file-sizes.mjs';
      expect(run(check, [])).toMatchObject({ status: 0 });
      writeFileSync(join(copy, 'src/too-long.ts'), 'export {};\n'.repeat(1501));
      const refused = run(check, []);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('src/too-long.ts');
    });

    it('lints, and still refuses a finding', () => {
      const lint = (...extra: string[]) =>
        run('node_modules/@biomejs/biome/bin/biome', ['check', 'src/version.ts', ...extra]);
      expect(lint('--vcs-enabled=false')).toMatchObject({ status: 0 });
      expect(lint().status).not.toBe(0);
      writeFileSync(join(copy, 'src/version.ts'), 'debugger;\n');
      expect(lint('--vcs-enabled=false').status).not.toBe(0);
    });
  });
});
