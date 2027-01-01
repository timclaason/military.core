/** The session cookie holds a random ID; the database holds only its hash (see sessions in @military/core). */
export const SESSION_COOKIE = '__Host-military-session';
export const SIGN_IN_COOKIE = '__Host-military-signin';

/** Reads one cookie from a request's Cookie header. */
export function cookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** A host-only cookie the page's scripts cannot read. `maxAge` 0 deletes it. */
export const setCookie = (name: string, value: string, maxAge?: number) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;
