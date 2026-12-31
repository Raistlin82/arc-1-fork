import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertExpectedSpace } from '../../../src/server/space-guard.js';

const HERE = '11111111-2222-4333-8444-555555555555';
const THERE = '99999999-2222-4333-8444-555555555555';
const at = (space_id: string) => JSON.stringify({ space_id, space_name: 'arc1-dev' });

describe('the space a configuration was written for', () => {
  it('starts without the property, and in that space', () => {
    expect(() => assertExpectedSpace({ VCAP_APPLICATION: at(THERE) })).not.toThrow();
    expect(() => assertExpectedSpace({ ARC1_EXPECTED_SPACE_ID: '' })).not.toThrow();
    expect(() =>
      assertExpectedSpace({ ARC1_EXPECTED_SPACE_ID: HERE.toUpperCase(), VCAP_APPLICATION: at(HERE) }),
    ).not.toThrow();
  });

  it('refuses another space, and one it cannot read', () => {
    expect(() => assertExpectedSpace({ ARC1_EXPECTED_SPACE_ID: HERE, VCAP_APPLICATION: at(THERE) })).toThrow(
      /written for another Cloud Foundry space.*99999999.*arc1-dev.*extension descriptor/s,
    );
    for (const VCAP_APPLICATION of [undefined, 'x', 'null', '{}']) {
      expect(() => assertExpectedSpace({ ARC1_EXPECTED_SPACE_ID: HERE, VCAP_APPLICATION })).toThrow(/unknown space/);
    }
  });

  it('stops the server before anything is served', () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: join(import.meta.dirname, '../../..'),
      encoding: 'utf8',
      timeout: 30_000,
      env: { PATH: process.env.PATH, ARC1_EXPECTED_SPACE_ID: HERE, VCAP_APPLICATION: at(THERE) },
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('written for another Cloud Foundry space');
  }, 40_000);
});
