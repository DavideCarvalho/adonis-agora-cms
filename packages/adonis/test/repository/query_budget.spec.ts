import { afterEach, describe, expect, test } from 'vitest';
import { collection, defineConfig, fields } from '../../src/index.js';
import { createCms } from '../../src/local_api/index.js';
import { createTestCms, type TestCms } from '../../src/testing/create_test_cms.js';

const config = defineConfig({
  db: { id: 'uuid' },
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
  ],
});

let kit: TestCms;
afterEach(async () => {
  await kit?.destroy();
});

async function setup() {
  kit = await createTestCms({ config });
  const cms = createCms({ config, client: kit.client });
  return { cms, articles: cms.collection('articles') };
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

describe('query budget', () => {
  test('reads and updates stay within the optimized statement counts', async () => {
    const { articles } = await setup();
    const data = (n: number) => ({
      title: `Article ${n}`,
      body: { 'pt-BR': `Corpo ${n}`, en: `Body ${n}` },
      tags: [{ label: `a-${n}` }, { label: `b-${n}` }],
      sections: [{ heading: `H ${n}`, note: `N ${n}` }],
    });
    for (let i = 0; i < 12; i += 1) await articles.create(data(i));
    const created = await articles.create(data(99));
    const id = String(created.id);

    expect(await countQueries(() => articles.update(id, data(100)))).toBeLessThanOrEqual(14);
    expect(await countQueries(() => articles.findByID(id))).toBeLessThanOrEqual(3);
    expect(await countQueries(() => articles.findByID(id))).toBe(0);
    expect(await countQueries(() => articles.find({ limit: 10 }))).toBeLessThanOrEqual(3);

    const draft = await articles.create(data(101));
    await articles.update(draft.id, { title: 'Pending' }, { asDraft: true });
    expect(
      await countQueries(() => articles.find({ limit: 10, draft: true }, { overrideAccess: true })),
    ).toBeLessThanOrEqual(4);
  });

  test('an out-of-range page still reports the total', async () => {
    const { articles } = await setup();
    for (let i = 0; i < 3; i += 1) await articles.create({ title: `A${i}` });
    const page = await articles.find({ limit: 2, page: 5 });
    expect(page.docs).toEqual([]);
    expect(page.totalDocs).toBe(3);
    expect(page.totalPages).toBe(2);
  });
});
