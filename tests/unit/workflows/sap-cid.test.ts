import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = join(import.meta.dirname, '../../..');
const TEXT = readFileSync(join(ROOT, '.sap_cid/config.yaml'), 'utf8');
const PACKAGE = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  engines: { node: string };
  scripts: Record<string, string>;
};

/** Every key the job may have. Deployment, transport, credential and variable keys are absent, so they are refused. */
const ALLOWED_KEYS = new Set([
  'stages',
  'stages.build',
  'stages.build.buildTool',
  'stages.build.buildToolVersion',
  'stages.build.buildDescriptor',
  'stages.build.runFirst',
  'stages.build.runFirst.command',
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
  it('names no transport node, deployment, credential or secret value', () => {
    expect(problems(TEXT)).toEqual([]);
  });

  it.each([
    ['a transport node', '  release:\n    cloudTransportManagement:\n      nodeName: "X"\n', 'key stages.release'],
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
    expect(steps[1]).toBe('npm ci --ignore-scripts --no-audit --no-fund');
    const scripts = steps.slice(2).map((step) => step.replace(/^npm run /, ''));
    expect(scripts).toEqual(['typecheck', 'lint', 'validate:policy', 'check:sizes']);
    for (const script of scripts) expect(PACKAGE.scripts).toHaveProperty([script]);
  });
});
