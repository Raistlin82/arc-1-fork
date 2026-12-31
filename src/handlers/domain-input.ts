/**
 * SAPWrite inputs for the output side of a domain (DOMA), top level and batch item. Only what the name does not say is
 * described: the full tool list has a few bytes left (scripts/ci/check-tool-schema-budget.ts); docs_page/tools.md has all.
 */
export const DOMAIN_OUTPUT_PROPERTIES = {
  outputLength: { type: 'number' },
  conversionExit: { type: 'string', description: 'DOMA: conversion exit (e.g., ALPHA)' },
  signExists: { type: 'boolean' },
  lowercase: { type: 'boolean' },
  outputStyle: { type: 'string' },
  ampmFormat: { type: 'boolean' },
};

export const DOMAIN_OUTPUT_ITEM_PROPERTIES = {
  outputLength: { type: 'number' },
  conversionExit: { type: 'string' },
  signExists: { type: 'boolean' },
  lowercase: { type: 'boolean' },
  outputStyle: { type: 'string' },
  ampmFormat: { type: 'boolean' },
};
