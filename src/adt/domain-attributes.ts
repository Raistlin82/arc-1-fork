/** Domain attributes that ARC-1 stores back unchanged: a DOMA update replaces the whole XML. */
import type { DomainInfo } from './types.js';

type StoredAttributes = Pick<DomainInfo, 'outputStyle' | 'ampmFormat' | 'appendExists'>;

/** Attributes that SAPWrite must not guess. A missing or unknown value is null. */
export function storedDomainAttributes(
  output: Record<string, unknown>,
  values: Record<string, unknown>,
): StoredAttributes {
  const flag = (value: unknown) => (value === 'true' ? true : value === 'false' ? false : null);
  return {
    outputStyle: typeof output.style === 'string' && /^\d{2}$/.test(output.style) ? output.style : null,
    ampmFormat: flag(output.ampmFormat),
    appendExists: flag(values.appendExists),
  };
}

/**
 * The update replaces the whole XML: write back what the caller gave or SAP stores, or refuse. SAPWrite has no input
 * for the append flag: SAP derives it from the fixed value appends, which are objects of their own. SAP_BASIS 758 and 816 return all three (probe captures); 7.50 has no domain endpoint.
 */
export function requireStoredDomainAttributes(
  name: string,
  { outputStyle, ampmFormat, appendExists }: StoredAttributes,
) {
  const unread = [
    ...(outputStyle === null ? ['output style'] : []),
    ...(ampmFormat === null ? ['AM/PM format'] : []),
    ...(appendExists === null ? ['append flag'] : []),
  ];
  if (unread.length > 0) {
    throw new Error(
      `Cannot update DOMA ${name}: SAP did not return its ${unread.join(', ')}, and the update would reset it. ` +
        'Nothing was written. Change this domain in ADT or SE11.',
    );
  }
  if (appendExists) {
    // The fixed values SAP returns include those of the appends, with nothing that tells them apart (position, low,
    // high and text only). Written back, they could become the domain's own.
    throw new Error(
      `Cannot update DOMA ${name}: it has values added by a fixed value append, and SAP does not say which ones. ` +
        "The update could make them the domain's own. Nothing was written. Change this domain by hand in ADT or SE11.",
    );
  }
  return { outputStyle, ampmFormat, appendExists };
}

/** Refuse when SAP did not send an output field that the caller did not give either; an empty exit is a value. */
export function requireDomainFields(
  name: string,
  root: Record<string, unknown>,
  provided: Record<string, unknown>,
): void {
  const node = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
  const output = node(node(root.content).outputInformation);
  const isFlag = (value: unknown) => value === 'true' || value === 'false';
  const unread = [
    ...(output.conversionExit === undefined ? ['conversionExit'] : []),
    ...['signExists', 'lowercase'].filter((field) => !isFlag(output[field])),
  ].filter((field) => provided[field] === undefined);
  if (unread.length > 0) {
    throw new Error(
      `Cannot update DOMA ${name}: SAP did not return ${unread.join(', ')}, and the update would reset it. ` +
        'Nothing was written. Change this domain in ADT or SE11.',
    );
  }
}

export interface FixedValue {
  low: string;
  high?: string;
  description?: string;
}

const keyOf = (value: FixedValue): string => JSON.stringify([value.low.trimEnd(), (value.high ?? '').trimEnd()]);

/**
 * Texts for the fixed values of the caller, which replace the stored list. A value that SAP has already and that comes
 * without a text keeps the stored one; an empty text is a deletion. `withoutText` names the new values that say nothing.
 */
export function keepFixedValueTexts(provided: FixedValue[], stored: FixedValue[]) {
  const texts = new Map(stored.map((value) => [keyOf(value), value.description ?? '']));
  const withoutText: string[] = [];
  let kept = 0;
  const values = provided.map((value) => {
    if (value.description !== undefined) return value;
    const text = texts.get(keyOf(value));
    if (text === undefined) withoutText.push(value.high ? `${value.low}-${value.high}` : value.low);
    else if (text) kept += 1;
    return { ...value, description: text ?? '' };
  });
  return { values, kept, withoutText };
}
