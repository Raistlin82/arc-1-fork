/** SAPManage inputs of UI5 app deployment (ADR-0019). Advertised only with SAP_ALLOW_UI5_DEPLOY and writes. */
import { z } from 'zod';
import type { ServerConfig } from '../server/types.js';

export const UI5_DEPLOY_ACTIONS = ['check_ui5', 'deploy_ui5', 'undeploy_ui5'] as const;
export type Ui5DeployAction = (typeof UI5_DEPLOY_ACTIONS)[number];

export function isUi5DeployAction(action: string): action is Ui5DeployAction {
  return (UI5_DEPLOY_ACTIONS as readonly string[]).includes(action);
}

export const ui5DeployFields = {
  mode: z.enum(['create', 'update']).optional(),
  package: z.string().optional(),
  archive: z.string().optional(),
  archiveSha256: z.string().optional(),
};

const UI5_DEPLOY_DESC =
  '\n- "check_ui5" (SAP test run, saves nothing) / "deploy_ui5" / "undeploy_ui5": UI5 app. name, package (its current one if it exists), ' +
  'transport unless $ package; uploads: mode, archiveSha256, archive; description on create. changed="unknown": read the app back, never repeat.';

const UI5_DEPLOY_PROPERTIES = {
  mode: { type: 'string', enum: ['create', 'update'] },
  package: { type: 'string' },
  archive: { type: 'string', description: 'UI5 app ZIP, base64, manifest.json at root, max 11 MiB.' },
  archiveSha256: { type: 'string' },
};

/** What the switch adds to the SAPManage definition; empty while deployment is not possible. */
export function ui5DeploySurface(config: ServerConfig) {
  const on = config.allowUi5Deploy && config.allowWrites && config.allowTransportWrites;
  return on
    ? { actions: [...UI5_DEPLOY_ACTIONS], description: UI5_DEPLOY_DESC, properties: UI5_DEPLOY_PROPERTIES }
    : { actions: [], description: '', properties: {} };
}
