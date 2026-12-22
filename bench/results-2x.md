# adonis-cms performance — 2.x (next major) results (2026-12)

Baseline: `origin/master` at `c848e50`. Branch: `perf/next-major` (based on `perf/1x-2026-12`,
so the numbers include both the 1.x wins and the 2.x breaking work). Postgres fast paths only:
SQLite and MySQL keep the portable multi-query paths.

## Setup

Same harness and dataset as `bench/results-1x.md`: real Postgres 16, knex query-event counts
(including `BEGIN`/`COMMIT`), 60 articles with drafts/arrays/localized fields/unique slug, 10 with
pending drafts, and a `photos` collection with an `upload` field resolved through a real
`MediaLibrary` backed by a Postgres media store.

```sh
export BENCH_PG_URL=postgres://cms:cms@<port>/cms
pnpm --filter @adonis-agora/cms build   # in baseline and candidate worktrees

node bench/cms.mjs counts --root <baseline-worktree>
node bench/cms.mjs counts --root .

flock /tmp/perfaudit-bench.lock -c \
  'node bench/cms.mjs compare --baseline <baseline-worktree> --candidate . --rounds 7'
```

`findByID` measures the default cached read; `findByIDUncached` constructs the candidate CMS with
`cache: false` (the baseline ignores the unknown key and has no cache).

## SQL statements per operation (deterministic)

| Operation                                | Baseline | 1.x | 2.x | 2.x vs baseline |
| ---------------------------------------- | -------: | --: | --: | --------------: |
| `create`                                 |       15 |  11 |   5 |          −66.7% |
| `update`                                 |       22 |  16 |   6 |          −72.7% |
| `findByID` (cold)                        |        3 |   3 |   1 |          −66.7% |
| `findByID` (warm, cached)                |        3 |   3 |   0 |           −100% |
| `findByID` (`cache: false`)              |        3 |   3 |   1 |          −66.7% |
| `find` (limit 10)                        |        4 |   3 |   1 |          −75.0% |
| `find` draft=true (limit 10)             |       14 |   4 |   2 |          −85.7% |
| `find` draft=true (limit 1)              |        5 |   4 |   2 |          −60.0% |
| `findByID` upload + 2 conversions (cold) |        5 |   2 |   2 |          −60.0% |
| `findByID` upload + 2 conversions (warm) |        5 |   2 |   1 |          −80.0% |
| `resolveApiToken` first use              |        2 |   2 |   2 |              0% |
| `resolveApiToken` 20 sequential          |       40 |  20 |  20 |          −50.0% |

The warm photo read keeps one query for the media record (`bench_media`); the document itself
comes from cache.

## Wall clock, median [min–max] ms/op (interleaved, 7 rounds)

| Operation                         |              Baseline |                  2.x |  Delta |
| --------------------------------- | --------------------: | -------------------: | -----: |
| `create`                          |  7.861 [6.907–11.198] |  5.980 [4.542–8.152] | −23.9% |
| `update`                          | 11.498 [8.008–27.193] | 5.976 [5.573–12.154] | −48.0% |
| `findByID` (default cache)        |   1.068 [0.700–2.155] |  0.021 [0.013–0.089] | −98.0% |
| `findByID` (`cache: false`)       |   0.720 [0.551–1.036] |  0.604 [0.417–0.753] | −16.2% |
| `find` limit 10                   |   1.814 [1.221–4.597] |  1.430 [1.095–1.694] | −21.1% |
| `find` draft=true limit 10        |   4.327 [3.196–8.451] |  3.086 [2.682–4.816] | −28.7% |
| `findByID` upload + 2 conversions |   1.789 [0.908–2.906] |  0.340 [0.246–0.573] | −81.0% |
| `resolveApiToken`                 |   2.686 [2.188–4.743] |  0.487 [0.251–0.751] | −81.9% |

## 2.x optimizations (breaking or behavioral)

- **Postgres JSON-aggregated document loads** (`repository/fast_path.ts`, `repository/document.ts`):
  `find`/`findByID` load the root row and every child table in one statement using
  `jsonb_agg(to_jsonb(...))`, and the write path loads the document the same way.
  `findByID` 3 → 1, `find` 3 → 1, `findDraft` 4 → 2.
- **Postgres single-statement CTE writes** (`repository/fast_path.ts`, `repository/crud.ts`):
  `create` and `update` insert/update the root and replace child rows in one data-modifying CTE
  (uuid ids only); the follow-up read is the same JSON query. `create` 11 → 5, `update` 16 → 6.
- **Default read cache for `findByID`** (`repository/cache.ts`, `repository/document.ts`):
  caches the raw root + child rows per knex client, cloned on read and write, with
  `cache: false` or `cache: { ttlMs?, maxEntries? }` (defaults 5000 ms / 1000 entries). Writes in
  the same process invalidate the collection cache; other processes see changes after `ttlMs`.
  Access filters, hidden fields, draft overlays and relations are still applied on every read.
  Warm `findByID`: 1 → 0 SQL; `findByID` wall clock −98%.
- **`cms_versions.is_latest` removed** (`versions/store.ts`, `db/system_tables.ts`):
  `recordVersion` is insert-only (no `UPDATE ... SET is_latest = false`); list/get queries compute
  the newest version with `max(version)` / `row_number() over (partition by document_id ...)`, and
  the pending-draft overlay uses one window query instead of joining on `is_latest`.
- **Unique checks moved to the database** (`repository/crud.ts`): the pre-write `SELECT` per
  unique field is gone; unique-index violations (pg `23505`, MySQL `1062`/`ER_DUP_ENTRY`, SQLite
  `UNIQUE constraint failed`) are mapped back to `CmsConflictError` with the same
  `"<path>" must be unique` message when the index/column can be identified.
- **Web scheduler off by default** (`providers/cms_provider.ts`): `schedulerInterval` must be a
  number to start polling; unset/`false` leaves the web process idle. Pair with durable
  `CmsRunDueSchedules` (recommended) or set `schedulerInterval: 30_000` explicitly.

## Migration notes

- **Versions table**: `cms_versions.is_latest` and `cms_versions_latest_idx` are no longer in the
  schema. `cms:sync` will plan dropping them (destructive) — review with `cms:diff` and apply with
  `cms:sync --force`. Leaving the old column/index in place also works: the new code ignores them
  and inserts get the column default, but the schema diff will keep reporting the drop until
  applied.
- **Window functions**: version listing and the pending-draft overlay use window functions
  (`row_number() over`), so MySQL 8.0+ / SQLite 3.25+ / any supported Postgres are required.
- **Cache**: default on for `findByID` with a 5 s cross-process staleness window. Set
  `cache: false` to restore 1.x behavior, or tune `cache: { ttlMs, maxEntries }`. Invalid config
  (negative/non-finite values) fails at config validation.
- **Scheduler**: web processes no longer poll every 30 s unless `schedulerInterval` is a number;
  use `CmsRunDueSchedules` with durable workflows or set the interval explicitly.
- **Unique errors**: still `CmsConflictError` with `"<path>" must be unique` for known unique
  columns; violations of unique indexes the CMS cannot map fall back to a generic unique message.
- Postgres-only fast paths are gated on `engine === 'pg'`; SQLite/MySQL keep the portable path.
- No changeset on this branch (breaking track; version bump handled at release time).
