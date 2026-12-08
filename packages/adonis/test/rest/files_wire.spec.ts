import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { collection, defineConfig, fields, global } from '../../src/index.js';
import type { Cms } from '../../src/local_api/index.js';
import { createCms } from '../../src/local_api/index.js';
import {
  handleCollectionCreate,
  handleCollectionDelete,
  handleCollectionFind,
  handleCollectionFindOne,
  handleCollectionUpdate,
  handleGlobalGet,
  handleGlobalUpdate,
} from '../../src/rest/handlers.js';
import { splitFrontmatter } from '../../src/storage/files/frontmatter.js';

/**
 * The REST layer is written against the Local API, not against SQL. This drives the same handlers
 * the routes use against a files-backed CMS, so "the API is unchanged" is a test and not a claim.
 */
const config = defineConfig({
  storage: 'files',
  files: { git: false },
  collections: [
    collection('posts', {
      admin: { useAsTitle: 'title' },
      versions: { drafts: true },
      fields: [
        fields.text('title', { required: true }),
        fields.slug('slug', { from: 'title', unique: true }),
        fields.markdown('body'),
        fields.date('publishedAt'),
      ],
    }),
  ],
  globals: [global('site_settings', { fields: [fields.text('siteName')] })],
});

const base = { params: {}, query: {}, body: undefined } as const;

let root: string;
let cms: Cms<typeof config>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cms-rest-files-'));
  cms = createCms({ config, root, user: { id: 'u1' } });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('REST on the files store', () => {
  test('creates, reads, updates and deletes through the same handlers', async () => {
    const created = await handleCollectionCreate(cms, {
      ...base,
      params: { slug: 'posts' },
      body: { title: 'Hello World', body: 'First post', publishedAt: '2026-01-15T10:00:00.000Z' },
    });

    expect(created.status).toBe(201);
    const doc = created.body as { id: string; slug: string; body: string };
    expect(doc.id).toBe('hello-world');
    expect(doc.slug).toBe('hello-world');
    expect(doc.body).toBe('First post');

    // The file is what the request produced.
    const entry = splitFrontmatter(await readFile(join(root, 'posts', 'hello-world.md'), 'utf8'));
    expect(entry.data.title).toBe('Hello World');
    expect(entry.body).toBe('First post');

    const one = await handleCollectionFindOne(cms, {
      ...base,
      params: { slug: 'posts', id: 'hello-world' },
    });
    expect(one.status).toBe(200);

    const list = await handleCollectionFind(cms, {
      ...base,
      params: { slug: 'posts' },
      query: { sort: '-publishedAt' },
    });
    expect(list.status).toBe(200);
    expect((list.body as { data: unknown[] }).data).toHaveLength(1);

    const updated = await handleCollectionUpdate(cms, {
      ...base,
      params: { slug: 'posts', id: 'hello-world' },
      body: { body: 'Edited' },
    });
    expect(updated.status).toBe(200);

    const deleted = await handleCollectionDelete(cms, {
      ...base,
      params: { slug: 'posts', id: 'hello-world' },
    });
    expect(deleted.status).toBe(204);
  });

  test('the filter wire format lands on the in-memory query', async () => {
    await handleCollectionCreate(cms, {
      ...base,
      params: { slug: 'posts' },
      body: { title: 'Alpha' },
    });
    await handleCollectionCreate(cms, {
      ...base,
      params: { slug: 'posts' },
      body: { title: 'Beta' },
    });

    const filtered = await handleCollectionFind(cms, {
      ...base,
      params: { slug: 'posts' },
      query: { filter: { title: { contains: 'lph' } } },
    });

    expect(filtered.status).toBe(200);
    const docs = (filtered.body as { data: { id: string }[] }).data;
    expect(docs.map((doc) => doc.id)).toEqual(['alpha']);
  });

  test('globals answer through the same handlers', async () => {
    const updated = await handleGlobalUpdate(cms, {
      ...base,
      params: { slug: 'site_settings' },
      body: { siteName: 'Agora' },
    });
    expect(updated.status).toBe(200);

    const read = await handleGlobalGet(cms, { ...base, params: { slug: 'site_settings' } });
    expect(read.status).toBe(200);
    expect((read.body as { siteName: string }).siteName).toBe('Agora');
  });
});
