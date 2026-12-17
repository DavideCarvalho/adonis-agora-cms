# adonis-cms

A config-first CMS for **AdonisJS** — collections, globals, drafts, i18n and a schema-driven
admin panel, in the spirit of [Payload CMS](https://payloadcms.com).

Part of the [Agora](https://github.com/DavideCarvalho) ecosystem, alongside
[`@adonis-agora/media`](https://github.com/DavideCarvalho/adonis-agora-media),
[`@adonis-agora/filter`](https://github.com/DavideCarvalho/adonis-agora-filter),
`@adonis-agora/authkit` and `@adonis-agora/authz`.

## Quick start

In an AdonisJS 7 app with Lucid (`node ace add @adonisjs/lucid` if you don't have it):

```bash
node ace add @adonis-agora/cms
node ace add @adonis-agora/cms-admin
node ace serve --hmr
```

Open <http://localhost:3333/admin>. You have a `posts` collection to play with, and its tables were created
at boot. Change `config/cms.ts` and the form, the tables, the REST API and the types follow.

```ts
import cms from '#services/cms';

const { docs } = await cms.collection('posts').find({ where: { slug: { equals: 'hello' } } });
```

**Before production:** in development anyone can write, so a new app works before it has a login. In
production, an anonymous write to a collection with no `access` rule gets a 401. Pick a login with
[`integrations.auth`](./docs/using.mdx#integrations) and run `node ace cms:sync` when you deploy.

## Documentation

| Guide                                      | For                                                      |
| ------------------------------------------ | -------------------------------------------------------- |
| [Using the CMS](./docs/using.mdx)          | From the first collection to rendering pages and plugins |
| [Fields](./docs/fields.mdx)                | Every field type and its options                         |
| [Access control](./docs/access.mdx)        | Who can read and write what                              |
| [Local API](./docs/local-api.mdx)          | Reading and writing from your own code                   |
| [REST](./docs/rest.mdx)                    | The HTTP API                                             |
| [Versions and drafts](./docs/versions.mdx) | Drafts, history and scheduled publishing                 |
| [Storage: files](./docs/files.mdx)         | Content as Markdown in the repository, no database       |
| [Going to production](./docs/deploy.mdx)   | The login, the schema and what to do on each deploy      |
| [CLI](./docs/cli.mdx)                      | Reading and writing content with `node ace`              |

## The idea

```ts
// config/cms.ts
import { block, collection, defineConfig, fields, global } from '@adonis-agora/cms';

const hero = block('hero', {
  fields: [
    fields.text('heading', { required: true }),
    fields.upload('image', { relationTo: 'media' }),
  ],
});

export default defineConfig({
  db: { schema: 'managed', id: 'uuid' },
  localization: { locales: ['pt-BR', 'en'], defaultLocale: 'pt-BR' },
  tenancy: { strategy: 'row' },
  collections: [
    collection('posts', {
      admin: { useAsTitle: 'title' },
      versions: { drafts: true },
      fields: [
        fields.text('title', { required: true }),
        fields.slug('slug', { from: 'title', unique: true }),
        fields.richText('body', { localized: true }),
        fields.select('status', {
          options: [
            { label: 'Draft', value: 'draft' },
            { label: 'Published', value: 'published' },
          ],
        }),
        fields.array('tags', { fields: [fields.text('label')] }),
        fields.blocks('layout', { blocks: [hero] }),
      ],
    }),
  ],
  globals: [global('site_settings', { fields: [fields.text('siteName')] })],
});
```

That config is the single source of truth for:

| Surface     | Derived from the config                                                            |
| ----------- | ---------------------------------------------------------------------------------- |
| Database    | `cms:diff` prints a plan, `cms:sync` applies it, `cms:generate` writes a migration |
| Types       | `CmsDocument<typeof config, 'posts'>` — no codegen                                 |
| REST        | `/api/cms/collections/posts` with filter/sort/pagination                           |
| Local API   | `cms.collection('posts').find({ where: ... })`                                     |
| Admin panel | React SPA, one field component per field type (next milestone)                     |

## Schema workflow

```bash
node ace cms:diff          # plan; exit 1 on drift, 2 on destructive drift
node ace cms:sync          # apply (dev/test `managed` mode does this on boot)
node ace cms:sync --dry-run
node ace cms:generate      # write a Lucid migration with the frozen spec
node ace cms:status        # applied hash vs current, documents per collection
```

Three modes: `managed` (auto in dev, explicit in production), `migrations` (Lucid owns the
DDL) and `manual` (you call the exported functions). Read
[`docs/schema.mdx`](./docs/schema.mdx).

## Storage model

Arrays, blocks, groups and `hasMany` are **relational**, not JSON — that is what makes
`filter[layout.type]=hero` and per-field access possible:

```
cms_posts
cms_posts__tags            ← array('tags')
cms_posts__layout          ← blocks, with type + union of block columns
cms_posts__layout__gallery ← nested array inside a block
```

A logical-path query plan maps `layout.gallery.caption` to its table, column and join chain, so
the filter and the REST layer never need to know the physical layout. Read
[`docs/fields.mdx`](./docs/fields.mdx).

### Or no database at all

`storage: 'files'` turns the same config into a content directory: one Markdown file per document,
frontmatter for the fields and the body for the `markdown` one, committed with the code. Access
rules, hooks, validation, REST and the panel behave identically, drafts are `_status`, deletes can
go to `_trash/`, and history is git — `versions()` reads the file's log. Password fields, tenancy and
scheduled publishing are refused at boot, because they have no honest file equivalent.

```
content/posts/hello-world.md        ← collection `posts`, id `hello-world`
content/_globals/site-settings.md   ← a global
```

Read [`docs/files.mdx`](./docs/files.mdx).

## Tenancy

```ts
tenancy: { strategy: 'row', required: true }      // _tenant_id everywhere, unique per tenant
tenancy: { strategy: 'database', connection: (t) => `tenant_${t}` }
```

No `tenancy` key = single instance. Per-tenant overrides in `row` mode are limited to
admin/labels/visibility because the DDL is shared. Read the spec, §23.

## Reading content from app code

New here? [`docs/using.mdx`](./docs/using.mdx) walks through install → config → sync → read → preview
with copy-paste snippets.

An AI client can use the same content surface over MCP, through the agora hub at `/mcp/agora`:
see [`docs/mcp.mdx`](./docs/mcp.mdx).


```ts
import cms from '@adonis-agora/cms/services/main';

const { docs } = await cms.collection('pages').find({ where: { slug: { equals: 'home' } } });
```

`services/main` is the typed singleton the provider fills at boot — the same instance the REST
routes use, so hooks, access and tenancy all apply. Importing it before boot is safe; using it
before boot throws with a clear message. The container binding stays available
(`app.container.make('cms')`) for anything that resolves services that way.

## Admin panel

```bash
node ace configure @adonis-agora/cms
node ace configure @adonis-agora/cms-admin   # registers the provider that serves the SPA
```

The panel is served at `admin.path` (`/admin` by default) and renders itself from
`GET /api/cms/schema` — list, edit, publish, versions. To build your own, compose the exported
pieces: `AdminClient`, the TanStack hooks, `FieldRegistry`, `DataTable` and `EditForm`.

## Pages, blocks and live preview

A page is a document whose `layout` is an ordered list of blocks; the site owns the
`slug -> component` map and marks the editable regions with `data-cms-field`:

```ts
// config/cms.ts
fields.blocks('layout', {
  blocks: [
    { slug: 'hero', fields: [fields.text('heading'), fields.textarea('subheading')] },
    { slug: 'features', fields: [fields.array('items', { fields: [fields.text('title')] })] },
  ],
}),
```

```ts
// the site
const { docs } = await cms.collection('pages').find({ where: { slug: { equals: slug } } });
return renderPage(docs[0]); // blocks -> components
```

`access.read`/`update` receive the stored `doc`, so access can be decided per document
(`doc.visibility === 'private'`). In live preview the admin outlines every `data-cms-field`
region and a click focuses that field. The example app renders a full landing page:

```bash
cd examples/blog && node ace.js serve --no-watch
node seed-landing.mjs          # seeds /p/landing
```

## Testing

```ts
import { createTestCms } from '@adonis-agora/cms/testing';

const kit = await createTestCms({ config });
await kit.introspect(); // tables, columns, indexes, FKs
kit.actAs({ id: 'user-1' });
await kit.destroy();
```

## Packages

| Package                   | Role                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `@adonis-agora/cms`       | config, schema compiler, DDL/diff, repository, Local API, REST, access, hooks, versions, i18n |
| `@adonis-agora/cms-react` | field components, `FieldRegistry`, admin hooks _(next milestone)_                             |
| `@adonis-agora/cms-admin` | the admin SPA (Vite), embedded into the core at build time _(next milestone)_                 |

## License

MIT © Davi Carvalho
