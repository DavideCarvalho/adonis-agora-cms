/**
 * Reproducible performance benchmark for @adonis-agora/cms against real Postgres.
 *
 * Usage:
 *   BENCH_PG_URL=postgres://cms:cms@127.0.0.1:5432/cms node bench/cms.mjs counts --root <repo-root>
 *   BENCH_PG_URL=... flock /tmp/perfaudit-bench.lock -c \
 *     'node bench/cms.mjs compare --baseline <baseline-root> --candidate <branch-root>'
 *
 * `counts` prints deterministic SQL statement counts per operation. `compare` runs baseline and
 * candidate interleaved over several rounds and reports median [min–max] wall clock per operation.
 * Both commands expect a built package (`pnpm build`) in the given roots.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const requireFromAdonis = createRequire(join(here, 'packages/adonis/package.json'));
const knexFactory = requireFromAdonis('knex');
const pgUrl = process.env.BENCH_PG_URL ?? 'postgres://cms:cms@127.0.0.1:32944/cms';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function num(name, fallback) {
  return Number(arg(name, String(fallback)));
}

async function loadRoot(root) {
  const dist = (path) => pathToFileURL(join(root, 'packages/adonis/dist', path)).href;
  const [index, compile, sync, local, tokens, media] = await Promise.all([
    import(dist('src/index.js')),
    import(dist('src/schema/compile.js')),
    import(dist('src/db/sync.js')),
    import(dist('src/local_api/index.js')),
    import(dist('src/auth/api_tokens.js')),
    import(dist('src/integrations/media.js')),
  ]);
  return {
    root,
    ...index,
    compileSchema: compile.compileSchema,
    syncCmsSchema: sync.syncCmsSchema,
    detectEngine: sync.detectEngine,
    createCms: local.createCms,
    createApiToken: tokens.createApiToken,
    resolveApiToken: tokens.resolveApiToken,
    mediaLibraryAdapter: media.mediaLibraryAdapter,
  };
}

async function loadMedia() {
  const base = join(here, 'packages/adonis/node_modules/@adonis-agora/media/dist/src');
  const [pkg, testing] = await Promise.all([
    import(pathToFileURL(join(base, 'index.js')).href),
    import(pathToFileURL(join(base, 'testing/index.js')).href),
  ]);
  return { ...pkg, ...testing };
}

function makeConfig(lib) {
  const { collection, defineConfig, fields } = lib;
  return defineConfig({
    db: { id: 'uuid', tablePrefix: 'cms_' },
    integrations: { media: true },
    localization: { locales: ['pt-BR', 'en'], defaultLocale: 'pt-BR' },
    collections: [
      collection('articles', {
        versions: { drafts: true },
        fields: [
          fields.text('title', { required: true }),
          fields.slug('slug', { from: 'title', unique: true }),
          fields.textarea('body', { localized: true }),
          fields.array('tags', { fields: [fields.text('label')] }),
          fields.array('sections', {
            fields: [fields.text('heading', { required: true }), fields.textarea('note')],
          }),
        ],
      }),
      collection('photos', {
        fields: [
          fields.text('title', { required: true }),
          fields.upload('cover', { relationTo: 'media' }),
        ],
      }),
    ],
  });
}

function articleData(n) {
  return {
    title: `Article ${n}`,
    body: { 'pt-BR': `Corpo ${n}`, en: `Body ${n}` },
    tags: [{ label: `tag-a-${n}` }, { label: `tag-b-${n}` }],
    sections: [
      { heading: `Heading ${n}`, note: `Note ${n}` },
      { heading: `Second ${n}`, note: `More ${n}` },
    ],
  };
}

function makeKnex() {
  return knexFactory({
    client: 'pg',
    connection: pgUrl,
    pool: { min: 1, max: 4 },
  });
}

async function resetDatabase(db) {
  await db.raw('drop schema if exists public cascade');
  await db.raw('create schema public');
}

async function setupSchema(db, lib) {
  const config = makeConfig(lib);
  const engine = lib.detectEngine(db);
  const spec = lib.compileSchema(config, { engine });
  await lib.syncCmsSchema(db, spec, { engine });
  return { config, engine, spec };
}

function createKnexMediaStore(db) {
  return {
    async save(record) {
      await db('bench_media')
        .insert({ id: record.id, data: JSON.stringify(record) })
        .onConflict('id')
        .merge();
      return record;
    },
    async find(id) {
      const row = await db('bench_media').where({ id }).first();
      if (!row) return null;
      return typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    },
    async listByOwner() {
      return [];
    },
    async list() {
      return { items: [], nextCursor: null };
    },
    async delete() {},
    async nextOrder() {
      return 0;
    },
  };
}

async function setupMedia(db) {
  const { MediaLibrary, StorageManager, inMemoryDiskResolver } = await loadMedia();
  await db.raw('create table if not exists bench_media (id text primary key, data jsonb not null)');
  await db('bench_media').del();
  const { resolve } = inMemoryDiskResolver(['fs']);
  const library = new MediaLibrary({
    storage: new StorageManager({ default: 'fs', resolve }),
    store: createKnexMediaStore(db),
  });
  await seedMedia(db);
  return library;
}

/** Seed a media library directly through the knex store (MediaLibrary.store is private). */
async function seedMedia(db) {
  await db.raw('create table if not exists bench_media (id text primary key, data jsonb not null)');
  await db('bench_media').del();
  const now = new Date().toISOString();
  const rows = [];
  for (let i = 0; i < 8; i += 1) {
    rows.push({
      id: `m${i}`,
      ownerType: 'cms',
      ownerId: 'cms',
      collection: 'posts',
      name: `media-${i}`,
      fileName: `m${i}.png`,
      mimeType: 'image/png',
      size: 1024,
      disk: 'fs',
      path: `media/m${i}.png`,
      order: i,
      customProperties: {},
      conversions: {
        thumb: { path: `media/m${i}_thumb.png`, disk: 'fs' },
        large: { path: `media/m${i}_large.png`, disk: 'fs' },
      },
      createdAt: now,
      updatedAt: now,
    });
  }
  await db('bench_media').insert(rows.map((row) => ({ id: row.id, data: JSON.stringify(row) })));
}

function countQueries(db) {
  const queries = [];
  const onQuery = (event) => {
    queries.push(event.sql);
  };
  db.on('query', onQuery);
  return {
    queries,
    stop() {
      db.removeListener('query', onQuery);
    },
  };
}

async function buildContext(root, db, { withMedia = true, cache } = {}) {
  const lib = await loadRoot(root);
  const { config } = await setupSchema(db, lib);
  let library = null;
  if (withMedia) {
    library = await setupMedia(db);
  }
  const mediaAdapter = library ? lib.mediaLibraryAdapter(() => library) : undefined;
  const cmsConfig = cache === undefined ? config : { ...config, cache };
  const cms = lib.createCms({
    config: cmsConfig,
    client: db,
    ...(mediaAdapter ? { media: mediaAdapter } : {}),
  });
  return { lib, config, cms, mediaAdapter };
}

async function seedData(cms) {
  for (let i = 0; i < 60; i += 1) {
    await cms.collection('articles').create(articleData(i));
  }
  for (let i = 0; i < 10; i += 1) {
    const doc = await cms
      .collection('articles')
      .find({ limit: 60 })
      .then((result) => result.docs[i]);
    await cms
      .collection('articles')
      .update(String(doc.id), { title: `Pending ${i}` }, { asDraft: true });
  }
  for (let i = 0; i < 3; i += 1) {
    await cms.collection('photos').create({ title: `Photo ${i}`, cover: `m${i}` });
  }
}

async function runCounts(root) {
  const db = makeKnex();
  try {
    await resetDatabase(db);
    const { lib, config, cms, mediaAdapter } = await buildContext(root, db);
    await seedData(cms);

    const articles = cms.collection('articles');
    const photos = cms.collection('photos');
    const created = await articles.create(articleData(1000));
    const id = String(created.id);

    const measure = async (fn) => {
      const counter = countQueries(db);
      try {
        await fn();
        return counter.queries.length;
      } finally {
        counter.stop();
      }
    };

    const counts = {};
    counts.create = await measure(() => articles.create(articleData(1001)));
    counts.update = await measure(() =>
      articles.update(id, {
        title: 'Updated title',
        body: { 'pt-BR': 'Atualizado', en: 'Updated' },
        tags: [{ label: 'x' }, { label: 'y' }],
        sections: [
          { heading: 'Updated heading', note: 'Updated note' },
          { heading: 'Second', note: 'More' },
        ],
      }),
    );
    counts.findByID = await measure(() => articles.findByID(id));
    counts.findByIDWarm = await measure(() => articles.findByID(id));
    const coldCms = lib.createCms({
      config: { ...config, cache: false },
      client: db,
      ...(mediaAdapter ? { media: mediaAdapter } : {}),
    });
    counts.findByIDUncached = await measure(() => coldCms.collection('articles').findByID(id));
    counts.find = await measure(() => articles.find({ limit: 10 }));
    counts.findDraft = await measure(() =>
      articles.find({ limit: 10, draft: true }, { overrideAccess: true }),
    );
    counts.findDraftOne = await measure(() =>
      articles.find({ limit: 1, draft: true }, { overrideAccess: true }),
    );
    const photo = await photos.find({ limit: 1 }).then((result) => result.docs[0]);
    counts.photoFindByID = await measure(() => photos.findByID(String(photo.id)));
    counts.photoFindByIDWarm = await measure(() => photos.findByID(String(photo.id)));

    const token = await lib.createApiToken(cms.repoContext(), {
      name: 'bench',
      abilities: ['read'],
    });
    counts.apiTokenFirst = await measure(() =>
      lib.resolveApiToken(cms.repoContext(), token, new Date()),
    );
    let tick = Date.now();
    counts.apiToken20 = await measure(async () => {
      for (let i = 0; i < 20; i += 1) {
        tick += 1000;
        await lib.resolveApiToken(cms.repoContext(), token, new Date(tick));
      }
    });

    return counts;
  } finally {
    await db.destroy();
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

async function timeOp(fn, iters) {
  const start = process.hrtime.bigint();
  for (let i = 0; i < iters; i += 1) await fn(i);
  const end = process.hrtime.bigint();
  return Number(end - start) / 1e6;
}

async function runCompare(baselineRoot, candidateRoot) {
  const db = makeKnex();
  try {
    await resetDatabase(db);
    // Candidate first: its schema drops the old `is_latest` column, which the baseline sync then
    // re-adds non-destructively. Both implementations can share the tables that way.
    const cand = await buildContext(candidateRoot, db);
    const base = await buildContext(baselineRoot, db);
    const candUncachedCms = cand.lib.createCms({
      config: { ...cand.config, cache: false },
      client: db,
      ...(cand.mediaAdapter ? { media: cand.mediaAdapter } : {}),
    });
    await seedData(cand.cms);

    const rounds = num('rounds', 7);
    const ops = {
      create: {
        iters: num('create-iters', 30),
        setup: async (round) => ({ round }),
        run: async (ctx, impl, i) => {
          await impl.cms.collection('articles').create({
            ...articleData(9000 + ctx.round * 100 + i),
            title: `Create ${ctx.round}-${impl.key}-${i < 0 ? 'warm' : i}`,
          });
        },
      },
      update: {
        iters: num('update-iters', 30),
        setup: async (round) => {
          const a = await base.cms.collection('articles').create(articleData(5000 + round * 2));
          const b = await cand.cms.collection('articles').create(articleData(5001 + round * 2));
          return { a: String(a.id), b: String(b.id) };
        },
        run: async (ctx, impl, i) => {
          const api = impl.cms.collection('articles');
          const id = ctx[impl.key];
          await api.update(id, {
            title: `Updated ${i}`,
            body: { 'pt-BR': `Corpo ${i}`, en: `Body ${i}` },
            tags: [{ label: `t${i}` }],
            sections: [{ heading: `H${i}`, note: `N${i}` }],
          });
        },
      },
      findByID: {
        iters: num('findbyid-iters', 150),
        setup: async () => {
          const doc = await cand.cms
            .collection('articles')
            .find({ limit: 1 })
            .then((r) => r.docs[0]);
          return { id: String(doc.id) };
        },
        run: async (ctx, impl) => {
          await impl.cms.collection('articles').findByID(ctx.id);
        },
      },
      findByIDUncached: {
        iters: num('findbyid-iters', 150),
        setup: async () => {
          const doc = await cand.cms
            .collection('articles')
            .find({ limit: 1 })
            .then((r) => r.docs[0]);
          return { id: String(doc.id) };
        },
        run: async (ctx, impl) => {
          await impl.coldCms.collection('articles').findByID(ctx.id);
        },
      },
      find: {
        iters: num('find-iters', 80),
        run: async (_ctx, impl) => {
          await impl.cms.collection('articles').find({ limit: 10 });
        },
      },
      findDraft: {
        iters: num('finddraft-iters', 60),
        run: async (_ctx, impl) => {
          await impl.cms
            .collection('articles')
            .find({ limit: 10, draft: true }, { overrideAccess: true });
        },
      },
      photoFindByID: {
        iters: num('media-iters', 100),
        setup: async () => {
          const photo = await cand.cms
            .collection('photos')
            .find({ limit: 1 })
            .then((r) => r.docs[0]);
          return { id: String(photo.id) };
        },
        run: async (ctx, impl) => {
          await impl.cms.collection('photos').findByID(ctx.id);
        },
      },
      apiTokenResolve: {
        iters: num('token-iters', 50),
        setup: async () => {
          const a = await base.lib.createApiToken(base.cms.repoContext(), { name: 'base-bench' });
          const b = await cand.lib.createApiToken(cand.cms.repoContext(), { name: 'cand-bench' });
          return { a, b, tick: Date.now() };
        },
        run: async (ctx, impl, i) => {
          await impl.lib.resolveApiToken(
            impl.cms.repoContext(),
            ctx[impl.key],
            new Date(ctx.tick + i * 1000),
          );
        },
      },
    };

    const impls = [
      { key: 'a', name: 'baseline', ...base, coldCms: base.cms },
      { key: 'b', name: 'candidate', ...cand, coldCms: candUncachedCms },
    ];
    const results = {};

    for (const [name, op] of Object.entries(ops)) {
      const times = { baseline: [], candidate: [] };
      for (let round = 0; round < rounds; round += 1) {
        const ctx = op.setup ? await op.setup(round) : {};
        // Warmup both once outside the timed loop.
        if (name !== 'apiTokenResolve') {
          for (const impl of impls) {
            const warmCtx = impl.key === 'a' ? { ...ctx, a: ctx.a ?? ctx.id } : ctx;
            await op.run(warmCtx, impl, -1);
          }
        }
        const order = round % 2 === 0 ? impls : [...impls].reverse();
        for (const impl of order) {
          const elapsed = await timeOp((i) => op.run(ctx, impl, i), op.iters);
          times[impl.name].push(elapsed / op.iters);
        }
      }
      const summarize = (values) => ({
        median: median(values),
        min: Math.min(...values),
        max: Math.max(...values),
      });
      const b = summarize(times.baseline);
      const c = summarize(times.candidate);
      results[name] = {
        iters: op.iters,
        rounds,
        baseline: b,
        candidate: c,
        deltaPct: ((c.median - b.median) / b.median) * 100,
      };
    }

    return results;
  } finally {
    await db.destroy();
  }
}

const command = process.argv[2] ?? 'counts';
if (command === 'counts') {
  const root = arg('root', here);
  const counts = await runCounts(root);
  console.log(JSON.stringify({ root, counts }, null, 2));
} else if (command === 'compare') {
  const baseline = arg('baseline');
  const candidate = arg('candidate', here);
  if (!baseline) throw new Error('--baseline <root> is required');
  const results = await runCompare(baseline, candidate);
  console.log(JSON.stringify({ baseline, candidate, results }, null, 2));
} else {
  console.error(`unknown command "${command}" (use counts or compare)`);
  process.exit(1);
}
