/** Domain attributes that ARC-1 stores back unchanged: a DOMA update replaces the whole XML. */
import type { DomainInfo } from './types.js';

type StoredAttributes = Pick<DomainInfo, 'outputStyle' | 'ampmFormat' | 'appendExists'>;

/** Attributes without a write input. A missing or unknown value stays absent: an update must not guess it. */
export function storedDomainAttributes(
  output: Record<string, unknown>,
  values: Record<string, unknown>,
): StoredAttributes {
  const flag = (value: unknown) => (value === 'true' ? true : value === 'false' ? false : undefined);
  const style = typeof output.style === 'string' && /^\d{2}$/.test(output.style) ? output.style : undefined;
  const ampmFormat = flag(output.ampmFormat);
  const appendExists = flag(values.appendExists);
  return {
    ...(style !== undefined ? { outputStyle: style } : {}),
    ...(ampmFormat !== undefined ? { ampmFormat } : {}),
    ...(appendExists !== undefined ? { appendExists } : {}),
  };
}

/**
 * SAPWrite has no input for these three attributes, and the update replaces the whole XML: write back what SAP
 * stores, or refuse. SAP_BASIS 758 and 816 return all three (probe captures); 7.50 has no domain endpoint.
 */
export function requireStoredDomainAttributes(
  name: string,
  { outputStyle, ampmFormat, appendExists }: StoredAttributes,
) {
  const unread = [
    ...(outputStyle === undefined ? ['output style'] : []),
    ...(ampmFormat === undefined ? ['AM/PM format'] : []),
    ...(appendExists === undefined ? ['append flag'] : []),
  ];
  if (unread.length > 0) {
    throw new Error(
      `Cannot update DOMA ${name}: SAP did not return its ${unread.join(', ')}, and the update would reset it. ` +
        'Nothing was written. Change this domain in ADT or SE11.',
    );
  }
  return { outputStyle, ampmFormat, appendExists };
}
