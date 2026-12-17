// nova-retrofit — ARC-1 extension (FEAT-61 plugin) for retrofitting released ECC change requests into
// the S/4HANA development system through a local Nova ICF service (ADR-0015).
//
// Inert unless an operator lists the BUILT module in ARC1_PLUGINS of the Nova ARC-1 instance bound to
// the S/4HANA development system, e.g.
//   ARC1_PLUGINS=/home/vcap/app/dist/extensions/nova-retrofit/index.js
// Core ARC-1 never imports this directory. Operator guide: docs_page/nova-retrofit.md.

import type { Plugin } from '../../public/index.js';
import { type NovaRetrofitConfig, readConfig } from './config.js';
import { createNovaRetrofitTools } from './tools.js';

export const PLUGIN_NAME = 'nova-retrofit';
export const PLUGIN_VERSION = '1.0.0';

export function createNovaRetrofitPlugin(config: NovaRetrofitConfig): Plugin {
  return { name: PLUGIN_NAME, version: PLUGIN_VERSION, apiVersion: 1, tools: createNovaRetrofitTools(config) };
}

// Configuration errors throw here, so the plugin loader refuses server start (fail-fast).
const plugin: Plugin = createNovaRetrofitPlugin(readConfig(process.env));
export default plugin;
