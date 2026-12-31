/** One SAP metadata document behind lock, read, replace and unlock, for tests of full-XML updates. */
import { mockResponse } from './mock-fetch.js';

const LOCK =
  '<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><LOCK_HANDLE>H1</LOCK_HANDLE><CORRNR/><IS_LOCAL>X</IS_LOCAL></DATA></asx:values></asx:abap>';

export class StoredObject {
  xml = '';
  readonly puts: string[] = [];
  readonly calls: string[] = [];

  readonly fetch = async (url: unknown, init?: { method?: string; body?: unknown }) => {
    const action = /_action=(\w+)/.exec(String(url))?.[1];
    this.calls.push(action ?? init?.method ?? 'GET');
    if (init?.method === 'PUT') this.puts.push(String(init.body));
    return mockResponse(200, action === 'LOCK' ? LOCK : this.xml, { 'x-csrf-token': 'T' });
  };
}

/** Attributes of the root element of a document. */
export function rootAttributes(xml: string): Record<string, string> {
  const root = /<(?!\?)[^>]+>/.exec(xml)?.[0] ?? '';
  return Object.fromEntries([...root.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
}
