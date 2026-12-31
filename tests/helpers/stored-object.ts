/** One SAP metadata document behind lock, read, replace and unlock, for tests of full-XML updates. */
import { readFileSync } from 'node:fs';
import { mockResponse } from './mock-fetch.js';

const LOCK =
  '<asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><LOCK_HANDLE>H1</LOCK_HANDLE><CORRNR/><IS_LOCAL>X</IS_LOCAL></DATA></asx:values></asx:abap>';

/** A live capture, with the session language as original language: an update refuses another one. */
export const capturedDocument = (file: string): string =>
  readFileSync(new URL(`../fixtures/xml/${file}`, import.meta.url), 'utf8').replace(
    'masterLanguage="DE"',
    'masterLanguage="EN"',
  );

export class StoredObject {
  xml = '';
  /** Document by session language; a language that is not here gets `xml`, as SAP falls back to another one. */
  byLanguage: Record<string, string> = {};
  /** Languages of the requests that locked, wrote and unlocked. */
  readonly languages: string[] = [];
  /** Cookie header of the same requests. */
  readonly cookies: string[] = [];
  readonly puts: string[] = [];
  readonly calls: string[] = [];

  readonly fetch = async (url: unknown, init?: { method?: string; body?: unknown; headers?: unknown }) => {
    const action = /_action=(\w+)/.exec(String(url))?.[1];
    this.calls.push(action ?? init?.method ?? 'GET');
    const language = new URL(String(url)).searchParams.get('sap-language') ?? '';
    if (action || init?.method === 'PUT') this.languages.push(`${action ?? 'PUT'} ${language}`);
    if (action || init?.method === 'PUT') {
      this.cookies.push(new Headers(init?.headers as Record<string, string>).get('cookie') ?? '');
    }
    if (init?.method === 'PUT') this.puts.push(String(init.body));
    return mockResponse(200, action === 'LOCK' ? LOCK : (this.byLanguage[language] ?? this.xml), {
      'x-csrf-token': 'T',
    });
  };
}

/** Attributes of the root element of a document. */
export function rootAttributes(xml: string): Record<string, string> {
  const root = /<(?!\?)[^>]+>/.exec(xml)?.[0] ?? '';
  return Object.fromEntries([...root.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
}
