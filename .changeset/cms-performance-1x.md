---
"@adonis-agora/cms": patch
---

Performance improvements with no API or behavior changes:

- `create`/`update` reuse the document loaded inside the write transaction as the returned
  document when no relation resolution or `afterChange` hook can change it, avoiding a third
  document + child-table read (update on a 2-array + localized + drafts collection: 22 → 16 SQL
  statements).
- `find` computes the total with `count(*) over()` on the page query instead of a separate count
  (4 → 3 statements), and `find` with `draft: true` loads pending draft snapshots for the page in
  one query instead of one per document.
- Child deletion skips the id `SELECT` for leaf child tables and batches nested deletes.
- Version recording computes the next version in the `INSERT ... SELECT` on Postgres and SQLite
  (one statement fewer).
- `mediaLibraryAdapter` derives original and conversion URLs from the record it already loaded
  when the library exposes `storage`, avoiding 2+K extra media reads per upload field.
- `resolveApiToken` refreshes `last_used_at` at most once per minute per token.
- The web scheduler skips a tick if the previous one is still running.
