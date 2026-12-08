---
"@adonis-agora/cms": minor
"@adonis-agora/cms-react": minor
"@adonis-agora/cms-admin": minor
---

`storage: 'files'` — content as Markdown in the repository, with no database.

The same config now drives either store. `files` writes one file per document
(`content/<collection>/<id>.md`): every field in the YAML frontmatter, the `markdown` field in the
body, globals under `content/_globals/`, soft-deleted documents under `content/_trash/`. The file
name is the document id, taken from the `slug` field, then `admin.useAsTitle`, then `title`/`name`.
Lucid is not required in this mode: the provider boots without a database and skips schema sync.

The store is a new seam (`src/storage`) behind the Local API, so `access`, hooks, validation, REST
and the admin panel are shared code, not a second implementation — the `db` path is the same free
functions it always called. Two behaviors follow from the storage: `versions()` and `version()` read
git (the file's log and the file at a commit), and `password` fields, tenancy, scheduled publishing
and the built-in login are refused at boot because they have no honest file equivalent.

Also new: `fields.markdown()` and `collection(slug, { storage: { bodyField } })`; `cms:status`
reports the content root and document counts in either mode, and the database-only commands
(`cms:sync`, `cms:diff`, `cms:generate`, `cms:partitions`) explain themselves instead of failing.

See `docs/files.mdx`.
