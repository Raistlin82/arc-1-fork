// nova-sap-notes — ARC-1 extension (FEAT-61 plugin) for the Nova SAP-note download service (ADR-0012).
//
// Inert unless an operator lists the BUILT module in ARC1_PLUGINS, e.g.
//   ARC1_PLUGINS=/home/vcap/app/dist/extensions/nova-sap-notes/index.js
// Core ARC-1 never imports this directory. Operator guide: docs_page/nova-sap-notes.md.

import type { Plugin } from '../../public/index.js';
import { type NovaSapNotesConfig, readConfig } from './config.js';
import { createNovaSapNotesTools } from './tools.js';

export const PLUGIN_NAME = 'nova-sap-notes';
export const PLUGIN_VERSION = '1.0.0';

export function createNovaSapNotesPlugin(config: NovaSapNotesConfig): Plugin {
  return { name: PLUGIN_NAME, version: PLUGIN_VERSION, apiVersion: 1, tools: createNovaSapNotesTools(config) };
}

// Configuration errors throw here, so the plugin loader refuses server start (fail-fast).
const plugin: Plugin = createNovaSapNotesPlugin(readConfig(process.env));
export default plugin;
