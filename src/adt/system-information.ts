import { DataResponseBudget } from './data-result-context.js';
import type { AdtHttpClient } from './http.js';
import { throwIfRequestCancelled } from './http-deadline.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import type { SessionSystem } from './session-system.js';

/** Read what SAP says of the current ADT session. Older backends may lack this resource: then undefined. */
async function readSystemInformation(
  http: AdtHttpClient,
  safety: SafetyConfig,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
  checkOperation(safety, OperationType.Read, 'GetSystemInformation');
  let info: unknown;
  try {
    const response = await http.get(
      '/sap/bc/adt/core/http/systeminformation',
      { Accept: 'application/vnd.sap.adt.core.http.systeminformation.v1+json' },
      {
        signal,
        auditPath: 'system-information',
        responseBudget: new DataResponseBudget(16 * 1024, 'system-information', true),
        suppressNotFoundLog: true,
      },
    );
    info = JSON.parse(response.body);
  } catch {
    // Let callers use their existing fallback when the read is unavailable or unparseable.
  }
  throwIfRequestCancelled({ signal });
  return info !== null && typeof info === 'object' ? (info as Record<string, unknown>) : undefined;
}

/** The ABAP user of the current ADT session. */
export async function getSystemInformationUser(
  http: AdtHttpClient,
  safety: SafetyConfig,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const user = (await readSystemInformation(http, safety, signal))?.userName;
  return typeof user === 'string' ? user.trim() || undefined : undefined;
}

/**
 * SID and client of the reached system. The name of the session cookie costs no request; without exactly one such
 * cookie SAP is asked. Undefined unless SAP says both, well formed: never a guess, and never the configured client.
 */
export async function getReachedSystem(http: AdtHttpClient, safety: SafetyConfig): Promise<SessionSystem | undefined> {
  const session = http.sessionSystem();
  if (session) return session;
  const info = await readSystemInformation(http, safety);
  const sid = typeof info?.systemID === 'string' ? info.systemID.trim() : '';
  const client = typeof info?.client === 'string' ? info.client.trim() : '';
  return /^[A-Z][A-Z0-9]{2}$/.test(sid) && /^\d{3}$/.test(client) ? { sid, client } : undefined;
}
