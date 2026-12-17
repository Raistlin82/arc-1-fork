// nova-spau — ARC-1 extension (FEAT-61 plugin) for read-only SPAU support (ADR-0013).
//
// Inert unless an operator lists the BUILT module in ARC1_PLUGINS, e.g.
//   ARC1_PLUGINS=/home/vcap/app/dist/extensions/nova-spau/index.js
// Core ARC-1 never imports this directory. Operator guide: docs_page/nova-spau.md.

import type { Plugin } from '../../public/index.js';
import { type NovaSpauConfig, readConfig } from './config.js';
import { createNovaSpauTools } from './tools.js';

export const PLUGIN_NAME = 'nova-spau';
export const PLUGIN_VERSION = '1.0.0';

export function createNovaSpauPlugin(config: NovaSpauConfig): Plugin {
  return { name: PLUGIN_NAME, version: PLUGIN_VERSION, apiVersion: 1, tools: createNovaSpauTools(config) };
}

// Configuration errors throw here, so the plugin loader refuses server start (fail-fast).
const plugin: Plugin = createNovaSpauPlugin(readConfig(process.env));
export default plugin;
