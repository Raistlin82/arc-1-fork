/** What the UI5 deployment actions share: refusals before the write, and the checks every one of them starts with. */
import type { AdtClient } from '../adt/client.js';
import { AdtApiError, AdtNetworkError, AdtSafetyError } from '../adt/errors.js';
import { checkOperation, checkPackage, checkUi5Deploy, OperationType } from '../adt/safety.js';
import { Ui5ServiceError } from '../adt/ui5-repository.js';
import type { ServerConfig } from '../server/types.js';
import type { Ui5DeployAction } from './ui5-deploy-input.js';

export type Fields = Record<string, unknown>;

/** A decision taken before the write request: nothing was sent. */
export class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly fields: Fields = {},
  ) {
    super(message);
  }
}

export function invalid(message: string): never {
  throw new Refusal('invalid_request', message);
}

/** Short reason of a failure: safe to return and to log, unlike the text of SAP or of the network stack. */
export function causeOf(error: unknown): string {
  if (error instanceof AdtApiError) return error.logonPage ? 'logon page' : `HTTP ${error.statusCode}`;
  if (error instanceof Ui5ServiceError) return error.code;
  if (error instanceof AdtNetworkError) {
    if (error.isTimeout) return 'timeout';
    return error.isCancelled ? 'cancelled' : (error.lowLevelCause?.code ?? 'connection');
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown';
}

const APP_NAME = /^(?=.{1,30}$)(?:\/[A-Z0-9_]{1,8}\/)?[A-Z][A-Z0-9_]*$/;
const PACKAGE_NAME = /^(?=.{1,30}$)(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/;

export function textArg(args: Fields, key: string): string {
  return typeof args[key] === 'string' ? (args[key] as string).trim() : '';
}

export function appAndPackage(args: Fields): { app: string; package: string } {
  const app = textArg(args, 'name').toUpperCase();
  if (!APP_NAME.test(app)) invalid('"name" must be the app (BSP application) name, with its namespace if it has one.');
  const pkg = textArg(args, 'package').toUpperCase();
  if (!PACKAGE_NAME.test(pkg)) invalid('"package" is required and must be a package name.');
  return { app, package: pkg };
}

export function sha256Arg(args: Fields, key: string, what: string): string {
  const hash = textArg(args, key).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) invalid(`"${key}" must be the SHA-256 of ${what} in hex.`);
  return hash;
}

export function onlyArgs(action: string, args: Fields, allowed: string[]): void {
  const extra = Object.keys(args).filter(
    (key) => args[key] !== undefined && key !== 'action' && !allowed.includes(key),
  );
  if (extra.length > 0) invalid(`${action} does not accept here: ${extra.join(', ')}.`);
}

export function checkSwitches(client: AdtClient, config: ServerConfig, action: Ui5DeployAction): void {
  const { safety } = client;
  if (!config.allowUi5Deploy || safety.allowUi5Deploy !== true || safety.multiTargetWrite) {
    throw new Refusal(
      'ui5_deploy_disabled',
      'UI5 app deployment is off on this server. An administrator enables it with SAP_ALLOW_UI5_DEPLOY=true.',
    );
  }
  try {
    checkOperation(safety, action === 'undeploy_ui5' ? OperationType.Delete : OperationType.Update, action);
    checkUi5Deploy(safety, action);
  } catch (error) {
    if (error instanceof AdtSafetyError) throw new Refusal('writes_disabled', error.message);
    throw error;
  }
}

export async function checkAllowedPackage(client: AdtClient, pkg: string): Promise<void> {
  try {
    await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());
  } catch (error) {
    if (error instanceof AdtSafetyError) throw new Refusal('package_not_allowed', error.message);
    throw error;
  }
}

/** Bytes of a base64 argument; `undefined` for anything that is not canonical base64. */
export function decodeBase64(text: string): Buffer | undefined {
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : undefined;
}
