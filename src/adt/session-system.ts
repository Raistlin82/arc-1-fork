/** The SAP system a session was opened on, as SAP itself says it. */
export interface SessionSystem {
  sid: string;
  client: string;
}

// SAP names its session cookie after the system and the client that opened the session.
const SESSION_COOKIE = /^SAP_SESSIONID_([A-Z][A-Z0-9]{2})_(\d{3})$/;

/**
 * SID and client from the names of the cookies SAP set, or undefined when SAP set none or when they disagree:
 * a caller that compares identities must treat "not known" as "not the same". Cookie values are never read.
 */
export function sessionSystemOf(cookieNames: Iterable<string>): SessionSystem | undefined {
  const found = new Map<string, SessionSystem>();
  for (const name of cookieNames) {
    const match = SESSION_COOKIE.exec(name);
    if (match) found.set(name, { sid: match[1], client: match[2] });
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}
