/**
 * `ARC1_EXPECTED_SPACE_ID`: the Cloud Foundry space (its GUID) this configuration was written for. Every ARC-1 is the same MTA,
 * so the extension descriptor of one landscape loaded for another is a valid deployment: a server meant to read a production
 * system would start with the write permissions of the development one. Such a server does not start.
 */
export function assertExpectedSpace(env: NodeJS.ProcessEnv = process.env): void {
  const expected = env.ARC1_EXPECTED_SPACE_ID?.trim().toLowerCase();
  if (!expected) return;
  let space: { space_id?: unknown; space_name?: unknown } = {};
  try {
    space = JSON.parse(env.VCAP_APPLICATION ?? '{}') ?? {};
  } catch {
    // not readable is not the expected space: refused below
  }
  if (typeof space.space_id === 'string' && space.space_id.toLowerCase() === expected) return;
  throw new Error(
    `This configuration was written for another Cloud Foundry space: ARC1_EXPECTED_SPACE_ID is ${expected}, this app runs in ` +
      `${space.space_id ?? 'an unknown space'}${space.space_name ? ` (${space.space_name})` : ''}. ` +
      'The MTA extension descriptor of another ARC-1 was probably loaded on this transport node: load the one of this space and deploy again.',
  );
}
