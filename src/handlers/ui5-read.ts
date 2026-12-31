/** SAPRead format="structured" for deployed UI5 apps: exact file bytes and service state (ADR-0019). */
import { MAX_BSP_FILE_BYTES, readBspExact } from '../adt/bsp-file.js';
import { resolveBspNameAndPath } from '../adt/bsp-path.js';
import type { AdtClient } from '../adt/client.js';
import { AdtResponseLimitError } from '../adt/errors.js';
import { readUi5AppState, Ui5ServiceError } from '../adt/ui5-repository.js';
import { errorResult, type ToolResult, textResult, toolJson } from './shared.js';

const SERVICE_STATE = {
  service_inactive: 'inactive',
  path_closed: 'path_closed',
  not_authorized: 'not_authorized',
  service_unclear: 'unknown',
} as const;

export async function readBspStructured(client: AdtClient, name: string, include?: string): Promise<ToolResult> {
  if (!name) return errorResult('BSP with format="structured" requires name.');
  const { appName, path } = resolveBspNameAndPath(name, include);
  try {
    return textResult(toolJson(await readBspExact(client.http, client.safety, appName, path)));
  } catch (error) {
    if (!(error instanceof AdtResponseLimitError)) throw error;
    return errorResult(`The file is larger than ${MAX_BSP_FILE_BYTES / 1024 / 1024} MiB. Nothing was returned.`);
  }
}

export async function readUi5DeployState(client: AdtClient, name: string): Promise<ToolResult> {
  if (!name) return errorResult('BSP_DEPLOY requires a name parameter (e.g., name="ZAPP_BOOKING").');
  try {
    const state = await readUi5AppState(client.http, client.safety, name.trim().toUpperCase());
    return textResult(toolJson({ service: 'active', ...state }));
  } catch (error) {
    if (!(error instanceof Ui5ServiceError)) throw error;
    return textResult(
      toolJson({
        service: SERVICE_STATE[error.code],
        app: 'unknown',
        code: error.code,
        status: error.status,
        message: error.message,
      }),
    );
  }
}
