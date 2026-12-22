# adonis-cms performance — results (2026-12)

Baseline: `origin/master` at `c848e50` (built in a separate worktree). Branch:
`perf/1x-2026-12`. The branch carries both the non-breaking wins and the breaking changes agreed
for the current 0.x line (released as a minor); the table shows the intermediate non-breaking
stage and the combined branch. Postgres fast paths only: SQLite and MySQL keep the portable
multi-query paths.

## Setup

Real Postgres 16 (`postgres:16-alpine`), knex from `packages/adonis`, query counts via knex's
`query` event (every statement, including `BEGIN`/`COMMIT`). Collection under test has drafts on,
two array fields (`tags`, `sections`), one localized field (`body`) and a unique `slug`; a second
collection has one `upload` field resolved through a real `MediaLibrary` backed by a Postgres media
store (records with two generated conversions). 60 articles seeded, 10 with pending draft versions.

```sh
docker run -d --rm --name perf-cms-pg -e POSTGRES_USER=cms -e POSTGRES_PASSWORD=cms \
  -e POSTGRES_DB=cms -p 127.0.0.1:0:5432 postgres:16-alpine
export BENCH_PG_URL=postgres://cms:cms@<mapped-port>/cms

# deterministic SQL statement counts
node bench/cms.mjs counts --root <baseline-worktree>
node bench/cms.mjs counts --root .

# interleaved wall clock (7 rounds, alternating order)
flock /tmp/perfaudit-bench.lock -c \
  'node bench/cms.mjs compare --baseline <baseline-worktree> --candidate . --rounds 7'
```

Both roots must be built (`pnpm build`). `bench/cms.mjs` is excluded from the published package
(`files` only ships `dist/`). `findByID` measures the default cached read; `findByIDUncached`
constructs the CMS with `cache: false` (the baseline ignores the unknown key and has no cache).

## SQL statements per operation (deterministic)

| Operation                                | Baseline | Non-breaking stage | Combined | Combined vs baseline |
| ---------------------------------------- | -------: | -----------------: | -------: | -------------------: |
| `create`                                 |       15 |                 11 |        5 |               −66.7% |
| `update`                                 |       22 |                 16 |        6 |               −72.7% |
| `findByID` (cold)                        |        3 |                  3 |        1 |               −66.7% |
| `findByID` (warm, cached)                |        3 |                  3 |        0 |              −100.0% |
| `findByID` (`cache: false`)              |        3 |                  3 |        1 |               −66.7% |
| `find` (limit 10)                        |        4 |                  3 |        1 |               −75.0% |
| `find` draft=true (limit 10)             |       14 |                  4 |        2 |               −85.7% |
| `find` draft=true (limit 1)              |        5 |                  4 |        2 |               −60.0% |
| `findByID` upload + 2 conversions (cold) |        5 |                  2 |        2 |               −60.0% |
| `findByID` upload + 2 conversions (warm) |        5 |                  2 |        1 |               −80.0% |
| `resolveApiToken` first use              |        2 |                  2 |        2 |                   0% |
| `resolveApiToken` 20 sequential          |       40 |                 20 |       20 |               −50.0% |

The warm photo read keeps one query for the media record (`bench_media`); the document itself
comes from cache.

## Wall clock, median [min–max] ms/op (interleaved, 7 rounds)

| Operation                         | Baseline              | Combined             | Delta  |
| --------------------------------- | --------------------- | -------------------- | ------ |
| `create`                          | 7.861 [6.907–11.198]  | 5.980 [4.542–8.152]  | −23.9% |
| `update`                          | 11.498 [8.008–27.193] | 5.976 [5.573–12.154] | −48.0% |
| `findByID` (default cache)        | 1.068 [0.700–2.155]   | 0.021 [0.013–0.089]  | −98.0% |
| `findByID` (`cache: false`)       | 0.720 [0.551–1.036]   | 0.604 [0.417–0.753]  | −16.2% |
| `find` limit 10                   | 1.814 [1.221–4.597]   | 1.430 [1.095–1.694]  | −21.1% |
| `find` draft=true limit 10        | 4.327 [3.196–8.451]   | 3.086 [2.682–4.816]  | −28.7% |
| `findByID` upload + 2 conversions | 1.789 [0.908–2.906]   | 0.340 [0.246–0.573]  | −81.0% |
| `resolveApiToken`                 | 2.686 [2.188–4.743]   | 0.487 [0.251–0.751]  | −81.9% |

## Optimizations

Non-breaking:

- **Reuse the in-transaction load as the returned document** (`repository/crud.ts`): `create` and
  `update` skip the third whole-document read when a fresh read would be identical (`depth: 0`, or
  no relation/upload/join fields and no `afterChange` hook). Hidden fields and the pending-draft
  overlay are still applied to a clone before returning.
- **Batch pending-draft overlay** (`versions/store.ts`, `repository/crud.ts`): a draft list loads
  pending snapshots for the page in one query instead of N+1, and the combined version uses one
  window query (`row_number() over (partition by document_id ...)`) instead of joining on
  `is_latest`.
- **Single-query page + total** (`repository/crud.ts`): `find` uses `count(*) over()` on the page
  query instead of a separate `count(*)`; an out-of-range page falls back to `count(*)`.
- **Leaf-aware, batched child deletion** (`repository/crud.ts`): leaf child tables no longer
  `SELECT` ids before delete; nested descendants use one `IN` delete per level.
- **Single-round-trip version insert** (`versions/store.ts`): Postgres and SQLite compute the next
  version inside `INSERT ... SELECT ... RETURNING version`; MySQL keeps the two-step path.
- **Media URLs from the loaded record** (`integrations/media.ts`): when the library exposes
  `storage` (real `@adonis-agora/media`), URLs are built from the record already fetched
  (2+K selects → 1 per asset); other libraries keep calling `url()`.
- **Throttle `last_used_at`** (`auth/api_tokens.ts`): refresh at most once per 60 s per token (and
  on clock skew). Steady-state token auth: 2 → 1 statement per request.
- **Scheduler overlap guard** (`providers/cms_provider.ts`): a tick already running skips the next
  interval instead of overlapping `runDueSchedules()`.

Breaking / behavioral (combined branch):

- **Postgres JSON-aggregated document loads** (`repository/fast_path.ts`, `repository/document.ts`):
  `find`/`findByID` load the root row and every child table in one statement using
  `jsonb_agg(to_jsonb(...))`, and the write path loads the document the same way. `findByID`
  3 → 1, `find` 3 → 1, draft `find` 4 → 2.
- **Postgres single-statement CTE writes** (`repository/fast_path.ts`, `repository/crud.ts`):
  `create` and `update` insert/update the root and replace child rows in one data-modifying CTE
  (uuid ids only); the follow-up read is the same JSON query. `create` 11 → 5, `update` 16 → 6.
- **Default read cache for `findByID`** (`repository/cache.ts`, `repository/document.ts`): caches
  raw root + child rows per knex client, cloned on read and write, with `cache: false` or
  `cache: { ttlMs?, maxEntries? }` (defaults 5000 ms / 1000 entries). Writes in the same process
  invalidate the collection cache; other processes see changes after `ttlMs`. Access filters,
  hidden fields, draft overlays and relations are still applied on every read. Warm `findByID`:
  1 → 0 SQL; wall clock −98%.
- **`cms_versions.is_latest` removed** (`versions/store.ts`, `db/system_tables.ts`):
  `recordVersion` is insert-only (no `UPDATE ... SET is_latest = false`); list/get queries compute
  the newest version with `max(version)` / `row_number() over (...)`.
- **Unique checks moved to the database** (`repository/crud.ts`): the pre-write `SELECT` per unique
  field is gone; unique-index violations (pg `23505`, MySQL `1062`/`ER_DUP_ENTRY`, SQLite
  `UNIQUE constraint failed`) map back to `CmsConflictError` with the same
  `"<path>" must be unique` message when the index/column can be identified.
- **Web scheduler off by default** (`providers/cms_provider.ts`): `schedulerInterval` must be a
  number to start polling; unset/`false` leaves the web process idle. Use durable
  `CmsRunDueSchedules` (recommended) or set `schedulerInterval: 30_000` explicitly.

## Breaking changes and migration notes

- **Versions table**: `cms_versions.is_latest` and `cms_versions_latest_idx` are no longer in the
  schema. `cms:sync` will plan dropping them (destructive) — review with `cms:diff` and apply with
  `cms:sync --force`. Leaving the old column/index in place also works: the new code ignores them
  and inserts get the column default, but the schema diff keeps reporting the drop until applied.
- **Window functions**: version listing and the pending-draft overlay use `row_number() over`, so
  MySQL 8.0+ / SQLite 3.25+ / any supported Postgres are required.
- **Cache**: default on for `findByID` with a 5 s cross-process staleness window. Set
  `cache: false` to restore the previous behavior, or tune `cache: { ttlMs, maxEntries }`. Invalid
  config (negative/non-finite values) fails at config validation.
- **Scheduler**: web processes no longer poll every 30 s unless `schedulerInterval` is a number;
  use `CmsRunDueSchedules` with durable workflows or set the interval explicitly.
- **Unique errors**: still `CmsConflictError` with `"<path>" must be unique` for known unique
  columns; violations of unique indexes the CMS cannot map fall back to a generic unique message.
- Postgres-only fast paths are gated on `engine === 'pg'`; SQLite/MySQL keep the portable path.

## Deliberately not changed

- No JSON-aggregated loads or CTE writes on MySQL/SQLite (portable multi-query paths kept).
- No cross-process cache invalidation (e.g. Redis pub/sub); staleness is bounded by `ttlMs`.
- Child rows are still replaced on update (reusing child ids would change observable ids).
- `update` still re-reads the merge base (needed for partial updates, `previousData` and access
  rules) and keeps `BEGIN`/`COMMIT` atomicity.
