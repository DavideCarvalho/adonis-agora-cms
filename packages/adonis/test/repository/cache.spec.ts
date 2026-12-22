import { afterEach, describe, expect, test, vi } from 'vitest';
import { collection, defineConfig, fields } from '../../src/index.js';
import { createCms } from '../../src/local_api/index.js';
import { createTestCms, type TestCms } from '../../src/testing/create_test_cms.js';

const config = defineConfig({
  db: { id: 'uuid' },
  versions: { drafts: true },
  collections: [
    collection('articles', {
      fields: [
        fields.text('title', { required: true }),
        fields.slug('slug', { from: 'title', unique: true }),
        fields.array('tags', { fields: [fields.text('label')] }),
        fields.json('meta'),
      ],
    }),
    collection('pages', {
      softDelete: true,
      fields: [fields.text('title', { required: true })],
    }),
  ],
});

let kit: TestCms;
afterEach(async () => {
  vi.restoreAllMocks();
  await kit?.destroy();
});

async function setup(overrides: Record<string, unknown> = {}) {
  const resolved = defineConfig({ ...config, ...overrides });
  kit = await createTestCms({ config: resolved });
  const cms = createCms({ config: resolved, client: kit.client });
  return { cms, articles: cms.collection('articles'), pages: cms.collection('pages') };
}

async function countQueries(run: () => Promise<unknown>): Promise<number> {
  let count = 0;
  const onQuery = () => {
    count += 1;
  };
  kit.db.on('query', onQuery);
  try {
    await run();
    return count;
  } finally {
    kit.db.removeListener('query', onQuery);
  }
}

describe('document read cache', () => {
  test('findByID serves a repeated read without SQL and returns an independent copy', async () => {
    const { articles } = await setup();
    const created = await articles.create({
      title: 'Cached',
      tags: [{ label: 'a' }, { label: 'b' }],
      meta: { nested: { ok: true } },
    });
    const id = String(created.id);

    expect(await countQueries(() => articles.findByID(id))).toBe(2);
    expect(await countQueries(() => articles.findByID(id))).toBe(0);

    const first = await articles.findByID(id);
    if (!first) throw new Error('expected document');
    (first.tags as { label: string }[])[0]!.label = 'mutated';
    (first.meta as { nested: { ok: boolean } }).nested.ok = false;
    const second = await articles.findByID(id);
    if (!second) throw new Error('expected document');
    expect((second.tags as { label: string }[])[0]!.label).toBe('a');
    expect((second.meta as { nested: { ok: boolean } }).nested.ok).toBe(true);
  });

  test('writes in the same process invalidate the cached document', async () => {
    const { articles, pages } = await setup();
    const created = await articles.create({ title: 'One' });
    const id = String(created.id);
    await articles.findByID(id);
    expect(await countQueries(() => articles.findByID(id))).toBe(0);

    await articles.update(id, { title: 'Two' });
    const updated = await articles.findByID(id);
    expect(updated?.title).toBe('Two');
    expect(await countQueries(() => articles.findByID(id))).toBe(0);

    const page = await pages.create({ title: 'Page' });
    await pages.findByID(page.id);
    await pages.delete(page.id);
    expect(await pages.findByID(page.id)).toBeNull();
    await pages.restore(page.id);
    expect((await pages.findByID(page.id))?.title).toBe('Page');
  });

  test('cache: false turns it off', async () => {
    const { articles } = await setup({ cache: false });
    const created = await articles.create({ title: 'No cache' });
    const id = String(created.id);
    expect(await countQueries(() => articles.findByID(id))).toBe(2);
    expect(await countQueries(() => articles.findByID(id))).toBe(2);
  });

  test('entries expire after ttlMs', async () => {
    const { articles } = await setup({ cache: { ttlMs: 50, maxEntries: 10 } });
    const created = await articles.create({ title: 'TTL' });
    const id = String(created.id);

    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    expect(await countQueries(() => articles.findByID(id))).toBe(2);
    now.mockReturnValue(1_040);
    expect(await countQueries(() => articles.findByID(id))).toBe(0);
    now.mockReturnValue(1_051);
    expect(await countQueries(() => articles.findByID(id))).toBe(2);
  });

  test('an invalid cache configuration is rejected', () => {
    const bad = defineConfig({ ...config, cache: { ttlMs: -1 } });
    expect(() => createCms({ config: bad, client: {} as never, engine: 'sqlite' })).toThrow(
      /cache\.ttlMs/,
    );
  });
});
