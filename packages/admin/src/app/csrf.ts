/**
 * The `x-xsrf-token` header, when the app mounting the panel set the `XSRF-TOKEN` cookie.
 *
 * AdonisJS Shield guards state-changing requests by default: it reads the token from the `_csrf`
 * field, the `x-csrf-token` header, or the `x-xsrf-token` header holding the cookie value
 * verbatim. A panel that only sends cookies has its writes answered with a redirect, which a
 * browser `fetch` follows — the save looks fine and the document is never written.
 *
 * The cookie reader is a parameter to keep this testable outside a document.
 *
 * An unreadable jar is not an error: a panel embedded in a sandboxed document (no
 * `allow-same-origin`) throws a `SecurityError` on `document.cookie`, and failing every
 * request over a missing CSRF header would take the whole list down with it. No cookie, no
 * header — Shield answers writes its own way, and reads never needed the header.
 */
export function csrfHeaders(
  readCookie: () => string = () => document.cookie,
): Record<string, string> {
  let jar: string;
  try {
    jar = readCookie();
  } catch {
    return {};
  }
  const token = jar
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('XSRF-TOKEN='))
    ?.slice('XSRF-TOKEN='.length);

  return token ? { 'x-xsrf-token': token } : {};
}
