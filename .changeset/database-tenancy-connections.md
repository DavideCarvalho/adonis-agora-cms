---
"@adonis-agora/cms": minor
---

Database tenancy now isolates. `tenancy: { strategy: 'database', connection }` declared the
strategy, validated the resolver and compiled a tenant-free schema — but nothing ever called
`connection(tenant)`: the provider kept the default connection for every request, so tenants shared
one database with no `_tenant_id` column to filter on. The config promised isolation it did not
provide.

`createCms` gains `resolveClient?: (tenant) => CmsKnex`, and the db store resolves its connection
per scope, so `forTenant(t)` — the entry point the REST routes, the dev tools and the CLI all use —
answers on `connection(t)`. A null tenant keeps the default `client`. `repoContext()` follows the
scope it is asked from.

The provider wires this itself when the strategy is `database`, so an existing config becomes
isolated without changes. Two things to check before deploying:

- Each tenant database needs the schema: `node ace cms:sync --connection tenant_<name>`, once per
  tenant, in addition to the default connection.
- Every connection must be the same engine; the engine is detected per connection for quoting, but
  the schema spec is compiled once from the boot connection.

`row` tenancy is untouched: `_tenant_id`, `overrideAccess` still never crossing a tenant, and the
`_tenant_id is null` shared space when `required: false`.

See `docs/local-api.mdx` (Tenancy → Database tenancy) and `docs/deploy.mdx`.
