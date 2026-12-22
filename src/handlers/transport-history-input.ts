/** Fork inputs of SAPTransport released_list (ADR-0014) and import_status (ADR-0017). Consumed by tools.ts and schemas.ts. */
import { z } from 'zod';

export const historyReadActions = ['released_list', 'import_status'] as const;

/** Lists of request numbers, the release-time window and the source; each is scoped to its action below. */
export const historyFields = {
  ids: z.array(z.string()).optional(),
  excludeIds: z.array(z.string()).optional(),
  releasedFrom: z.string().optional(),
  releasedTo: z.string().optional(),
  source: z.enum(['adt', 'tables']).optional(),
};

export const historyToolFields = {
  ids: { type: 'array', items: { type: 'string' } },
  excludeIds: { type: 'array', items: { type: 'string' } },
  releasedFrom: { type: 'string' },
  releasedTo: { type: 'string' },
  source: {
    type: 'string',
    enum: ['adt', 'tables'],
    description: 'released_list: adt (default) or tables (data scope, opt-in).',
  },
};

export const releasedListGuidance =
  ' released_list: released K/W. Filters: ids, excludeIds, releasedFrom/releasedTo (YYYY-MM-DD[THH:MM:SS], inclusive, SAP time), user, requestType, target; offset/maxResults (≤100). source=tables: +E071K keys.';
export const importStatusGuidance = ' import_status: import evidence of ids on target (TPALOG/TPSTAT).';

const IMPORT_STATUS_REFUSED = [
  'excludeIds',
  'releasedFrom',
  'releasedTo',
  'source',
  'offset',
  'limit',
  'maxResults',
] as const;
const HISTORY_ONLY = ['ids', 'excludeIds', 'releasedFrom', 'releasedTo', 'source'] as const;

type HistoryInput = { action: string } & Partial<Record<(typeof IMPORT_STATUS_REFUSED)[number] | 'ids', unknown>>;

export function validateHistoryFields(input: HistoryInput, ctx: z.RefinementCtx): void {
  const refuse = (key: string, message: string) => ctx.addIssue({ code: 'custom', path: [key], message });
  if (input.action === 'import_status') {
    for (const key of IMPORT_STATUS_REFUSED) {
      if (input[key] !== undefined) refuse(key, `SAPTransport ${key} is not supported for import_status.`);
    }
  } else if (input.action !== 'released_list') {
    for (const key of HISTORY_ONLY) {
      if (input[key] !== undefined) refuse(key, `SAPTransport ${key} is only supported for released_list.`);
    }
  }
  if (input.action === 'released_list' && input.limit !== undefined) {
    refuse('limit', 'SAPTransport released_list pages with offset and maxResults, not limit.');
  }
}
