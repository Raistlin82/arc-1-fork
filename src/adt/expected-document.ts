/** Reads whose answer is always an XML document: without it, "none", "no error" or empty fields are not SAP's. */
import { AdtError } from './errors.js';

/** SAP answered 200 without the document of this resource; neither an empty result nor a missing object. */
export class MissingDocumentError extends AdtError {
  constructor(what: string, found: string | undefined) {
    const got = found === undefined ? 'an empty or unreadable body' : `a <${found}> document`;
    super(
      `SAP answered without the expected ${what} (${got}). This does not establish an empty result or a missing object. ` +
        'Check the session and the routing in front of SAP, then read again.',
    );
    this.name = 'MissingDocumentError';
  }
}

const ROOT = /^(?:[\s\uFEFF]|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*<(?:[\w.-]+:)?([\w.-]+)/;

/** `body` when its root element is one of `roots` (any but an error when none is given), else MissingDocumentError. */
export function documentOf(body: string, what: string, ...roots: string[]): string {
  const root = ROOT.exec(body)?.[1];
  const expected = roots.length > 0 ? roots.includes(root ?? '') : !/^(?:error|exception)$/i.test(root ?? 'error');
  if (!expected) throw new MissingDocumentError(what, root);
  return body;
}
