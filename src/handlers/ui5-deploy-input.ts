/** SAPManage inputs of UI5 app deployment (ADR-0019). Advertised only with SAP_ALLOW_UI5_DEPLOY and writes. */
import { z } from 'zod';
import type { ServerConfig } from '../server/types.js';

export const UI5_DEPLOY_ACTIONS = ['upload_ui5', 'check_ui5', 'deploy_ui5', 'undeploy_ui5'] as const;
export type Ui5DeployAction = (typeof UI5_DEPLOY_ACTIONS)[number];

export function isUi5DeployAction(action: string): action is Ui5DeployAction {
  return (UI5_DEPLOY_ACTIONS as readonly string[]).includes(action);
}

export const ui5DeployFields = {
  mode: z.enum(['create', 'update']).optional(),
  package: z.string().optional(),
  archive: z.string().optional(),
  archiveSha256: z.string().optional(),
  archiveSize: z.coerce.number().int().positive().optional(),
  uploadId: z.string().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  chunk: z.string().optional(),
  chunkSha256: z.string().optional(),
};

/** SAPRead of a file over 16 MiB, part by part. Accepted without the switch: it is a read. */
export const bspPartFields = {
  downloadId: z.string().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  length: z.coerce.number().int().positive().optional(),
};

export function validateBspParts(
  input: Record<string, unknown>,
  ctx: { addIssue: (issue: { code: 'custom'; path: string[]; message: string }) => void },
): void {
  const key = Object.keys(bspPartFields).find((name) => input[name] !== undefined);
  if (!key || (input.type === 'BSP' && input.format === 'structured' && input.downloadId)) return;
  ctx.addIssue({
    code: 'custom',
    path: [key],
    message: `${key} requires type=BSP, format=structured and a downloadId.`,
  });
}

const UI5_DEPLOY_DESC =
  '\n- "check_ui5" (SAP test run, saves nothing) / "deploy_ui5" / "undeploy_ui5": UI5 app. name, package (its current one if it exists), ' +
  'transport unless $ package; uploads: mode, archiveSha256, archive or uploadId; description on create. ' +
  '"upload_ui5": ZIP over 11 MiB in parts, offset=received. changed="unknown": read the app back, never repeat.';

const UI5_DEPLOY_PROPERTIES = {
  mode: { type: 'string', enum: ['create', 'update'] },
  package: { type: 'string' },
  archive: { type: 'string', description: 'UI5 app ZIP, base64, manifest.json at root, max 11 MiB.' },
  archiveSha256: { type: 'string' },
  archiveSize: { type: 'number' },
  uploadId: { type: 'string' },
  offset: { type: 'number' },
  chunk: { type: 'string', description: 'base64, max 8 MiB' },
  chunkSha256: { type: 'string' },
};

const BSP_PART_PROPERTIES = {
  downloadId: { type: 'string', description: 'BSP structured: next part of a large file.' },
  offset: { type: 'number' },
  length: { type: 'number' },
};

/** What the switch adds to the SAPManage definition; empty while deployment is not possible. */
export function ui5DeploySurface(config: ServerConfig) {
  const on = config.allowUi5Deploy && config.allowWrites && config.allowTransportWrites;
  return on
    ? {
        actions: [...UI5_DEPLOY_ACTIONS],
        description: UI5_DEPLOY_DESC,
        properties: UI5_DEPLOY_PROPERTIES,
        readProperties: BSP_PART_PROPERTIES,
      }
    : { actions: [], description: '', properties: {}, readProperties: {} };
}
