/** Data element fields that a full-XML update must have read before it writes them back. */

/** XML element → SAPWrite inputs that replace it. All 7.50, 758 and 816 captures send every element. */
const FIELDS: Record<string, readonly string[]> = {
  typeKind: ['typeKind'],
  typeName: ['typeName', 'domainName'],
  dataType: ['dataType'],
  dataTypeLength: ['length'],
  dataTypeDecimals: ['decimals'],
  shortFieldLabel: ['shortLabel'],
  shortFieldLength: ['shortLength'],
  mediumFieldLabel: ['mediumLabel'],
  mediumFieldLength: ['mediumLength'],
  longFieldLabel: ['longLabel'],
  longFieldLength: ['longLength'],
  headingFieldLabel: ['headingLabel'],
  headingFieldLength: ['headingLength'],
  searchHelp: ['searchHelp'],
  searchHelpParameter: ['searchHelpParameter'],
  setGetParameter: ['setGetParameter'],
  defaultComponentName: ['defaultComponentName'],
};
const FLAGS: Record<string, readonly string[]> = {
  deactivateInputHistory: ['deactivateInputHistory'],
  changeDocument: ['changeDocument'],
  leftToRightDirection: [],
  deactivateBIDIFiltering: [],
};

/** Refuse when SAP did not send a field that the caller did not give either: its default would erase the stored value. */
export function requireDataElementFields(
  name: string,
  root: Record<string, unknown>,
  provided: Record<string, unknown>,
): void {
  const element = root.dataElement;
  const stored = element && typeof element === 'object' ? (element as Record<string, unknown>) : {};
  const given = (inputs: readonly string[]) => inputs.some((input) => provided[input] !== undefined);
  const unread = [
    // An empty element is an empty value; only a missing one is unknown.
    ...Object.entries(FIELDS).filter(([field, inputs]) => stored[field] === undefined && !given(inputs)),
    ...Object.entries(FLAGS).filter(
      ([field, inputs]) => !/^(?:true|false)$/i.test(String(stored[field] ?? '')) && !given(inputs),
    ),
  ].map(([field]) => field);
  if (unread.length > 0) {
    throw new Error(
      `Cannot update DTEL ${name}: SAP did not return ${unread.join(', ')}, and the update would reset it. ` +
        'Nothing was written. Change this data element in ADT or SE11.',
    );
  }
}
