/**
 * A pretend SAP system that really keeps UI5 apps in memory: ADT file store, /UI5/ABAP_REPOSITORY_SRV and CTS.
 *
 * Shapes come from SAP documentation and SAP's public client; see section 8 of
 * docs/plans/2026-12-31-ui5-deploy-contract.md. It proves ARC-1's decisions, not SAP's behaviour.
 */
import { readZip } from './ui5-zip.js';

export interface FakeApp {
  package: string;
  description: string;
  files: Map<string, Buffer>;
}

type Write = { method: string; path: string; query: URLSearchParams; headers: Headers; body: string };
/** Replaces SAP's handling of a write; `save` runs the real upload. */
type WriteFault = (write: Write, save: () => Response) => Response | Promise<Response>;

const SERVICE = '/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV';
const FILES = '/sap/bc/adt/filestore/ui5-bsp/objects/';
const REP = '/UI5/UI5_REP_LOAD';

const json = (status: number, value: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });

export function sapError(status: number, code: string, message: string, details: unknown[] = []): Response {
  return json(status, {
    error: { code, message: { lang: 'en', value: message }, innererror: { errordetails: details } },
  });
}

export const icfInactive = (status = 403): Response =>
  new Response('<html><head><title>Service cannot be reached</title></head></html>', {
    status,
    headers: { 'content-type': 'text/html' },
  });

export const pathClosed = (status = 403): Response =>
  new Response(
    'Access denied to resource /sap/opu/odata/UI5/ABAP_REPOSITORY_SRV on system virtual.example:443. ' +
      'In case this was a valid request, ensure to expose the resource correctly in your cloud connector.',
    { status, headers: { 'content-type': 'text/plain' } },
  );

/** A streamed body arrives with its declared length, and both must agree. */
async function bodyText(body: unknown): Promise<string> {
  if (body === undefined || body === null || typeof body === 'string') return body ?? '';
  const pieces: Buffer[] = [];
  for await (const piece of body as AsyncIterable<Uint8Array>) pieces.push(Buffer.from(piece));
  return Buffer.concat(pieces).toString('latin1');
}

/** ADT's own 404, with the header of 7.58 and later that says it is fresh. */
export function missingResource(
  name: string,
  headers: Record<string, string> = { 'sap-cache-control': '+0' },
): Response {
  return new Response(
    '<exc:exception xmlns:exc="http://www.sap.com/abapxml/types/communicationframework"><namespace id="com.sap.adt"/>' +
      `<type id="ExceptionResourceNotFound"/><message lang="EN">The resource ${name} does not exist</message></exc:exception>`,
    { status: 404, headers: { 'content-type': 'application/xml', ...headers } },
  );
}

export class FakeUi5Sap {
  readonly apps = new Map<string, FakeApp>();
  readonly requests = new Map<string, { status: string; type: string; objects: string[] }>();
  /** Every request, in order: `METHOD path`. */
  readonly calls: string[] = [];
  readonly writes: Write[] = [];
  readonly token = 'service-token';
  /** Answers of the reads of the repository service. */
  serviceFault?: () => Response | undefined;
  appFault?: () => Response | undefined;
  writeFault?: WriteFault;
  /** The BAdI of a customer: request in which the change is really recorded. */
  recordIn?: (requested: string | null) => string | undefined;
  /** The transport check does not know UI5 apps. */
  lockCheckBroken = false;
  /** Log of a successful check names every file, or only its beginning. */
  shortLog = false;
  /** File types SAP does not recognise are skipped with a warning. */
  skip = /\.unknown$/;
  /** The repository search does not answer. */
  searchBroken = false;
  /** Replaces every answer of the ADT file store. */
  filesFault?: () => Response | undefined;
  /** BSP applications that are no UI5 app for the service, by package. */
  readonly classic = new Map<string, string>();
  contentType = (path: string): string => (path.endsWith('.html') ? 'text/html' : 'application/octet-stream');

  addApp(name: string, pkg: string, files: Record<string, Buffer | string>, description = 'On SAP'): void {
    this.apps.set(name, {
      package: pkg,
      description,
      files: new Map(Object.entries(files).map(([path, data]) => [path, Buffer.from(data as string)])),
    });
  }

  addRequest(id: string, status = 'D', type = 'K', objects: string[] = []): void {
    this.requests.set(id, { status, type, objects });
  }

  readonly fetch = async (input: unknown, init: Record<string, any> = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = String(init.method ?? 'GET');
    const headers = new Headers(init.headers);
    const path = url.pathname;
    this.calls.push(`${method} ${decodeURIComponent(path)}`);
    if (path.startsWith('/sap/bc/adt/core/discovery')) {
      return new Response('', { status: 200, headers: { 'x-csrf-token': 'adt-token' } });
    }
    if (path.startsWith(FILES))
      return this.readFile(decodeURIComponent(path.slice(FILES.length).replace(/\/content$/, '')));
    if (path === '/sap/bc/adt/repository/informationsystem/search') return this.search(url.searchParams.get('query')!);
    if (path.startsWith('/sap/bc/adt/cts/transportrequests/')) return this.readRequest(path.split('/').pop()!);
    if (path === '/sap/bc/adt/cts/transportchecks') return this.checkTransport(String(init.body));
    if (!path.startsWith(SERVICE)) return new Response('unexpected', { status: 500 });
    if (method === 'GET' && path === `${SERVICE}/`) {
      const token = headers.get('x-csrf-token') === 'Fetch' ? { 'x-csrf-token': this.token } : undefined;
      return this.serviceFault?.() ?? json(200, { d: { EntitySets: ['Repositories'] } }, token);
    }
    const name = /Repositories\('(.+)'\)$/.exec(decodeURIComponent(path))?.[1];
    if (method === 'GET') return this.appFault?.() ?? this.readApp(name!);
    const write: Write = {
      method,
      path: decodeURIComponent(path),
      query: url.searchParams,
      headers,
      body: await bodyText(init.body),
    };
    this.writes.push(write);
    const save = () => this.write(write, name);
    return this.writeFault ? this.writeFault(write, save) : save();
  };

  private search(name: string): Response {
    if (this.searchBroken) return new Response('', { status: 500 });
    const pkg = this.apps.get(name)?.package ?? this.classic.get(name);
    const hit =
      pkg === undefined
        ? ''
        : `<adtcore:objectReference adtcore:uri="/x" adtcore:type="WAPA/WO" adtcore:name="${name}" adtcore:packageName="${pkg}"/>`;
    return new Response(
      `<adtcore:objectReferences xmlns:adtcore="http://www.sap.com/adt/core">${hit}</adtcore:objectReferences>`,
      { status: 200, headers: { 'content-type': 'application/xml' } },
    );
  }

  private readApp(name: string): Response {
    const app = this.apps.get(name);
    if (!app) return sapError(404, '/IWBEP/CM_MGW_RT/020', `Resource not found for segment 'Repository'`);
    return json(200, { d: { Name: name, Package: app.package, Description: app.description, Info: '' } });
  }

  private write(write: Write, target?: string): Response {
    if (write.headers.get('x-csrf-token') !== this.token) {
      return new Response('CSRF token validation failed', { status: 403, headers: { 'x-csrf-token': 'Required' } });
    }
    const request = write.query.get('TransportRequest');
    if (write.method === 'DELETE') {
      if (!this.apps.delete(target!)) return sapError(404, '/IWBEP/CM_MGW_RT/020', 'Resource not found');
      this.record(target!, request);
      return new Response(null, { status: 204 });
    }
    const field = (tag: string) => new RegExp(`<d:${tag}>([^<]*)</d:${tag}>`).exec(write.body)?.[1] ?? '';
    const name = field('Name');
    const existing = this.apps.get(name);
    if (write.method === 'POST' && existing) return sapError(400, `${REP}/010`, 'Already exists');
    if (write.method === 'PUT' && !existing) return sapError(404, '/IWBEP/CM_MGW_RT/020', 'Resource not found');
    const files = readZip(Buffer.from(field('ZipArchive'), 'base64'));
    const appId = (data?: Buffer) => (data ? JSON.parse(data.toString('utf8'))['sap.app'].id : undefined);
    const test = write.query.get('TestMode') === 'true';
    const other =
      existing !== undefined && appId(existing.files.get('manifest.json')) !== appId(files.get('manifest.json'));
    if (other && write.query.get('SafeMode') === 'true') {
      const why = '========== Error : /UI5/APP_API 173 ==========';
      return test
        ? this.testRun(name, files, why)
        : sapError(412, '/UI5/APP_API/173', 'Stopped by safe mode protection');
    }
    if (test) return this.testRun(name, files);
    const kept = new Map([...files].filter(([path]) => !this.skip.test(path)));
    this.apps.set(name, {
      package: existing?.package ?? field('Package'),
      description: field('Description'),
      files: kept,
    });
    this.record(name, request);
    const details = [...files.keys()]
      .filter((path) => this.skip.test(path))
      .map((path) => ({ code: `${REP}/020`, message: `File ${path} not uploaded`, severity: 'warning' }));
    const message = JSON.stringify({ code: `${REP}/001`, message: 'Uploaded', severity: 'success', details });
    return write.method === 'POST'
      ? json(201, { d: { Name: name } }, { 'sap-message': message })
      : new Response(null, { status: 204, headers: { 'sap-message': message } });
  }

  private testRun(name: string, files: Map<string, Buffer>, error?: string): Response {
    const code = error ? `${REP}/006` : `${REP}/004`;
    const listed = this.shortLog ? [...files.keys()].slice(0, 1) : [...files.keys()];
    const log = ['* Upload *', `. ${files.size} Files found in Archive.`, ...listed.map((path) => `. Create ${path}`)];
    const message = `<![CDATA[${[...log, error ?? '', '* Done *'].join('<br />')}]]>`;
    return sapError(403, code, error ? 'Test run indicated an error' : 'Test run was successful', [
      { code, message: 'Test run', severity: error ? 'error' : 'info', target: name },
      { code: '', message, severity: '' },
    ]);
  }

  private record(name: string, requested: string | null): void {
    const id = this.recordIn ? this.recordIn(requested) : requested;
    if (id) this.requests.get(id)?.objects.push(name);
  }

  private readRequest(id: string): Response {
    const request = this.requests.get(id);
    if (!request) return new Response('not found', { status: 404 });
    const objects = request.objects
      .map((name) => `<tm:abap_object tm:pgmid="R3TR" tm:type="WAPA" tm:name="${name}"/>`)
      .join('');
    return new Response(
      `<tm:root xmlns:tm="http://www.sap.com/cts/adt/tm"><tm:request tm:number="${id}" tm:owner="DEV" tm:desc="d" ` +
        `tm:type="${request.type}" tm:status="${request.status}"><tm:task tm:number="${id.slice(0, 4)}999999" ` +
        `tm:owner="DEV" tm:desc="t" tm:status="D">${objects}</tm:task></tm:request></tm:root>`,
      { status: 200, headers: { 'content-type': 'application/xml' } },
    );
  }

  private checkTransport(body: string): Response {
    if (this.lockCheckBroken) return new Response('unknown object', { status: 400 });
    const name = decodeURIComponent(/objects\/([^/<]+)\/\$create/.exec(body)?.[1] ?? '');
    const holders = [...this.requests].filter(([, request]) => request.objects.includes(name)).map(([id]) => id);
    const header = (id: string) =>
      `<REQ_HEADER><TRKORR>${id}</TRKORR><TRSTATUS>D</TRSTATUS><AS4USER>OTHER</AS4USER><AS4TEXT>x</AS4TEXT></REQ_HEADER>`;
    const locks = holders.length
      ? `<LOCKS>${holders.map((id) => `<CTS_OBJECT_LOCK><LOCK_HOLDER>${header(id)}</LOCK_HOLDER></CTS_OBJECT_LOCK>`).join('')}</LOCKS>`
      : '';
    return new Response(
      '<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><RESULT>S</RESULT>' +
        `<RECORDING>X</RECORDING><DLVUNIT>HOME</DLVUNIT>${locks}</DATA></asx:values></asx:abap>`,
      { status: 200, headers: { 'content-type': 'application/vnd.sap.as+xml' } },
    );
  }

  private readFile(key: string): Response {
    const fault = this.filesFault?.();
    if (fault) return fault;
    const name = [...this.apps.keys()].find((app) => key === app || key.startsWith(`${app}/`));
    if (!name) return missingResource(key);
    const path = key.slice(name.length + 1);
    const { files } = this.apps.get(name)!;
    const data = files.get(path);
    if (data)
      return new Response(new Uint8Array(data), { status: 200, headers: { 'content-type': this.contentType(path) } });
    const prefix = path ? `${path}/` : '';
    const inside = [...files.keys()].filter((file) => file.startsWith(prefix));
    if (inside.length === 0) return missingResource(key);
    const entries = new Map<string, string>();
    for (const file of inside) {
      const [first, ...rest] = file.slice(prefix.length).split('/');
      entries.set(prefix + first, rest.length ? 'folder' : 'file');
    }
    return new Response(
      `<atom:feed xmlns:atom="http://www.w3.org/2005/Atom">${[...entries]
        .map(
          ([entry, kind]) =>
            `<atom:entry><atom:category term="${kind}"/><atom:title>${name}/${entry}</atom:title></atom:entry>`,
        )
        .join('')}</atom:feed>`,
      { status: 200, headers: { 'content-type': 'application/atom+xml;type=feed' } },
    );
  }
}
