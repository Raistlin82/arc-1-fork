import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = { uses?: string; if?: string; run?: string; with?: Record<string, unknown> };
type Workflow = {
  name: string;
  on: { push?: { branches?: string[]; tags?: string[] }; workflow_dispatch?: unknown; delete?: unknown };
  permissions?: unknown;
  concurrency?: unknown;
  jobs: { mirror: { if?: string; 'timeout-minutes'?: number; steps: Step[] } };
};

const TEXT = readFileSync(join(import.meta.dirname, '../../../.github/workflows/main.yml'), 'utf8');
const WORKFLOW = parse(TEXT) as Workflow;
const STEPS = WORKFLOW.jobs.mirror.steps;
const PUSH_SCRIPT = STEPS.find((step) => /\bpush\b/.test(step.run ?? ''))?.run ?? '';
// taken from the step, so that this file names the copy only once (fork-pin-spec.mjs)
const COPY_SSH = /^\s*copy=(\S+)$/m.exec(PUSH_SCRIPT)?.[1] ?? '';

describe('mirror workflow', () => {
  it('keeps the path and name under which GitHub has it disabled', () => {
    expect(WORKFLOW.name).toBe('Mirror verso Account Aziendale');
  });

  it('runs only in this repository, on main, tags and by hand, never on a delete', () => {
    expect(WORKFLOW.on.push?.branches).toEqual(['main']);
    expect(WORKFLOW.on.push?.tags).toEqual(['**']);
    expect(WORKFLOW.on).toHaveProperty('workflow_dispatch');
    expect(WORKFLOW.on).not.toHaveProperty('delete');
    expect(WORKFLOW.jobs.mirror.if).toBe("github.repository == 'Raistlin82/arc-1-fork'");
    expect(WORKFLOW.permissions).toEqual({ contents: 'read' });
    expect(WORKFLOW.concurrency).toEqual({ group: 'mirror', 'cancel-in-progress': false });
    expect(WORKFLOW.jobs.mirror['timeout-minutes']).toBe(15);
  });

  it('checks out the whole history of main with a pinned action and no stored credential', () => {
    expect(TEXT).toContain('uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n');
    const checkout = STEPS.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toEqual({ ref: 'main', 'fetch-depth': 0, 'persist-credentials': false });
  });

  it('pushes without mirror, force, delete or every tag', () => {
    const pushes = PUSH_SCRIPT.split('\n').filter((line) => /git\b.*\bpush\b|^\s*push\b/.test(line));
    expect(pushes).toHaveLength(2);
    for (const line of pushes) {
      expect(line).not.toMatch(/--mirror|--force|--delete|--prune|--all|--tags|--follow-tags|\s-f\s|\s:refs|\+refs/);
    }
    expect(PUSH_SCRIPT).not.toContain('${{');
  });

  it('uses a deploy key of the copy, checks the host key and removes the key even after a failure', () => {
    expect(TEXT).toContain('secrets.MIRROR_DEPLOY_KEY');
    expect(TEXT).not.toMatch(/secrets\.MIRROR_TOKEN|extraheader/);
    expect(PUSH_SCRIPT).toContain('copy=git@github.com:grendina-key2/nova-arc-1.git');
    expect(PUSH_SCRIPT).toContain('StrictHostKeyChecking=yes');
    const cleanup = STEPS.find((step) => step.if === 'always()');
    expect(cleanup?.run).toContain('rm -f "$RUNNER_TEMP/mirror_key" "$RUNNER_TEMP/known_hosts"');
  });
});

// The push step run as it is, against local repositories: git rewrites the address of the copy (url.<base>.insteadOf
// from the environment) and only the file protocol is allowed, so nothing reaches the network.
describe('mirror push step', () => {
  let dir: string;
  let source: string;
  let copy: string;
  let env: Record<string, string>;

  function git(cwd: string, ...args: string[]): string {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    expect(result.status, `git ${args.join(' ')}: ${result.stderr}`).toBe(0);
    return result.stdout.trim();
  }

  function commit(message: string): string {
    git(source, 'commit', '-q', '--allow-empty', '-m', message);
    return git(source, 'rev-parse', 'HEAD');
  }

  function refs(): Record<string, string> {
    const lines = git(copy, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter(Boolean);
    return Object.fromEntries(lines.map((line) => line.split(' ')));
  }

  function run(key = 'fake key, never used') {
    const result = spawnSync('bash', [join(dir, 'step.sh')], {
      cwd: source,
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...env,
        RUNNER_TEMP: dir,
        GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
        MIRROR_DEPLOY_KEY: key,
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: `url.${copy}.insteadOf`,
        GIT_CONFIG_VALUE_0: COPY_SSH,
        GIT_CONFIG_KEY_1: `url.${copy}.insteadOf`,
        GIT_CONFIG_VALUE_1: COPY_SSH.replace('git@github.com:', 'https://github.com/'),
      },
    });
    return {
      status: result.status,
      output: result.stdout + result.stderr,
      summary: readFileSync(join(dir, 'summary.md'), 'utf8'),
    };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mirror-'));
    source = join(dir, 'source');
    copy = join(dir, 'copy.git');
    env = {
      PATH: process.env.PATH ?? '',
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@invalid',
    };
    git(dir, 'init', '-q', '-b', 'main', source);
    git(dir, 'init', '-q', '--bare', '-b', 'main', copy);
    writeFileSync(join(dir, 'step.sh'), PUSH_SCRIPT);
    writeFileSync(join(dir, 'summary.md'), '');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('with no tags leaves main of the copy equal to main and writes the summary', () => {
    const sha = commit('one');
    const result = run();

    expect(result.status, result.output).toBe(0);
    expect(refs()).toEqual({ 'refs/heads/main': sha });
    expect(result.summary).toContain(sha);
    expect(result.summary).toContain('tags contained in main, present in the copy: 0');
  });

  it('sends the tags contained in main, whatever their name, and nothing of another branch', () => {
    commit('one');
    const names = ['light', 'a;b', 'v$(id)', "it's", '+plus', '-x/y'];
    for (const name of names) git(source, 'update-ref', `refs/tags/${name}`, 'HEAD');
    git(source, 'tag', '-a', '-m', 'annotated', 'annotated');
    git(source, 'switch', '-q', '-c', 'other');
    commit('outside main');
    git(source, 'tag', 'outside');
    git(source, 'switch', '-q', 'main');
    const result = run();

    expect(result.status, result.output).toBe(0);
    const tags = [...names, 'annotated'].map((name) => `refs/tags/${name}`);
    expect(Object.keys(refs()).sort()).toEqual(['refs/heads/main', ...tags].sort());
    expect(result.summary).toContain(`present in the copy: ${tags.length}`);
  });

  it('never overwrites a moved tag: main and the new tags arrive, the job fails and says so', () => {
    const first = commit('one');
    git(source, 'tag', 'v1');
    expect(run().status).toBe(0);
    const second = commit('two');
    git(source, 'tag', '-f', 'v1');
    git(source, 'tag', 'v2');
    const result = run();

    expect(result.status, result.output).not.toBe(0);
    expect(refs()).toEqual({ 'refs/heads/main': second, 'refs/tags/v1': first, 'refs/tags/v2': second });
    expect(result.output).toContain(`::error::main reached the copy (${second}), but at least one tag did not`);
    expect(result.summary).toContain('at least one did not arrive');
  });

  it('leaves a copy with its own commit untouched and fails', () => {
    commit('one');
    expect(run().status).toBe(0);
    const theirs = join(dir, 'theirs');
    git(dir, 'clone', '-q', copy, theirs);
    git(theirs, 'commit', '-q', '--allow-empty', '-m', 'their own');
    git(theirs, 'push', '-q', 'origin', 'main');
    commit('two');
    git(source, 'tag', 'v1');
    const before = refs();
    const result = run();

    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toContain('rejected');
    expect(refs()).toEqual(before);
  });

  it('fails when main of the copy is not the one just pushed', () => {
    commit('one');
    commit('two');
    // the copy moves its own main right after receiving the push
    writeFileSync(
      join(copy, 'hooks', 'post-receive'),
      '#!/bin/sh\ngit update-ref refs/heads/main refs/heads/main~1\n',
      {
        mode: 0o755,
      },
    );
    const result = run();

    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toMatch(/::error::main of the copy is '[0-9a-f]{40}', here it is '[0-9a-f]{40}'/);
  });

  it('stops before anything when the deploy key is empty', () => {
    commit('one');
    const result = run('');

    expect(result.status, result.output).not.toBe(0);
    expect(result.output).toContain('::error::The secret MIRROR_DEPLOY_KEY is missing');
    expect(refs()).toEqual({});
  });
});
