# @adonis-agora/cms-react

## 0.6.1

### Patch Changes

- [#46](https://github.com/DavideCarvalho/adonis-agora-cms/pull/46) [`899421c`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/899421c41e205bcfdd3835c98529a48862f7ec13) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Update runtime dependencies: `@tanstack/react-query` 5.109, `@base-ui/react` 1.10, Tiptap 3.35.3 and `lucide-react` 1.96.

## 0.6.0

### Minor Changes

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`a651562`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/a6515627a3bcb1d0d5da67dff9e0fadcc6da1f38) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The files store guards references, caches reads, and the palette is always fresh — and searchable.

  Deleting or renaming a referenced document in the `files` store used to remove/rename the file and silently break every `relation`/`upload` pointing at it (a renamed slug is a new id here, since the file name is the id). Both now refuse with a `CmsConflictError` naming the referrers and their field paths — including references nested in blocks, arrays and groups — and `{ force: true }` remains the explicit override. Self-references never block.

  File reads are cached by path + mtime + size (raw text and decoded documents, cloned on the way out), so repeated finds no longer re-read and re-parse the whole collection; writes invalidate their entry and outside edits are picked up when mtime/size changes.

  In the panel, the block palette refetches on every editor mount (`staleTime: 0`) so a component created elsewhere appears immediately, and gains a filter input once there are enough entries to need one; filtering searches server-side on the target collection's title field (first 200 matches), so a long component list is no longer capped by the first fetched page. The dashboard's recent list also takes the full row when no extension widgets are registered.

  Security: `GET /collections/:slug/:id/preview-token` used to sign a preview token for any id without checking access, so anyone able to reach the endpoint could mint a pass to a draft by guessing its slug. Minting now requires reading the document (draft included); unknown or unreadable ids answer 404.

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`7a00c9d`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/7a00c9d57cb5b22a044e5d3a8d38d83e838493ab) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `storage: 'files'` — content as Markdown in the repository, with no database.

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

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`42fc20c`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/42fc20cf562b7952f1fc95e3929dd9cadfabd5f3) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The visual editor selects blocks nested inside blocks.

  `fields.blocks` could already sit inside another block's fields, and the document walker
  (`getByPath`) already understood `layout[0].itens[1].numeros[0].valor` — but selection did not.
  `selectFromPath` took the **first** index in the path, so a canvas click anywhere inside the hero
  opened the hero itself, and the inspector then listed the hero's fields instead of the piece that
  was clicked. Building a page out of blocks you can click into was impossible.

  Selection now walks the path from the deepest index outwards and takes the first candidate that
  resolves to a blocks field (`templates/blocks-path.ts`, `blocksAtPath`). For
  `layout[0].itens[3].numeros[0].valor` that is `layout[0].itens` row 3 — the `numeros` block —
  because `...itens[3]` is the block that owns the array. The outline keeps listing the page's top
  level, a nested selection keeps its section lit, and "Add a block" writes into the block you are
  editing (the page layout when nothing is selected).

  The resolver lives in `templates/blocks-path.ts` and is covered by `test/blocks-path.spec.ts`.

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`9609565`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/96095654a3a01deb9ab6ecbb890dbd63ca25b392) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The palette lists a reference block's documents by name.

  A block whose only field is a relation — a saved component, for instance — becomes one palette entry
  per document, labelled with the document's title. Adding "Cartão de destaque" writes
  `{ type: 'componente', referencia: '<id>' }` straight away, instead of inserting an empty block and
  then asking for the document inside it. The in-page "+" menu and a palette drag carry the same
  pre-filled values.

  A collection with nothing saved yet keeps the block's own entry, so the picker inside the row is
  still reachable; while the list loads the palette waits rather than showing a name that is about to
  change. The outline summary also uses the referenced document's name instead of its id.

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`847e425`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/847e42575e71c8a54edf80dd3d1fc1c56b4720d0) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Dragging a block in the preview swaps it in place, while you drag.

  On a page that renders itself (React, Vue — anything the bridge detects as owning its DOM) the
  canvas never moved a block until you released: the whole reorder happened on `pointerup`, so the
  drag felt blind. The bridge now counts how many siblings ended above the pointer on every move and
  asks the admin for that index, so the page repaints with the new order as the pointer crosses each
  block. Static pages keep the old behaviour — the iframe reshuffles the node itself on drop.

  The outline rows and the array/block cards in the inspector also keep their sortable transition
  after a drop (`useSortable({ transition })`), so they slide instead of snapping.

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`d60a979`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/d60a979f810c677f5b5d7a27b56bfbc0454d8910) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The preview keeps the block toolbar on the block you clicked.

  The drag / edit / delete bar lived under the pointer: `mousemove` moved it to whatever block was
  hovered and leaving the document hid it. Reaching a button meant travelling off the block, at
  which point the bar vanished — the only way to hit one was to aim at a control that disappeared
  while you moved towards it.

  Clicking a block now pins the bar to it. Hover no longer relocates a pinned bar, leaving the frame
  does not hide it, and scrolling keeps it on the block. Clicking outside every block, pressing
  Escape inside the preview, deleting the block, or losing it to a re-render releases the pin. The
  selected block keeps its outline while pinned and loses it on release.

  `docs/admin.mdx` documents the interaction next to nested blocks.

### Patch Changes

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`b9122c0`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/b9122c0913b3d368f3b269ea7b65d1347693023a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - `cms:eject-admin`: people can now bring their own front-end for the panel.

  The command copies the admin and cms-react sources into `resources/js/admin/` in the app (entry, Vite config using the new `cmsAdmin()` plugin from `@adonis-agora/cms-admin/vite`, index.html and a README with the build dependencies), skipping existing files unless `--force`. The admin provider detects the ejected project: it serves the project's `dist/` build in production and mounts its Vite dev server in middleware mode under `admin.path` in development (Fast Refresh), falling back to the embedded bundle whenever the ejected project or its build is absent. The panel's mount wiring moved to `mountCmsAdmin()` so an ejected entry is a one-liner.

  Both source trees now ship in their packages (`src/` in `files`) so the command can copy them from an installed package. Docs gain a "Bring your own front" section covering ejection and building a bespoke UI on the schema endpoint, the REST `AdminClient`, or the Local API.

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`31a07f5`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/31a07f5b26bd10eb7f774b5b1a66b0d5d6448955) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Reorder blocks and array rows with the keyboard, and keep a reference block in the palette when its list fails to load.

  The outline and the structured row builders only had a pointer sensor, so reordering was unreachable without a mouse (the row builders had arrow buttons; the outline had neither). Both now register dnd-kit's `KeyboardSensor` with `sortableKeyboardCoordinates`: focus a drag handle, press Space to lift, arrows to move, Space to drop.

  Separately, `usePalette` treated a failed document list like a loading one (`data` is undefined either way), so a reference block simply disappeared from the palette with no way to add it. An error now reads as an empty list, which keeps the block's own entry with the picker inside the row.

  `documentLabel` also falls back to a `nome` field, between `name` and `label`.

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`ee77886`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/ee77886d89ae1547aee56b07edd6b32bd6e65ad9) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The outline says what a rich text block, or a block that holds blocks, contains.

  `rowSummary` only read string values, so a block whose first field was `richText` showed an empty
  line in "On this page" — the document is `{ tiptap: … }`, an object. It also stopped at `blocks`
  fields. It now walks the editor document for its text, and when the row holds blocks it asks the
  first child that has text, so a section built out of sub-blocks gets a real title in the outline.

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`ae5eaca`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/ae5eacaf535a7b78f39f5f81ea00080dd209f9b8) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - The visual editor no longer crashes with "Invalid base URL" in a sandboxed panel.

  `LivePreview` built its `postMessage` target with `new URL(url, window.location.origin)`. A document embedded without `allow-same-origin` reports an opaque origin (`location.origin === 'null'`), so the constructor threw and the page under edit failed to render at all. `previewOriginFor` resolves against the real `href` instead, then the URL alone, and posts to `'*'` when the target is opaque (which matches no specific origin).

- [#43](https://github.com/DavideCarvalho/adonis-agora-cms/pull/43) [`48b0ae1`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/48b0ae10c358f75f869ad01f0493d1bd1ed6849e) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A panel embedded in a sandboxed document no longer fails its list over `document.cookie`.

  `csrfHeaders()` ran on every API request and read `document.cookie` unguarded: inside a sandboxed document without `allow-same-origin` that throws a `SecurityError`, so every query failed and the list page answered "failed to load" — over a header reads never needed. An unreadable jar now sends no header.

  The same best-effort treatment covers the other two unguarded writes: the sidebar-state cookie and the two `localStorage.setItem` calls (saved list filters, chosen list columns), joining every other storage access in the panel, which already fell back quietly.

## 0.5.1

### Patch Changes

- [#41](https://github.com/DavideCarvalho/adonis-agora-cms/pull/41) [`fe4f543`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/fe4f54389682626b9bcfe93b36316a0507d26e8e) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - chore(deps): refresh dependency versions within patch/minor ranges.

## 0.5.0

### Minor Changes

- [#37](https://github.com/DavideCarvalho/adonis-agora-cms/pull/37) [`86f2efb`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/86f2efb14dff1e6ea047bbcef3313a72f265ebba) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - createdAt / updatedAt on everything the CMS owns. Scheduled changes (`cms_document_schedules`) gain nullable `created_at` / `updated_at` columns and `scheduled()` / `schedule()` answer `createdAt` / `updatedAt` (ISO in REST, `null` for a change scheduled before); rescheduling keeps `createdAt`. Password credentials (`cms_auth_credentials`) record `created_at`, and `listApiTokens()` returns each token's `createdAt`. Run `node ace cms:sync` on deploy: production logs schema drift until the columns exist (they are added nullable, no default, no backfill). The admin edit page shows Created / Updated under the title, and the list's Updated date shows the full time on hover.

## 0.4.1

### Patch Changes

- [#31](https://github.com/DavideCarvalho/adonis-agora-cms/pull/31) [`1262be1`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/1262be13ab9f69e015c5576d2ecba37160c23f39) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Declare `repository` in package.json so npm can verify the provenance of the published packages.

## 0.4.0

### Minor Changes

- [#30](https://github.com/DavideCarvalho/adonis-agora-cms/pull/30) [`633fe9f`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/633fe9f7e833f0e95b183745dabed2d26eee103d) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - A collection's list filters now live in the URL, so a filtered view can be shared, bookmarked and reloaded, and back/forward step through it: the search, draft status, option/relation filters, date ranges, sort, page and trash toggle sit in the hash's query (`#/collections/posts?q=launch&status=draft&f=category:news`). A value at its default is left out, so existing links open as before. `DataTable` takes an optional `initialSearch`, so the search box shows a term restored from the URL.

## 0.3.0

### Minor Changes

- [#17](https://github.com/DavideCarvalho/adonis-agora-cms/pull/17) [`8b9c7cd`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/8b9c7cd960838ebf64bc3b1a35d3144dffbeef0a) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - REST lists use the `@adonis-agora/filter` wire format and envelope.
  - `GET /api/cms/collections/:slug` takes `filter[field]=v` / `filter[field][op]=v` (plus `where[i]` OR/AND groups from `filter-client`), `sort` checked against the collection's sortable fields, and `page` + `size` (default 20, max 200). It answers `{ data, meta: { total, perPage, currentPage, lastPage, firstPage } }`.
  - `GET /api/cms/collections/:slug/:id/versions` takes `page` + `size` (default 20, max 100), `filter[locale]` and `sort=-version`, and answers the same envelope.
  - An unknown filter field, an unsupported operator or an unknown sort field answers `400` with `CMS_INVALID_QUERY`.
  - `where[field][op]`, `limit` and the `docs`/`totalDocs`/`totalPages`/`hasNextPage`/`hasPrevPage` envelope are gone from REST. The Local API (`cms.collection(slug).find()`) is unchanged.
  - `parseFindQuery` is replaced by `parseListQuery` (lists) and `parseReadOptions` (single reads).
  - `cms-client`: `ContentQuery` takes `filter`, `page` and `size` instead of `where` and `limit`; `ContentList<T>` is `OffsetPage<T>`.
  - `cms-react`: `ListQuery` takes `filter`, `page` and `size`; `ListResult` is `OffsetPage<AdminDocument>`; `AdminClient.versions()` takes `{ page, size }` and returns `OffsetPage<VersionRecord>`.

## 0.2.0

### Minor Changes

- [#15](https://github.com/DavideCarvalho/adonis-agora-cms/pull/15) [`01e3cd3`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/01e3cd304bf2eed717e0a390ff5a8cc841011266) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Config errors suggest what you probably meant, and catch more mistakes: a slug's `from`, `visibleWhen`, `join`,
  reserved field names and a preview with no `admin.livePreview`. `cms.collection()` autocompletes slugs. The
  visual editor shows which side a dragged block lands on. Links in rich text no longer lose the selection.

- [#16](https://github.com/DavideCarvalho/adonis-agora-cms/pull/16) [`367d01a`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/367d01aef681b0bf1b4da1d90e0441d53c7c29a0) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Fix `fields.password`, which stored the value in plain text and returned it from every read. It is now
  hashed with scrypt and never returned, and `cms.collection(slug).checkPassword(id, field, value)` checks
  it. A value already stored by an earlier version stays in plain text until it is set again, and cannot
  be checked: set it again.

  `validate` now runs on every kind of field and may be async; before, only text, slug and number called
  it, and a promise counted as valid. `blocks` respects `minRows` and `maxRows` on write.
  `validateDocument` is now async.

  The config refuses options that did nothing, so they no longer look like they work: `hooks` on a field,
  `withTime`, `language`, `hashWith` and `admin.position`.

- [#13](https://github.com/DavideCarvalho/adonis-agora-cms/pull/13) [`0bbe44a`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/0bbe44ac7dff3b815db96eeed354105e87e3a903) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - Saved filters on the list, kept per browser. `mediaPlugin` adds folders to the media library and a focal
  point set by clicking the image. `admin.condition`, which never had an effect, is gone: use `visibleWhen`.
  The preview now shows only on collections that ask for it (`admin.livePreview` or `admin.visualEditor`). In the
  visual editor, a dragged block drops on the nearest sibling, and its toolbar no longer covers the text.

## 0.1.0

### Minor Changes

- [`d96cf23`](https://github.com/DavideCarvalho/adonis-agora-cms/commit/d96cf23a17b93708ce3f64635f4572207234b9b6) Thanks [@DavideCarvalho](https://github.com/DavideCarvalho)! - First public release of the CMS: config-first schema with relational child tables, DDL diff/sync,
  Local API, REST, access control, hooks, row and database tenancy, versions, drafts on published
  documents, autosave, scheduled publishing, webhooks, plugins (SEO, redirects, search, forms, nested
  docs), i18n and the visual admin with its own optional login. Integrations are ports that take an
  Agora adapter, an official AdonisJS one, or a custom object.
