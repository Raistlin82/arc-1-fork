/**
 * SAPTransport action `import_status` — whether and when released requests were imported into a
 * given system (ECC QAS/PRD for Nova's carry-over rule P16), from TPALOG/TPALOGHDR/TPSTAT read
 * through the governed TABLE_QUERY path (ADR-0017). Read-only; same switch, scope and deny rules as
 * `released_list source=tables` (ADR-0014): SAP_ALLOW_TRANSPORT_HISTORY_READ, data scope through
 * ACTION_POLICY `SAPTransport.import_status`, SAP_ALLOW_DATA_PREVIEW, data-source blocklist, data
 * budget, refused when SAPRead.TABLE_QUERY is denied; not admitted on multi-target routes.
 */

import type { AdtClient } from '../adt/client.js';
import { AdtResponseLimitError } from '../adt/errors.js';
import { normalizeRequestIds } from '../adt/transport-history.js';
import {
  IMPORT_STATUS_MAX_IDS,
  ImportStatusUnavailableError,
  type ImportTarget,
  parseImportTarget,
  readImportStatus,
} from '../adt/transport-imports.js';
import { isActionDenied } from '../server/deny-actions.js';
import type { ServerConfig } from '../server/types.js';
import { errorResult, type ToolResult, textResult, toolJson } from './shared.js';

export const IMPORT_STATUS_SWITCH_MESSAGE =
  'import_status reads TPALOG/TPALOGHDR/TPSTAT and is disabled on this server. An administrator enables it with ' +
  'SAP_ALLOW_TRANSPORT_HISTORY_READ=true (it also needs SAP_ALLOW_DATA_PREVIEW=true and the data scope).';

export async function handleImportStatus(
  client: AdtClient,
  args: Record<string, unknown>,
  config: ServerConfig,
): Promise<ToolResult> {
  let ids: string[] | undefined;
  let target: ImportTarget;
  try {
    ids = normalizeRequestIds(args.ids, 'ids', IMPORT_STATUS_MAX_IDS);
    target = parseImportTarget(args.target);
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err));
  }
  if (!ids || ids.length === 0) return errorResult('"ids" is required for import_status: 1 to 100 request numbers.');

  if (!config.allowTransportHistoryRead) return errorResult(IMPORT_STATUS_SWITCH_MESSAGE);
  const denies = [...(config.denyActions ?? []), ...(client.safety.denyActions ?? [])];
  if (isActionDenied('SAPRead', 'TABLE_QUERY', denies)) {
    return errorResult(
      'import_status reads through the TABLE_QUERY data route, which SAP_DENY_ACTIONS denies on this server. Ask the administrator.',
    );
  }
  try {
    const result = await readImportStatus(client, ids, target, config.ideSystemId ?? '');
    return textResult(toolJson(result));
  } catch (err) {
    if (err instanceof ImportStatusUnavailableError) return errorResult(err.message);
    if (err instanceof AdtResponseLimitError) {
      return errorResult(
        'The TPALOG/TPSTAT rows for this call exceed the server data-response budget. Read fewer ids per call.',
      );
    }
    throw err;
  }
}
