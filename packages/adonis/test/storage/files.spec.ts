import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collection, defineConfig, fields, global } from '../../src/index.js';
import { createCms } from '../../src/local_api/index.js';
import { splitFrontmatter } from '../../src/storage/files/frontmatter.js';
import { createTestFilesCms } from '../../src/testing/create_test_files_cms.js';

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
        fields.select('status', {
          options: [
            { label: 'Draft', value: 'draft' },
            { label: 'Live', value: 'live' },
          ],
          defaultValue: 'draft',
        }),
        fields.date('publishedAt'),
        fields.checkbox('featured'),
        fields.array('tags', { fields: [fields.text('label')] }),
        fields.group('seo', { fields: [fields.text('description')] }),
        fields.blocks('layout', {
          blocks: [{ slug: 'hero', fields: [fields.text('heading')] }],
        }),
      ],
    }),
    collection('pages', {
      admin: { useAsTitle: 'title' },
      softDelete: true,
      access: {
        create: ({ user }) => user !== null,
      },
      fields: [
        fields.text('title', { required: true }),
        fields.slug('slug', { from: 'title' }),
        fields.text('secret', { access: { read: ({ user }) => user !== null } }),
      ],
    }),
  ],
  globals: [global('site_settings', { fields: [fields.text('siteName')] })],
});

let root: string;

async function setup(options: { user?: unknown } = {}) {
  root = await mkdtemp(join(tmpdir(), 'cms-files-'));
  const cms = createCms({
    config,
    root,
    user: 'user' in options ? options.user : { id: 'u1' },
  });
  return cms;
}

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe('files store — writing', () => {
  test('writes one Markdown file: frontmatter for the fields, body for the markdown field', async () => {
    const cms = await setup();

    const post = await cms.collection('posts').create({
      title: 'Hello, world',
      body: 'The first post.',
      tags: [{ label: 'adonis' }],
      seo: { description: 'A post' },
    });

    expect(post.id).toBe('hello-world');
    expect(post.slug).toBe('hello-world');

    const text = await readFile(join(root, 'posts', 'hello-world.md'), 'utf8');
    const entry = splitFrontmatter(text);

    expect(entry.data).toMatchObject({
      _status: 'published',
      title: 'Hello, world',
      slug: 'hello-world',
      tags: [{ label: 'adonis' }],
      seo: { description: 'A post' },
    });
    expect(entry.body.trim()).toBe('The first post.');
  });

  test('creates as a draft when asked, and the status is a frontmatter key', async () => {
    const cms = await setup();

    const post = await cms.collection('posts').create({ title: 'WIP' }, { draft: true });
    expect(post._status).toBe('draft');

    const entry = splitFrontmatter(await readFile(join(root, 'posts', 'wip.md'), 'utf8'));
    expect(entry.data._status).toBe('draft');
  });

  test('refuses a second document with the same slug', async () => {
    const cms = await setup();
    await cms.collection('posts').create({ title: 'Same' });

    await expect(cms.collection('posts').create({ title: 'Same' })).rejects.toMatchObject({
      code: 'CMS_VALIDATION',
      fields: { slug: expect.any(String) },
    });
  });

  test('keeps file names safe: a traversal id never reaches the disk', async () => {
    const cms = await setup();

    await expect(
      cms.collection('posts').create({ title: 'x', slug: '../../etc/passwd' }),
    ).rejects.toMatchObject({
      code: 'CMS_VALIDATION',
      fields: { slug: expect.any(String) },
    });

    await expect(readdir(join(root, 'posts'))).rejects.toThrow();
  });
});

describe('files store — reading', () => {
  test('round-trips every field shape', async () => {
    const cms = await setup();

    const created = await cms.collection('posts').create({
      title: 'Round trip',
      body: 'Body text',
      publishedAt: new Date('2026-01-15T10:00:00.000Z'),
      featured: true,
      tags: [{ label: 'a' }, { label: 'b' }],
      seo: { description: 'desc' },
      layout: [{ type: 'hero', heading: 'Hi' }],
    });

    const read = await cms.collection('posts').findByID(String(created.id));

    expect(read).not.toBeNull();
    expect(read?.body).toBe('Body text');
    expect(read?.featured).toBe(true);
    expect(read?.publishedAt).toEqual(new Date('2026-01-15T10:00:00.000Z'));
    expect(read?.tags).toEqual([
      { id: expect.any(String), label: 'a' },
      { id: expect.any(String), label: 'b' },
    ]);
    expect(read?.seo).toEqual({ description: 'desc' });
    expect(read?.layout).toHaveLength(1);
    expect(read?.layout[0]).toMatchObject({ type: 'hero', heading: 'Hi' });
  });

  test('reads a file written by hand, without frontmatter', async () => {
    const cms = await setup();
    await mkdir(join(root, 'posts'), { recursive: true });
    await writeFile(join(root, 'posts', 'hand-written.md'), 'Just a body.\n', 'utf8');

    const read = await cms.collection('posts').findByID('hand-written', { draft: true });

    expect(read?.body).toBe('Just a body.');
    expect(read?._status).toBe('draft');
  });

  test('hides drafts unless they are asked for', async () => {
    const cms = await setup();
    await cms.collection('posts').create({ title: 'Live one' });
    await cms.collection('posts').create({ title: 'Draft one' }, { draft: true });

    const published = await cms.collection('posts').find();
    expect(published.docs.map((doc) => doc.id)).toEqual(['live-one']);

    const withDrafts = await cms.collection('posts').find({ draft: true });
    expect(withDrafts.docs.map((doc) => doc.id).sort()).toEqual(['draft-one', 'live-one']);
  });

  test('a missing id, or one that is not a slug, is simply not found', async () => {
    const cms = await setup();
    await expect(cms.collection('posts').findByID('nope')).resolves.toBeNull();
    await expect(cms.collection('posts').findByID('../../etc/passwd')).resolves.toBeNull();
  });

  test('filters, sorts and pages in memory', async () => {
    const cms = await setup();
    await cms.collection('posts').create({ title: 'Alpha', publishedAt: new Date('2026-01-01') });
    await cms.collection('posts').create({ title: 'Beta', publishedAt: new Date('2026-02-01') });
    await cms.collection('posts').create({ title: 'Gamma', publishedAt: new Date('2026-03-01') });

    const filtered = await cms.collection('posts').find({
      where: { title: { contains: 'et' } },
    });
    expect(filtered.docs.map((doc) => doc.id)).toEqual(['beta']);

    const sorted = await cms.collection('posts').find({ sort: '-publishedAt' });
    expect(sorted.docs.map((doc) => doc.id)).toEqual(['gamma', 'beta', 'alpha']);

    const page = await cms.collection('posts').find({ sort: 'title', limit: 2, page: 2 });
    expect(page.docs.map((doc) => doc.id)).toEqual(['gamma']);
    expect(page.totalDocs).toBe(3);
    expect(page.totalPages).toBe(2);
  });
});

describe('files store — updating and deleting', () => {
  test('merges an update and keeps the body of an untouched field', async () => {
    const cms = await setup();
    await cms.collection('posts').create({ title: 'Original', body: 'Kept' });

    const updated = await cms.collection('posts').update('original', { featured: true });

    expect(updated?.featured).toBe(true);
    expect(updated?.body).toBe('Kept');

    const entry = splitFrontmatter(await readFile(join(root, 'posts', 'original.md'), 'utf8'));
    expect(entry.body.trim()).toBe('Kept');
  });

  test('a slug change renames the file', async () => {
    const cms = await setup();
    await cms.collection('posts').create({ title: 'Before' });

    await cms.collection('posts').update('before', { slug: 'after' });

    const names = await readdir(join(root, 'posts'));
    expect(names).toEqual(['after.md']);
    await expect(cms.collection('posts').findByID('before')).resolves.toBeNull();
  });

  test('publishing flips _status in the file', async () => {
    const cms = await setup();
    await cms.collection('posts').create({ title: 'Draft' }, { draft: true });

    await cms.collection('posts').publish('draft');

    const entry = splitFrontmatter(await readFile(join(root, 'posts', 'draft.md'), 'utf8'));
    expect(entry.data._status).toBe('published');
  });

  test('a soft delete moves the file to the trash, and restore brings it back', async () => {
    const cms = await setup();
    await cms.collection('pages').create({ title: 'Temporary' });

    await cms.collection('pages').delete('temporary');

    await expect(readFile(join(root, 'pages', 'temporary.md'), 'utf8')).rejects.toThrow();
    const trash = await readdir(join(root, '_trash', 'pages'));
    expect(trash).toEqual(['temporary.md']);

    await cms.collection('pages').restore('temporary');
    expect(await readdir(join(root, 'pages'))).toEqual(['temporary.md']);
  });
});

describe('files store — the rules apply unchanged', () => {
  test('access.create is enforced', async () => {
    const anonymous = await setup({ user: null });

    await expect(anonymous.collection('pages').create({ title: 'Nope' })).rejects.toThrow(
      /not allowed/,
    );

    const signedIn = await setup({ user: { id: 'u1' } });
    await expect(signedIn.collection('pages').create({ title: 'Yes' })).resolves.toBeTruthy();
  });

  test('a field hidden by access.read is gone from the document and cannot be filtered on', async () => {
    const cms = await setup();
    await cms.collection('pages').create({ title: 'Private', secret: 'shh' });

    const asOwner = await cms
      .collection('pages')
      .findOne({ where: { title: { equals: 'Private' } } });
    expect(asOwner?.secret).toBe('shh');

    const asAnonymous = cms
      .as(null)
      .collection('pages')
      .findOne({ where: { title: { equals: 'Private' } } });
    expect((await asAnonymous)?.secret).toBeUndefined();

    // Filtering on it must not narrow the result, or its value leaks by elimination.
    const filtered = await cms
      .as(null)
      .collection('pages')
      .find({ where: { secret: { equals: 'shh' } } });
    expect(filtered.docs).toHaveLength(0);
  });

  test('validation rejects a missing required field before anything is written', async () => {
    const cms = await setup();

    await expect(cms.collection('posts').create({ body: 'no title' })).rejects.toMatchObject({
      code: 'CMS_VALIDATION',
      fields: { title: expect.any(String) },
    });
    await expect(readdir(join(root, 'posts'))).rejects.toThrow();
  });
});

describe('files store — globals', () => {
  test('a global is a single file under _globals', async () => {
    const cms = await setup();

    const settings = await cms.global('site_settings').update({ siteName: 'Agora' });
    expect(settings.siteName).toBe('Agora');

    expect(await readdir(join(root, '_globals'))).toEqual(['site_settings.md']);

    const read = await cms.global('site_settings').get();
    expect(read?.siteName).toBe('Agora');
  });
});

describe('files store — history is git', () => {
  const gitConfig = defineConfig({
    storage: 'files',
    files: { git: true },
    collections: [
      collection('posts', {
        admin: { useAsTitle: 'title' },
        versions: { drafts: true },
        fields: [fields.text('title'), fields.markdown('body')],
      }),
    ],
  });

  const hasGit = (() => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });

  async function commitAll(message: string) {
    git('add', '-A');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-m',
      message,
    );
  }

  test.skipIf(!hasGit)('versions() reads the commit log and version() the snapshot', async () => {
    root = await mkdtemp(join(tmpdir(), 'cms-files-git-'));
    git('init');
    const cms = createCms({ config: gitConfig, root });

    await cms.collection('posts').create({ title: 'History', body: 'First body' });
    await commitAll('first');

    await cms.collection('posts').update('history', { body: 'Second body' });
    await commitAll('second');

    const versions = await cms.collection('posts').versions('history');
    expect(versions.totalDocs).toBe(2);
    expect(versions.docs[0]?.createdBy).toBe('Test');
    expect(versions.docs.map((record) => record.version)).toEqual([2, 1]);
    expect(versions.docs[0]?.isLatest).toBe(true);

    const first = await cms.collection('posts').version('history', 1);
    expect((first?.snapshot as { body?: string })?.body).toBe('First body');
  });

  test.skipIf(!hasGit)('without a work tree it reports no history instead of failing', async () => {
    root = await mkdtemp(join(tmpdir(), 'cms-files-nogit-'));
    const cms = createCms({ config: gitConfig, root });
    await cms.collection('posts').create({ title: 'No history', body: 'x' });

    const versions = await cms.collection('posts').versions('no-history');
    expect(versions).toEqual({ docs: [], totalDocs: 0 });
  });
});

describe('createTestFilesCms', () => {
  test('owns a temporary content directory and rebuilds the instance per scope', async () => {
    const kit = await createTestFilesCms({ config, user: { id: 'u1' } });

    await kit.cms.collection('pages').create({ title: 'From the kit' });
    expect(await readdir(join(kit.root, 'pages'))).toEqual(['from-the-kit.md']);

    kit.actAs(null);
    expect(kit.current().user).toBeNull();
    // `access.create` needs a user, so the rebuilt instance refuses what the first one allowed.
    await expect(kit.cms.collection('pages').create({ title: 'No user' })).rejects.toThrow(
      /not allowed/,
    );

    const root = kit.root;
    await kit.destroy();
    await expect(readdir(root)).rejects.toThrow();
  });

  test('refuses a config that is not on the files store', async () => {
    await expect(createTestFilesCms({ config: defineConfig({ collections: [] }) })).rejects.toThrow(
      /storage: 'files'/,
    );
  });
});
