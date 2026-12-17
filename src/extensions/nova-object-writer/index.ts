// nova-object-writer — ARC-1 extension (FEAT-61 plugin) that reads classic dynpros and GUI statuses
// from the ECC source and writes them into the S/4HANA development system (ADR-0014).
//
// Inert unless an operator lists the BUILT module in ARC1_PLUGINS, e.g.
//   ARC1_PLUGINS=/home/vcap/app/dist/extensions/nova-object-writer/index.js
// Core ARC-1 never imports this directory. Operator guide: docs_page/nova-object-writer.md.

import type { Plugin } from '../../public/index.js';
import { type NovaObjectWriterConfig, readConfig } from './config.js';
import { createNovaObjectWriterTools } from './tools.js';

export const PLUGIN_NAME = 'nova-object-writer';
export const PLUGIN_VERSION = '1.0.0';

export function createNovaObjectWriterPlugin(config: NovaObjectWriterConfig): Plugin {
  return { name: PLUGIN_NAME, version: PLUGIN_VERSION, apiVersion: 1, tools: createNovaObjectWriterTools(config) };
}

// Configuration errors throw here, so the plugin loader refuses server start (fail-fast).
const plugin: Plugin = createNovaObjectWriterPlugin(readConfig(process.env));
export default plugin;
