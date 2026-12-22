import { z } from 'zod';
import { canonicalAdtObjectUri } from '../adt/path-safety.js';

export const MANAGE_OBJECT_URI_SCHEMA = z
  .string()
  .trim() // the handler trims too; an all-blank value stays "not given", as before
  .refine(
    (value) => value === '' || canonicalAdtObjectUri(value) !== null,
    'objectUri must be a canonical host-relative ADT path',
  );
