/**
 * Administrative attributes that a full-XML update must write back as SAP has them: original language, origin
 * system and ABAP language version. A create sets its own (#343).
 *
 * The person responsible is not one of them: ADT keeps the owner of the create whatever an update says, and it
 * refuses a name that is no longer a user (#379, #636). The body keeps naming the user of the connection.
 */
import { normalizeAdtLanguage } from './ddic-xml.js';
import type { AdtHttpClient } from './http.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { parseXml } from './xml-parser.js';

export interface StoredEnvelope {
  masterLanguage: string;
  /** Only for the types whose body carries it, and never on SAP Cloud. */
  masterSystem?: string;
  /** Absent on releases without ABAP language versions (7.50). */
  abapLanguageVersion?: string;
}

/** ADT media types of the documents; the DDIC readers of DOMA and DTEL leave the choice to discovery. */
const ACCEPT: Record<string, string | undefined> = {
  DOMA: undefined,
  DTEL: undefined,
  TTYP: 'application/vnd.sap.adt.tabletype.v1+xml',
  SRVB: 'application/vnd.sap.adt.businessservices.servicebinding.v2+xml',
};
/** Types whose ARC-1 body names an origin system. */
const WITH_ORIGIN = new Set(['DOMA', 'DTEL']);

export function hasStoredEnvelope(type: string): boolean {
  return Object.hasOwn(ACCEPT, type);
}

/** Root element of the stored document. Read under the lock that protects the update. */
export async function readStoredRoot(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: string,
  objectUrl: string,
): Promise<Record<string, unknown>> {
  checkOperation(safety, OperationType.Read, 'GetStoredEnvelope');
  const accept = ACCEPT[type];
  const resp = await http.get(objectUrl, accept ? { Accept: accept } : undefined);
  const root = Object.entries(parseXml(resp.body)).find(([key]) => !key.startsWith('?'))?.[1];
  return root && typeof root === 'object' && !Array.isArray(root) ? (root as Record<string, unknown>) : {};
}

/** The object can only be updated in a session that works in its original language. Nothing was written. */
export class OriginalLanguageError extends Error {
  constructor(
    type: string,
    name: string,
    readonly originalLanguage: string,
    session: string,
  ) {
    super(
      `Cannot update ${type} ${name}: it has original language ${originalLanguage} and SAP answered in ${session}. ` +
        `The update would write ${session} texts as the original ones. Nothing was written. Change it in ADT or SAP GUI.`,
    );
    this.name = 'OriginalLanguageError';
  }
}

/**
 * The stored attributes, or a refusal. Texts are read and written in the language of the session, and SAP files
 * them under the original language of the body (live on 758, #343). In another original language the update would
 * either change it or store a translation as its original text: `OriginalLanguageError`, so that the caller
 * can repeat it in a session of that language.
 */
export function requireStoredEnvelope(
  type: string,
  name: string,
  root: Record<string, unknown>,
  { cloud, language }: { cloud: boolean; language: string | undefined },
): StoredEnvelope {
  const attribute = (key: string) => (typeof root[`@_${key}`] === 'string' ? (root[`@_${key}`] as string) : undefined);
  const refuse = (why: string): never => {
    throw new Error(`Cannot update ${type} ${name}: ${why} Nothing was written. Change it in ADT or SAP GUI.`);
  };
  const masterLanguage = attribute('masterLanguage');
  const masterSystem = cloud || !WITH_ORIGIN.has(type) ? undefined : attribute('masterSystem');
  const unread = [
    ...(masterLanguage ? [] : ['original language']),
    ...(cloud || !WITH_ORIGIN.has(type) || masterSystem !== undefined ? [] : ['origin system']),
  ];
  if (!masterLanguage || unread.length > 0) {
    return refuse(`SAP did not return its ${unread.join(', ')}, and the update would reset it.`);
  }
  // The answer names the language of its texts; without it only the language SAP has by configuration counts.
  const session = attribute('language') || language;
  const answered = session ? normalizeAdtLanguage(session) : 'an unknown language';
  if (normalizeAdtLanguage(masterLanguage) !== answered) {
    throw new OriginalLanguageError(type, name, masterLanguage, answered);
  }
  const abapLanguageVersion = attribute('abapLanguageVersion');
  return {
    masterLanguage,
    ...(masterSystem !== undefined ? { masterSystem } : {}),
    ...(abapLanguageVersion ? { abapLanguageVersion } : {}),
  };
}

const TEXT_FIELDS = ['description', 'shortLabel', 'mediumLabel', 'longLabel', 'headingLabel'];

/** The call gives a text that SAP would file under the original language. */
export function hasTexts(args: Record<string, unknown>): boolean {
  const values = Array.isArray(args.fixedValues) ? (args.fixedValues as Array<{ description?: unknown }>) : [];
  return TEXT_FIELDS.some((field) => !!args[field]) || values.some((value) => !!value?.description);
}

/**
 * Before anything is written: the caller says in which language its texts are, when it is not evident. A text in another
 * language would become the original one, and translators start from it.
 */
export function requireTextLanguage(
  type: string,
  name: string,
  originalLanguage: string,
  args: Record<string, unknown>,
  { sameAsSession, canDeclare }: { sameAsSession: boolean; canDeclare: boolean },
): void {
  const original = normalizeAdtLanguage(originalLanguage);
  const declared = typeof args.language === 'string' ? args.language : undefined;
  if (declared ? declared === original : sameAsSession || !hasTexts(args)) return;
  throw new Error(
    `Cannot update ${type} ${name}: it has original language ${original}, and the texts of this call ` +
      `${declared ? `are in ${declared}` : 'do not say theirs'}. They would become the original texts. Nothing was written. ` +
      `${canDeclare ? `Send them in ${original} with language="${original}", or leave` : 'This route cannot declare their language: leave'} the texts out.`,
  );
}

/** A new fixed value that says nothing about its text, in a language the caller did not see. */
export function requireFixedValueTexts(
  name: string,
  originalLanguage: string,
  withoutText: string[],
  canDeclare: boolean,
): void {
  if (withoutText.length === 0) return;
  const original = normalizeAdtLanguage(originalLanguage);
  throw new Error(
    `Cannot update DOMA ${name}: it has original language ${original}, and these new fixed values have no description: ` +
      `${withoutText.slice(0, 20).join(', ')}${withoutText.length > 20 ? ', …' : ''}. Nothing was written. ` +
      `${canDeclare ? `Send their descriptions in ${original} with language="${original}", or an` : 'Send an'} empty description if they have none.`,
  );
}
