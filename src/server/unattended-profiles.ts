import type { SafetyConfig } from '../adt/safety.js';

export interface ApiKeyProfile {
  scopes: string[];
  /** Partial SafetyConfig — intersected with the server ceiling at request time. */
  safety: Partial<SafetyConfig>;
}

/**
 * The two keys of an unattended product that shares the instance with people (docs/adr/0018). A key is limited by its own
 * profile, so what it must never do is denied here and not with SAP_DENY_ACTIONS, which would deny it to everybody.
 * The reader: batch reads, ATC and the tables it names. The writer: writes, activates, creates and cleans change
 * requests in the packages the server allows; a person releases, and it never gives a request to another user,
 * deletes a package, or changes the settings and traces of the whole system.
 */
export const UNATTENDED_PROFILES: Record<string, ApiKeyProfile> = {
  'unattended-reader': {
    scopes: ['read', 'data'],
    safety: {
      allowWrites: false,
      allowDataPreview: true,
      allowFreeSQL: false,
      allowTransportWrites: false,
      allowGitWrites: false,
      denyActions: ['SAPQuery', 'SAPDiagnose.odata_perf', 'SAPDiagnose.authorization_trace'],
    },
  },
  'unattended-writer': {
    scopes: ['read', 'write', 'transports'],
    safety: {
      allowWrites: true,
      allowDataPreview: false,
      allowFreeSQL: false,
      allowTransportWrites: true,
      allowGitWrites: false,
      allowedPackages: [],
      denyActions: [
        'SAPTransport.release',
        'SAPTransport.release_recursive',
        'SAPTransport.reassign',
        'SAPManage.flp_create_*',
        'SAPManage.flp_add_*',
        'SAPManage.flp_delete_*',
        'SAPManage.delete_package',
        'SAPLint.set_formatter_settings',
        'SAPDiagnose.trace_start',
        'SAPDiagnose.trace_cancel',
        'SAPDiagnose.set_sql_trace_state',
      ],
    },
  },
};
