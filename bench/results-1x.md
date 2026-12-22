# adonis-cms performance — 1.x results (2026-12)

Baseline: `origin/master` at `c848e50` (built in a separate worktree). Branch: `perf/1x-2026-12`.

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
(`files` only ships `dist/`).

## SQL statements per operation (deterministic)

| Operation                                      | Baseline | Branch |  Delta |
| ---------------------------------------------- | -------: | -----: | -----: |
| `update` (2 arrays + localized + drafts)       |       22 |     16 | −27.3% |
| `create` (same collection)                     |       15 |     11 | −26.7% |
| `findByID`                                     |        3 |      3 |     0% |
| `find` (limit 10)                              |        4 |      3 | −25.0% |
| `find` draft=true (limit 10, all 10 pending)   |       14 |      4 | −71.4% |
| `find` draft=true (limit 1)                    |        5 |      4 | −20.0% |
| `findByID` with 1 upload field + 2 conversions |        5 |      2 | −60.0% |
| `resolveApiToken` first use                    |        2 |      2 |     0% |
| `resolveApiToken` 20 sequential requests       |       40 |     20 | −50.0% |

## Wall clock, median [min–max] ms/op (interleaved, 7 rounds)

| Operation                         |              Baseline |               Branch |                         Delta |
| --------------------------------- | --------------------: | -------------------: | ----------------------------: |
| `update`                          | 12.354 [9.960–17.989] | 7.995 [7.013–10.480] |                        −35.3% |
| `findByID`                        |   0.744 [0.482–1.158] |  0.825 [0.421–1.087] | +11.0% (noise; identical SQL) |
| `find` limit 10                   |   1.192 [0.895–1.534] |  1.111 [0.778–1.524] |                         −6.8% |
| `find` draft=true limit 10        |   3.802 [2.827–4.093] |  1.558 [1.232–2.111] |                        −59.0% |
| `findByID` upload + 2 conversions |   1.417 [0.979–2.473] |  0.926 [0.324–1.505] |                        −34.7% |
| `resolveApiToken`                 |   2.315 [1.704–2.512] |  0.227 [0.161–0.687] |                        −90.2% |

## Optimizations

- **Reuse the in-transaction load as the returned document** (`repository/crud.ts`): `create` and
  `update` loaded the whole document three times (merge base, hooks/version snapshot, final read).
  The third load is skipped when a fresh read would be identical: `depth: 0`, or no
  relation/upload/join fields and no `afterChange` hook. Hidden fields and the pending-draft overlay
  are still applied to a clone before returning. `update` 22 → 16, `create` 15 → 11.
- **Batch pending-draft overlay** (`versions/store.ts`, `repository/crud.ts`): `find` with
  `draft: true` queried `latestDraftSnapshot` once per document (N+1). One `IN` query now loads all
  pending snapshots for the page. `findDraft` 14 → 4.
- **Single-query page + total** (`repository/crud.ts`): `find` uses `count(*) over()` on the page
  query instead of a separate `count(*)`; an out-of-range page falls back to `count(*)` because
  there is no row to carry the total. `find` 4 → 3.
- **Leaf-aware, batched child deletion** (`repository/crud.ts`): `deleteDescendants` no longer
  `SELECT`s child ids for leaf child tables and deletes nested descendants with one `IN` delete per
  level instead of one delete per parent row. `update`/`delete` save 2 statements on the benchmark
  collection.
- **Single-round-trip version insert** (`versions/store.ts`): on Postgres and SQLite the next
  version is computed inside `INSERT ... SELECT` with `RETURNING` (MySQL keeps the two-step path).
  Saves one statement per create/update; `recordVersion` still returns the new version number.
- **Media URLs from the loaded record** (`integrations/media.ts`): `mediaLibraryAdapter` read the
  record with `find()` and then `library.url()` re-read it for the original and every conversion.
  When the library exposes `storage` (real `@adonis-agora/media`), URLs are built from the record
  already fetched: 1 statement per asset instead of 2+K. Libraries without `storage` keep calling
  `url()` unchanged.
- **Throttle `last_used_at` writes** (`auth/api_tokens.ts`): a token's `last_used_at` is updated at
  most once per 60 s (or on clock skew/invalid value); `resolveApiToken` still returns the stored
  row's `lastUsedAt` as before. Steady-state token auth: 2 → 1 statement per request.
- **Scheduler overlap guard** (`providers/cms_provider.ts`): a tick already running skips the next
  interval instead of overlapping `runDueSchedules()`. Scheduling semantics and interval unchanged.

## Deliberately not changed on 1.x

- Scheduler still polls every `schedulerInterval` (30 s) in every web process by default; changing
  that default (or single-runner leadership) is a 2.x breaking change.
- `update` still checks slug uniqueness and still re-reads the merge base (needed for partial
  updates, `previousData` and access rules), and keeps `BEGIN`/`COMMIT` atomicity.
- Child rows are still deleted and re-inserted on update (reusing child ids would change observable
  ids).
- `findByID` remains root + one query per child table; collapsing it needs engine-specific JSON
  aggregation (2.x candidate).
- No read cache on 1.x (invalidation and staleness are behavioral changes; 2.x candidate).
