---
"@adonis-agora/cms": minor
"@adonis-agora/cms-admin": minor
---

The panel takes the shared Agora console `authorize` contract, and authkit identities resolve as principals.

`admin.authorize` accepts the inline-function / authorizer-class / lazy-import contract every Agora console takes, copied into `src/console/authorize.ts` (`normalizeConsoleAuthorizeResult`, `resolveConsoleAuthorize`, `authorizeByToken`, `anyAuthorize`). It gates the panel page and the console endpoints and fails closed; `@adonis-agora/authkit-client`'s `authkitDashboardAuthorize` and `@adonis-agora/authz`'s `authorizeByRoles` fit as-is. Omitted, the historical default stands (open outside production; a signed-in reader in production), and the readable-check still applies afterwards.

The admin provider now asks the console gate before serving the shell page: a same-origin `redirectTo` answers `302`, `unauthenticated` answers `401`, anything else `403` — static assets stay public, the REST access rules govern the data. An off-origin redirect is refused and denied.

`auth.authkit()` now resolves the authkit-client session identity itself (`ctx.authkit.getIdentity()` on 1.x, the authenticator on `ctx.auth` on 0.x), mapping `sub`/email/profile/`globalRoles` onto the principal `requiresRole` and `access.authz` read (`userFromAuthkitIdentity`), falling back to an `@adonisjs/auth` guard. `auth.custom(resolveUser)` is the factory for your own authentication behind the same port a plain `{ resolveUser }` object already satisfied.

See `docs/admin.mdx` (Who may open the panel) and `docs/access.mdx` (Who is asking).
