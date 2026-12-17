import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { CmsConfig } from '../../src/config/types.js';
import { collection, defineConfig, fields, global } from '../../src/index.js';
import type { Cms } from '../../src/local_api/index.js';
import { createCms } from '../../src/local_api/index.js';
import { createTestCms, type TestCms } from '../../src/testing/create_test_cms.js';

/**
 * The Local API contract, asserted against both stores.
 *
 * Everything here is what a caller sees through `cms`, so the two stores must answer identically;
 * a test that passes only for one of them is a bug in the other. It also covers the three methods
 * nothing else reached: `findOne`, `refresh` and `as`.
 */
const base = {
  collections: [
    collection('notes', {
      admin: { useAsTitle: 'title' },
      fields: [
        fields.text('title', { required: true }),
        fields.slug('slug', { from: 'title' }),
        fields.markdown('body'),
        fields.text('secret', { access: { read: ({ user }) => user !== null } }),
      ],
    }),
    collection('secrets', {
      access: { read: ({ user }) => user !== null },
      fields: [fields.text('title'), fields.text('code')],
    }),
  ],
  globals: [global('settings', { fields: [fields.text('siteName')] })],
} as const;

type Harness = {
  cms: Cms<CmsConfig>;
  config: CmsConfig;
  destroy(): Promise<void>;
};

const stores: { name: string; make(user: unknown): Promise<Harness> }[] = [
  {
    name: 'db',
    async make(user) {
      const config = defineConfig({ ...base, collections: [...base.collections] });
      const kit: TestCms = await createTestCms({ config });
      return {
        config,
        cms: createCms({ config, client: kit.client, user }),
        destroy: () => kit.destroy(),
      };
    },
  },
  {
    name: 'files',
    async make(user) {
      const config = defineConfig({
        ...base,
        collections: [...base.collections],
        storage: 'files',
        files: { git: false },
      });
      const root = await mkdtemp(join(tmpdir(), 'cms-contract-'));
      return {
        config,
        cms: createCms({ config, root, user }),
        destroy: () => rm(root, { recursive: true, force: true }),
      };
    },
  },
];

const open: Harness[] = [];

async function storeOf(name: string, user: unknown = { id: 'u1' }): Promise<Harness> {
  const store = stores.find((item) => item.name === name);
  if (!store) throw new Error(`unknown store ${name}`);
  const harness = await store.make(user);
  open.push(harness);
  return harness;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((harness) => harness.destroy()));
});

describe.each(stores.map((store) => store.name))('local API contract — %s store', (name) => {
  test('findOne returns the first match, or null', async () => {
    const { cms } = await storeOf(name);
    const notes = cms.collection('notes');

    await notes.create({ title: 'Alpha', body: 'a' });
    await notes.create({ title: 'Beta', body: 'b' });

    const found = await notes.findOne({ where: { title: { equals: 'Beta' } } });
    expect(found?.title).toBe('Beta');
    expect(found?.body).toBe('b');

    expect(await notes.findOne({ where: { title: { equals: 'Missing' } } })).toBeNull();
    expect(await notes.findOne()).not.toBeNull();
  });

  test('findOne applies the same access rule a read does', async () => {
    const owner = await storeOf(name);
    await owner.cms.collection('secrets').create({ title: 'Kaiju', code: '42' });

    const mine = await owner.cms.collection('secrets').findOne({ where: { title: 'Kaiju' } });
    expect(mine?.code).toBe('42');

    // Same document, a principal the `read` rule refuses: not found, not a 403.
    const anonymous = await owner.cms
      .as(null)
      .collection('secrets')
      .findOne({ where: { title: 'Kaiju' } });
    expect(anonymous).toBeNull();
  });

  test('count answers the filtered total', async () => {
    const { cms } = await storeOf(name);
    await cms.collection('notes').create({ title: 'One' });
    await cms.collection('notes').create({ title: 'Two' });
    await cms.collection('notes').create({ title: 'Three' });

    expect(await cms.collection('notes').count()).toBe(3);
    // `icontains` is case-insensitive by definition; plain `contains` compiles to SQL `like`, whose
    // casing is the engine's, so it is not part of the contract.
    expect(await cms.collection('notes').count({ where: { title: { icontains: 'E' } } })).toBe(2);
    expect(await cms.collection('notes').count({ where: { title: 'One' } })).toBe(1);
  });

  test('refresh recompiles the config the instance holds', async () => {
    const { cms, config } = await storeOf(name);
    const before = cms.spec;

    expect((await cms.refresh()).hash).toBe(before.hash);

    // The spec comes from the config object, so a new collection must show up.
    const mutable = config as unknown as { collections: unknown[] };
    mutable.collections = [
      ...mutable.collections,
      collection('added', { fields: [fields.text('title')] }),
    ];

    const after = await cms.refresh();
    expect(after.hash).not.toBe(before.hash);
    expect(after.tables.map((table) => table.slug)).toContain('added');
    expect(cms.spec).toBe(after);
  });

  test('as() swaps the principal and leaves the data where it was', async () => {
    const { cms } = await storeOf(name);
    await cms.collection('notes').create({ title: 'Scoped', secret: 'shh' });

    const owner = await cms.collection('notes').findOne({ where: { title: 'Scoped' } });
    expect(owner?.secret).toBe('shh');

    const anonymous = await cms
      .as(null)
      .collection('notes')
      .findOne({ where: { title: 'Scoped' } });
    expect(anonymous?.secret).toBeUndefined();
    // The document is still readable; only the field the rule hides is gone.
    expect(anonymous?.title).toBe('Scoped');

    expect(cms.as({ id: 'u2' }).user).toEqual({ id: 'u2' });
    expect(cms.user).toEqual({ id: 'u1' });
  });

  test('globals round-trip through get and update', async () => {
    const { cms } = await storeOf(name);

    expect(await cms.global('settings').get()).toBeNull();

    const written = await cms.global('settings').update({ siteName: 'Agora' });
    expect(written.siteName).toBe('Agora');

    const read = await cms.global('settings').get();
    expect(read?.siteName).toBe('Agora');

    await cms.global('settings').update({ siteName: 'Agora CMS' });
    expect((await cms.global('settings').get())?.siteName).toBe('Agora CMS');
  });
});
