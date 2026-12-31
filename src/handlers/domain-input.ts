/** SAPWrite inputs for the output side of a domain (DOMA): the described ones and those of a batch item. */
export const DOMAIN_OUTPUT_PROPERTIES = {
  outputLength: { type: 'number', description: 'DOMA: output length' },
  conversionExit: { type: 'string', description: 'DOMA: conversion exit (e.g., ALPHA)' },
  signExists: { type: 'boolean', description: 'DOMA: signed values allowed' },
  lowercase: { type: 'boolean', description: 'DOMA: lowercase characters allowed' },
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
