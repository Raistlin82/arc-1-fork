/**
 * SAPTransport action `released_list` — released K/W requests with release date/time and objects,
 * for Double Maintenance delta reads (only / exclude lists, release-time window, owner, type, target).
 *
 * Read-only on the system it reads. `source="adt"` (default) uses the Transport Organizer resource;
 * `source="tables"` reads E070/E07T/E070C/E071/E071K through the governed TABLE_QUERY path and needs
 * SAP_ALLOW_TRANSPORT_HISTORY_READ (ADR-0014). The data scope for the tables source is enforced by
 * dispatch through the synthesized policy key `SAPTransport.released_list_tables`.
 */

import type { AdtClient } from '../adt/client.js';
import { clampSearchResults } from '../adt/client.js';
import { AdtResponseLimitError } from '../adt/errors.js';
import {
  listReleasedTransportsFromAdt,
  listReleasedTransportsFromTables,
  normalizeRequestIds,
  parseReleaseBoundary,
  RELEASED_LIST_DEFAULT_LIMIT,
  RELEASED_LIST_MAX_EXCLUDE_IDS,
  RELEASED_LIST_MAX_IDS,
  RELEASED_LIST_MAX_LIMIT,
  type ReleasedListFilters,
  ReleasedListTooBroadError,
  type ReleasedRequestType,
} from '../adt/transport-history.js';
import { isActionDenied } from '../server/deny-actions.js';
import type { ServerConfig } from '../server/types.js';
import { errorResult, type ToolResult, textResult, toolJson } from './shared.js';

export const TRANSPORT_HISTORY_SWITCH_MESSAGE =
  'source="tables" reads E070/E07T/E070C/E071/E071K and is disabled on this server. An administrator ' +
  'enables it with SAP_ALLOW_TRANSPORT_HISTORY_READ=true (it also needs SAP_ALLOW_DATA_PREVIEW=true and the data scope). ' +
  'source="adt" works without it but has no Customizing keys (E071K).';

function requestTypes(raw: unknown): ReleasedRequestType[] {
  if (raw === undefined || raw === null || raw === '') return ['K', 'W'];
  const value = String(raw).trim().toUpperCase();
  if (value === 'K' || value === 'W') return [value];
  throw new Error('"requestType" must be K (Workbench) or W (Customizing).');
}

export async function handleReleasedList(
  client: AdtClient,
  args: Record<string, unknown>,
  config: ServerConfig,
): Promise<ToolResult> {
  const source = args.source === undefined || args.source === null || args.source === '' ? 'adt' : String(args.source);
  if (source !== 'adt' && source !== 'tables') return errorResult('"source" must be "adt" or "tables".');

  let filters: ReleasedListFilters;
  try {
    const user = typeof args.user === 'string' ? args.user.trim() : '';
    const target = typeof args.target === 'string' ? args.target.trim() : '';
    filters = {
      ids: normalizeRequestIds(args.ids, 'ids', RELEASED_LIST_MAX_IDS),
      excludeIds: normalizeRequestIds(args.excludeIds, 'excludeIds', RELEASED_LIST_MAX_EXCLUDE_IDS),
      releasedFrom: parseReleaseBoundary(args.releasedFrom, 'from'),
      releasedTo: parseReleaseBoundary(args.releasedTo, 'to'),
      ...(user && user !== '*' ? { owner: user } : {}),
      requestTypes: requestTypes(args.requestType),
      ...(target ? { target } : {}),
    };
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err));
  }
  if (filters.ids && filters.ids.length === 0) return errorResult('"ids" is empty; omit it to read every match.');
  if (
    filters.releasedFrom &&
    filters.releasedTo &&
    `${filters.releasedFrom.date}${filters.releasedFrom.time}` > `${filters.releasedTo.date}${filters.releasedTo.time}`
  ) {
    return errorResult('"releasedFrom" is after "releasedTo".');
  }

  const offsetRaw = Number(args.offset ?? 0);
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
  const limit = Math.min(
    clampSearchResults(args.maxResults as number | undefined, RELEASED_LIST_DEFAULT_LIMIT),
    RELEASED_LIST_MAX_LIMIT,
  );

  if (source === 'tables') {
    if (!config.allowTransportHistoryRead) return errorResult(TRANSPORT_HISTORY_SWITCH_MESSAGE);
    // Respect the data route chosen by the administrators: this action reads through TABLE_QUERY.
    const denies = [...(config.denyActions ?? []), ...(client.safety.denyActions ?? [])];
    if (isActionDenied('SAPRead', 'TABLE_QUERY', denies)) {
      return errorResult(
        'source="tables" reads through the TABLE_QUERY data route, which SAP_DENY_ACTIONS denies on this server. ' +
          'Use source="adt", or ask the administrator.',
      );
    }
    try {
      const result = await listReleasedTransportsFromTables(client, filters, { offset, limit });
      return textResult(toolJson(result));
    } catch (err) {
      if (err instanceof ReleasedListTooBroadError) return errorResult(err.message);
      if (err instanceof AdtResponseLimitError) {
        return errorResult(
          'The E070/E071/E071K rows for this call exceed the server data-response budget. Lower maxResults, ' +
            'narrow releasedFrom/releasedTo, or read fewer ids per call.',
        );
      }
      throw err;
    }
  }

  try {
    const result = await listReleasedTransportsFromAdt(client.http, client.safety, filters, { offset, limit });
    return textResult(toolJson(result));
  } catch (err) {
    if (err instanceof Error && /accepts at most/.test(err.message)) return errorResult(err.message);
    throw err;
  }
}
