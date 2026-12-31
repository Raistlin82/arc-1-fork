/**
 * The template of the Nova ARC-1 of the team (mta-nova.mtaext.example): WOLF never releases a change request (decision of
 * the Nova product owner of 6/12/2026), so the template denies the two release actions of SAPTransport, and both are
 * actions the policy knows (a misspelled deny would deny nothing). Nor a request to an OData service (odata_perf): it runs
 * code of the customer, which may save data.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACTION_POLICY } from '../../../src/authz/policy.js';

describe('mta-nova.mtaext.example', () => {
  const template = readFileSync(new URL('../../../mta-nova.mtaext.example', import.meta.url), 'utf8');

  it('denies the release of a change request and the requests to OData services, with actions the policy knows', () => {
    const line = template.split('\n').find((l) => /^\s*SAP_DENY_ACTIONS:/.test(l));
    expect(line).toBeDefined();
    const denied = (line ?? '')
      .replace(/^\s*SAP_DENY_ACTIONS:\s*"?|"?\s*$/g, '')
      .split(',')
      .map((a) => a.trim());
    expect(denied).toEqual(
      expect.arrayContaining(['SAPTransport.release', 'SAPTransport.release_recursive', 'SAPDiagnose.odata_perf']),
    );
    for (const action of denied) expect(ACTION_POLICY[action], action).toBeDefined();
  });
});
