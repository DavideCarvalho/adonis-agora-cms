import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collection, defineConfig, fields } from '../../src/index.js';
import { createTestFilesCms, type TestFilesCms } from '../../src/testing/create_test_files_cms.js';

const config = defineConfig({
  storage: 'files',
  files: { git: false },
  collections: [
    collection('componentes', {
      admin: { useAsTitle: 'nome' },
      fields: [
        fields.text('nome', { required: true }),
        fields.slug('slug', { from: 'nome', unique: true }),
        fields.blocks('conteudo', {
          blocks: [{ slug: 'texto', fields: [fields.text('texto')] }],
        }),
      ],
    }),
    collection('pages', {
      admin: { useAsTitle: 'title' },
      fields: [
        fields.text('title', { required: true }),
        fields.slug('slug', { from: 'title', unique: true }),
        fields.relation('destaque', { relationTo: 'componentes' }),
        fields.blocks('layout', {
          blocks: [
            {
              slug: 'componente',
              fields: [fields.relation('referencia', { relationTo: 'componentes' })],
            },
            { slug: 'hero', fields: [fields.text('heading')] },
          ],
        }),
      ],
    }),
  ],
});

let kit: TestFilesCms<typeof config>;
afterEach(async () => {
  await kit?.destroy();
});

async function seed() {
  kit = await createTestFilesCms({ config });
  const cartao = await kit.cms.collection('componentes').create({ nome: 'Cartão' } as never);
  const orfao = await kit.cms.collection('componentes').create({ nome: 'Órfão' } as never);
  const home = await kit.cms.collection('pages').create({
    title: 'Home',
    layout: [{ type: 'componente', referencia: String(cartao.id) }],
  } as never);
  return { cartao: String(cartao.id), orfao: String(orfao.id), home: String(home.id) };
}

describe('files store referential integrity', () => {
  it('refuses to delete a referenced document, naming the referrer', async () => {
    const { cartao } = await seed();
    await expect(kit.cms.collection('componentes').delete(cartao)).rejects.toThrow(
      /referenced by pages\/home \(layout\[0\]\.referencia\)/,
    );
    // Still there.
    expect(await kit.cms.collection('componentes').findByID(cartao)).not.toBeNull();
  });

  it('finds top-level relation fields too, not only blocks', async () => {
    const { cartao, home } = await seed();
    await kit.cms.collection('pages').update(home, { destaque: cartao } as never);
    await expect(kit.cms.collection('componentes').delete(cartao)).rejects.toThrow(
      /pages\/home \(destaque\)/,
    );
  });

  it('deletes with { force: true } when the caller means it', async () => {
    const { cartao } = await seed();
    await kit.cms.collection('componentes').delete(cartao, { force: true } as never);
    expect(await kit.cms.collection('componentes').findByID(cartao)).toBeNull();
  });

  it('deletes an unreferenced document without fuss', async () => {
    const { orfao } = await seed();
    await kit.cms.collection('componentes').delete(orfao);
    expect(await kit.cms.collection('componentes').findByID(orfao)).toBeNull();
  });

  it('refuses to rename (slug change) a referenced document', async () => {
    const { cartao } = await seed();
    await expect(
      kit.cms.collection('componentes').update(cartao, { slug: 'cartao-novo' } as never),
    ).rejects.toThrow(/would break references from pages\/home/);
    expect(await kit.cms.collection('componentes').findByID(cartao)).not.toBeNull();
    expect(await kit.cms.collection('componentes').findByID('cartao-novo')).toBeNull();
  });
});

describe('files store read cache', () => {
  it('serves a second read without re-reading, and picks up outside edits', async () => {
    const { cartao } = await seed();
    const first = await kit.cms.collection('componentes').findByID(cartao);
    const second = await kit.cms.collection('componentes').findByID(cartao);
    expect(second?.nome).toBe(first?.nome);

    // An edit outside the store (another process, an editor) is picked up via mtime.
    const path = join(kit.root, 'componentes', `${cartao}.md`);
    const text = await readFile(path, 'utf8');
    await writeFile(path, text.replace('nome: Cartão', 'nome: Cartão Editado'), 'utf8');

    const third = await kit.cms.collection('componentes').findByID(cartao);
    expect(third?.nome).toBe('Cartão Editado');
  });

  it('mutating a returned document does not poison the cache', async () => {
    const { cartao } = await seed();
    const doc = (await kit.cms.collection('componentes').findByID(cartao)) as Record<
      string,
      unknown
    >;
    doc.nome = 'Adulterado';
    const again = await kit.cms.collection('componentes').findByID(cartao);
    expect(again?.nome).toBe('Cartão');
  });
});
