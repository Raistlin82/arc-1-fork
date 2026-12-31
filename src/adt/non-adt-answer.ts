/** Answers that are not SAP's: a redirect, a logon or error page, or no document where SAP always sends one. */
import { AdtApiError } from './errors.js';

/** Resources whose real content may be HTML: a UI5/BSP file, a dump, a gateway error, an XSLT source; not their lists. */
const HTML_CONTENT = /^\/sap\/bc\/adt\/(?:filestore\/ui5-bsp\/objects\/|runtime\/dump\/|gw\/errorlog\/|xslt\/)/;
const ERROR_PAGE =
  /<(?:title|h1)>[^<]{0,80}(?:Dispatching Error|Service cannot be reached|Application Server Error|Web Dispatcher)/i;
/** Services that answer with XML, JSON or source, never with a page. */
const DOCUMENT_SERVICE = /^\/sap\/(?:bc\/adt\/|opu\/|bc\/cts_abapvcs\/)/;
/** Reads by POST that always answer with a document; without one, "zero" is not SAP's. */
const READ_WITH_A_DOCUMENT = /^\/sap\/bc\/adt\/(?:datapreview\/|repository\/informationsystem\/usageReferences)/;
const DISCOVERY = /^\/sap\/bc\/adt\/(?:core\/)?discovery(?:\?|$)/;
const LOGON_FORM =
  /sap-system-login|sapsystemlogin|sap-logon|logonform|login_?form|name=["']sap-user["']|name=["']SAMLRe(?:quest|sponse)["']|<title>\s*Logon Error Message/i;

/** The start of the body without BOM, blanks and HTML comments: a page can open with a comment. */
const opening = (body: string) =>
  body
    .slice(0, 4096)
    .replace(/^(?:[\s\uFEFF]|<!--[\s\S]*?-->)+/, '')
    .slice(0, 2048)
    .toLowerCase();
const isPage = (start: string) => /^<(?:!doctype html|html[\s/>])/.test(start);
const isHtml = (contentType: string | undefined) => /^(?:text\/html|application\/xhtml\+xml)/.test(contentType ?? '');

/** HTTP 200 with a logon page in the place of the answer, whatever content type it carries (also none). */
export function isLogonAnswer(
  status: number,
  contentType: string | undefined,
  body: string,
  path: string,
  modifying: boolean,
): boolean {
  if (status !== 200) return false;
  const page = isPage(opening(body));
  const form = LOGON_FORM.test(body.slice(0, 20_000));
  // A real index.html, or the page another service answers with, is a page too: there only the logon form tells.
  if (!DOCUMENT_SERVICE.test(path)) return modifying && page && form;
  if (HTML_CONTENT.test(path)) return page && form;
  // Without the HTML type or a logon form a page is refused below, but is no proof of a lost session.
  const typed = isHtml(contentType) || DISCOVERY.test(path);
  return page ? typed || form : typed && form;
}

function refuse(what: string, status: number, path: string): never {
  const error = new AdtApiError(`${what} instead of an ADT answer.`, status, path, '');
  error.extraHint =
    'The session may have expired, or a dispatcher or proxy answered. This does not establish an empty result or a missing object.';
  throw error;
}

/** A redirect, the page of a dispatcher or proxy, or nothing at all is never "no source" or "zero results". */
export function rejectNonAdtAnswer(
  method: string,
  status: number,
  contentType: string | undefined,
  body: string,
  path: string,
): void {
  // The logoff service may end with a redirect; its answer is not read.
  if (status >= 300 && status < 400 && status !== 304 && !path.startsWith('/sap/public/'))
    refuse(`SAP sent a redirect (HTTP ${status}), possibly to its logon page,`, status, path);
  if (status < 200 || status > 299 || !DOCUMENT_SERVICE.test(path)) return;
  if (method === 'POST' && body.trim() === '' && READ_WITH_A_DOCUMENT.test(path))
    refuse('SAP sent an empty body', status, path);
  const start = opening(body);
  if (HTML_CONTENT.test(path)) {
    if (ERROR_PAGE.test(start)) refuse('SAP sent the error page of its web server', status, path);
    return;
  }
  const markup = isHtml(contentType) && start.startsWith('<') && !start.startsWith('<?xml');
  if (isPage(start) || markup) refuse('SAP sent an HTML page', status, path);
}
