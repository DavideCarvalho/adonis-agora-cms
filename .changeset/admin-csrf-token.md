---
"@adonis-agora/cms-admin": patch
---

The panel now sends `x-xsrf-token`, so saves land in an app that runs `@adonisjs/shield`.

Shield rejects a state-changing request that carries only cookies, and it answers with a redirect.
A browser `fetch` follows that redirect and hands back a 200 with an HTML body, so the client read
`null`, treated it as success, and the document was never written — silently. Every app with the
default Adonis stack hit this: the panel loaded, listed documents and saved nothing.

The bundle reads the app's own `XSRF-TOKEN` cookie (Shield sets it, unencrypted for exactly this)
and echoes it in the header Shield checks. No config on the app side; with CSRF disabled the header
is ignored. `docs/admin.mdx` says what a config with `enableXsrfCookie: false` needs instead.
