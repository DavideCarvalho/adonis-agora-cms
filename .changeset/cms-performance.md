---
"@adonis-agora/cms": minor
---

Performance overhaul: fewer reads/writes per operation and a faster version history.

**Breaking:**
- **Postgres fast paths**: on Postgres, documents and their child rows load in one
  `jsonb_agg` statement, and `create`/`update` write root and children in one data-modifying CTE
  (uuid ids only). SQLite and MySQL keep the portable multi-query paths.
- **Default `findByID` read cache**: raw root and child rows are cached per knex client for 5 s
  (up to 1000 documents). Writes in the same process invalidate the collection cache; other
  processes may see a stale document for up to `ttlMs`. Configure with `cache: false` or
  `cache: { ttlMs, maxEntries }`. Access rules, hidden fields, draft overlays and relations are
  still applied on every read.
- **`cms_versions.is_latest` removed**: `recordVersion` is insert-only and version queries compute
  the newest version with `max(version)` / window functions (`row_number() over`, requiring MySQL
  8.0+ / SQLite 3.25+). Existing databases can drop the column and `cms_versions_latest_idx` with
  `cms:sync --force`, or leave them in place (ignored, defaulted) until the next forced sync.
- **Web scheduler off by default**: web processes no longer poll `cms_document_schedules` every
  30 s. Set `schedulerInterval` to a number of milliseconds to keep the timer, or run
  `CmsRunDueSchedules` with durable workflows / your own cron.
- **Unique checks moved to the database**: the pre-write uniqueness `SELECT` is gone; unique-index
  violations map back to `CmsConflictError` (`"<path>" must be unique` when the index/column can be
  identified, a generic unique message otherwise).

**Performance (measured on real Postgres 16, see `bench/results.md`):**
- `create` 15 → 5 SQL statements, `update` 22 → 6, `findByID` 3 → 1 (warm 0), `find` 4 → 1,
  draft `find` 14 → 2, photo `findByID` 5 → 2 (warm 1), `resolveApiToken` ×20 40 → 20.
- Wall clock: `create` −23.9%, `update` −48.0%, `findByID` −98.0% (uncached −16.2%), `find`
  −21.1%, draft `find` −28.7%, photo `findByID` −81.0%, `resolveApiToken` −81.9%.
- Keeps the non-breaking wins: reused in-transaction document load, batched pending-draft
  overlay, `count(*) over()` page total, leaf-aware batched child deletes, single-statement
  version insert on Postgres/SQLite, media URLs derived from the loaded record, throttled
  `last_used_at` writes (once per minute) and the scheduler overlap guard.
