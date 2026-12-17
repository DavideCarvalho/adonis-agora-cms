# @adonis-agora/cms-react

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
