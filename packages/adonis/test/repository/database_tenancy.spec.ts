import { afterEach, describe, expect, test } from 'vitest';
import type { CmsKnex } from '../../src/db/types.js';
import { collection, defineConfig, fields } from '../../src/index.js';
import { createCms } from '../../src/local_api/index.js';
import { createTestCms, type TestCms } from '../../src/testing/create_test_cms.js';

/**
 * Database tenancy isolates by connection, not by a `_tenant_id` column.
 *
 * Two real databases (separate in-memory SQLite clients, each with its own schema) prove it: a
 * tenant can reuse another tenant's slug, cannot see its documents even by id, and the rows land
 * in different databases. `forTenant` is the same entry point the REST routes, the dev tools and
 * the CLI go through, so this covers all of them.
 */
const config = defineConfig({
  db: { id: 'uuid' },
  tenancy: { strategy: 'database', connection: (tenant) => `tenant_${tenant}` },
  collections: [
    collection('posts', {
      admin: { useAsTitle: 'title' },
      fields: [
        fields.text('title', { required: true }),
        fields.slug('slug', { from: 'title', unique: true }),
      ],
    }),
  ],
});

const kits: TestCms[] = [];

afterEach(async () => {
  await Promise.all(kits.map((kit) => kit.destroy()));
  kits.length = 0;
});

async function twoDatabases() {
  const acme = await createTestCms({ config });
  const globex = await createTestCms({ config });
  kits.push(acme, globex);

  const connections: Record<string, CmsKnex> = { acme: acme.client, globex: globex.client };

  const cms = createCms({
    config,
    client: acme.client,
    // The provider resolves `database.connection(tenancy.connection(tenant))` here.
    resolveClient: (tenant) =>
      tenant === null ? acme.client : (connections[tenant] ?? acme.client),
  });

  return { cms, acme, globex };
}

describe('database tenancy', () => {
  test('each tenant writes to its own database', async () => {
    const { cms, acme, globex } = await twoDatabases();

    await cms.forTenant('acme').collection('posts').create({ title: 'Shared title' });
    await cms.forTenant('globex').collection('posts').create({ title: 'Shared title' });

    // A unique slug does not clash across databases: they are separate rows in separate schemas.
    const acmeRows = await acme.db('cms_posts').select('title');
    const globexRows = await globex.db('cms_posts').select('title');
    expect(acmeRows).toHaveLength(1);
    expect(globexRows).toHaveLength(1);
  });

  test('a tenant cannot see another tenant’s documents', async () => {
    const { cms } = await twoDatabases();

    const mine = await cms.forTenant('acme').collection('posts').create({ title: 'Acme only' });
    await cms.forTenant('globex').collection('posts').create({ title: 'Globex only' });

    const acmeList = await cms.forTenant('acme').collection('posts').find();
    expect(acmeList.docs.map((doc) => doc.title)).toEqual(['Acme only']);

    const globexList = await cms.forTenant('globex').collection('posts').find();
    expect(globexList.docs.map((doc) => doc.title)).toEqual(['Globex only']);

    expect(await cms.forTenant('globex').collection('posts').findByID(mine.id)).toBeNull();
    expect(await cms.forTenant('acme').collection('posts').count()).toBe(1);
    expect(await cms.forTenant('globex').collection('posts').count()).toBe(1);
  });

  test('writes to another tenant are not found', async () => {
    const { cms } = await twoDatabases();
    const post = await cms.forTenant('acme').collection('posts').create({ title: 'Mine' });

    await expect(
      cms.forTenant('globex').collection('posts').update(post.id, { title: 'Stolen' }),
    ).rejects.toMatchObject({ code: 'CMS_NOT_FOUND' });

    await expect(cms.forTenant('globex').collection('posts').delete(post.id)).rejects.toMatchObject(
      {
        code: 'CMS_NOT_FOUND',
      },
    );
  });

  test('overrideAccess does not cross a connection either', async () => {
    const { cms } = await twoDatabases();
    const post = await cms.forTenant('acme').collection('posts').create({ title: 'Acme only' });

    const globex = cms.forTenant('globex').collection('posts');
    expect(await globex.findByID(post.id, { overrideAccess: true })).toBeNull();
    expect((await globex.find({}, { overrideAccess: true })).docs).toHaveLength(0);
  });

  test('the null tenant answers on the default connection', async () => {
    const { cms, acme } = await twoDatabases();

    await cms.collection('posts').create({ title: 'Default connection' });

    const rows = await acme.db('cms_posts').select('title');
    expect(rows.map((row: { title: string }) => row.title)).toEqual(['Default connection']);
  });

  test('repoContext follows the scope it is asked from', async () => {
    const { cms, acme, globex } = await twoDatabases();

    expect(cms.forTenant('acme').repoContext().client).toBe(acme.client);
    expect(cms.forTenant('globex').repoContext().client).toBe(globex.client);
    // A token is resolved against the base instance, which is the default connection.
    expect(cms.repoContext().client).toBe(acme.client);
  });
});
