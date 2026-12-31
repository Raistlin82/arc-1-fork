/** Answers that are not SAP's: a redirect, a logon or error page, or no document where SAP always sends one. */
import { AdtApiError } from './errors.js';

/** Resources whose own content is HTML: a UI5 .htm/.html file, the detail of a gateway error, an XSLT source. */
const HTML_CONTENT =
  /^\/sap\/bc\/adt\/(?:filestore\/ui5-bsp\/objects\/[^/?]+\.html?\/content(?:\?|$)|gw\/errorlog\/|xslt\/[^?]*\/source\/)/i;
/** One UI5 file: SAP names its real media type, so a page in a file of another type is its content. */
const UI5_FILE = /^\/sap\/bc\/adt\/filestore\/ui5-bsp\/objects\/[^/?]+\/content(?:\?|$)/;
/** ABAP and CDS sources: text, whatever the request accepts. */
const TEXT_SOURCE =
  /^\/sap\/bc\/adt\/(?:programs\/(?:programs|includes)|oo\/(?:classes|interfaces)|functions\/groups|ddic\/(?:ddl|ddlx|srvd|tables|structures)|acm\/dcl|bo\/behaviordefinitions|textelements|vit\/wb\/object_type)\//;
const ERROR_PAGE =
  /<(?:title|h1)>[^<]{0,80}(?:Dispatching Error|Service cannot be reached|Application Server Error|Web Dispatcher)/i;
/** Services that answer with XML, JSON or source, never with a page. */
const DOCUMENT_SERVICE = /^\/sap\/(?:bc\/adt\/|opu\/|bc\/cts_abapvcs\/)/;
/** Reads by POST that always answer with a document; without one, "zero" is not SAP's. */
const READ_WITH_A_DOCUMENT = /^\/sap\/bc\/adt\/(?:datapreview\/|repository\/informationsystem\/usageReferences)/;
const DISCOVERY = /^\/sap\/bc\/adt\/(?:core\/)?discovery(?:\?|$)/;
const LOGON_FORM =
  /sap-system-login|sapsystemlogin|sap-logon|logonform|login_?form|name=["']sap-user["']|name=["']SAMLRe(?:quest|sponse)["']|<title>\s*Logon Error Message/i;
/** A first element of HTML. Not `table`, `a` or `b`: an XML document could have such a root without a prefix. */
const HTML_TAG =
  /^<(?:!doctype html|(?:html|head|body|h[1-6]|title|meta|script|style|div|p|span|center|font|form|iframe|img|br|hr|ul|ol|pre|noscript)[\s/>])/;

/** The start of the body without BOM, blanks and HTML comments: a page can open with a comment. */
const opening = (body: string) =>
  body
    .slice(0, 4096)
    .replace(/^(?:[\s\uFEFF]|<!--[\s\S]*?-->)+/, '')
    .slice(0, 2048)
    .toLowerCase();
const isPage = (start: string) => /^<(?:!doctype html|html[\s/>])/.test(start);
const isHtml = (contentType: string | undefined) => /^(?:text\/html|application\/xhtml\+xml)/.test(contentType ?? '');
/** The type says HTML, or nothing. */
const mayBeHtml = (contentType: string | undefined) => !contentType || isHtml(contentType);

/** An HTML page with the marks of a logon form, whatever its status. */
export const isLogonForm = (body: string) => HTML_TAG.test(opening(body)) && LOGON_FORM.test(body.slice(0, 20_000));
export const hasHtmlContent = (path: string) => HTML_CONTENT.test(path);

/** HTTP 200 with a logon page in the place of the answer: a proof that the session ended. */
export function isLogonAnswer(
  status: number,
  contentType: string | undefined,
  body: string,
  path: string,
  modifying: boolean,
): boolean {
  if (status !== 200) return false;
  const start = opening(body);
  // A source that only quotes a logon form does not begin with HTML, or says that it is text.
  if (!HTML_TAG.test(start) || !(mayBeHtml(contentType) || DISCOVERY.test(path))) return false;
  const form = LOGON_FORM.test(body.slice(0, 20_000));
  // A real index.html, or the page another service answers with, is a page too: there only the logon form tells.
  if (!DOCUMENT_SERVICE.test(path)) return modifying && isPage(start) && form;
  if (HTML_CONTENT.test(path)) return isPage(start) && form;
  // An untyped page without a form is refused below, but is no proof of a lost session.
  return form || (isPage(start) && (isHtml(contentType) || DISCOVERY.test(path)));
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
  accept = '*/*',
): void {
  // The logoff service may end with a redirect; its answer is not read.
  if (status >= 300 && status < 400 && status !== 304 && !path.startsWith('/sap/public/'))
    refuse(`SAP sent a redirect (HTTP ${status}), possibly to its logon page,`, status, path);
  if (method === 'HEAD' || status < 200 || status > 299 || !DOCUMENT_SERVICE.test(path)) return;
  if (method === 'POST' && body.trim() === '' && READ_WITH_A_DOCUMENT.test(path))
    refuse('SAP sent an empty body', status, path);
  if (contentType?.startsWith('application/json') && !/json/i.test(accept)) {
    // Asked for XML or text; with no preference only a source is known not to be JSON.
    if (!accept.includes('*') || TEXT_SOURCE.test(path)) refuse('SAP sent JSON', status, path);
  }
  const start = opening(body);
  if (HTML_CONTENT.test(path)) {
    if (mayBeHtml(contentType) && ERROR_PAGE.test(start))
      refuse('SAP sent the error page of its web server', status, path);
    return;
  }
  if (UI5_FILE.test(path) && !mayBeHtml(contentType)) return;
  // No ABAP or CDS source begins with a tag.
  if (method === 'GET' && TEXT_SOURCE.test(path) && /\/source\/main(?:\?|$)/.test(path) && start.startsWith('<'))
    refuse('SAP sent a markup document', status, path);
  // An XML type is trusted for a fragment: a document of SAP could have a root of the same name.
  if (isPage(start) || (HTML_TAG.test(start) && !contentType?.includes('xml')))
    refuse('SAP sent an HTML page', status, path);
}
