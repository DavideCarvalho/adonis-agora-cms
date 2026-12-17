import { describe, expect, it } from 'vitest';
import {
  documentLabel,
  type PaletteBlock,
  paletteEntries,
  referenceTarget,
} from '../src/templates/palette.js';
import type { AdminDocument } from '../src/types.js';

const referencia: PaletteBlock = {
  slug: 'componente',
  labels: { singular: 'Componente' },
  fields: [{ type: 'relation', name: 'referencia', relationTo: 'componentes' }],
};

const texto: PaletteBlock = {
  slug: 'paragrafo',
  labels: { singular: 'Texto' },
  fields: [{ type: 'richText', name: 'texto' }],
};

const cartao: AdminDocument = { id: 'cartao-de-destaque', nome: 'Cartão de destaque' };
const aviso: AdminDocument = { id: 'aviso', nome: 'Aviso' };

describe('referenceTarget', () => {
  it('reads the field and the collection of a block that is only a relation', () => {
    expect(referenceTarget(referencia)).toEqual({
      field: 'referencia',
      collection: 'componentes',
    });
  });

  it('ignores a block with anything besides the relation', () => {
    const comTitulo: PaletteBlock = {
      slug: 'depoimentos',
      fields: [
        { type: 'text', name: 'titulo' },
        { type: 'relation', name: 'referencia', relationTo: 'componentes' },
      ],
    };

    expect(referenceTarget(comTitulo)).toBeNull();
  });

  it('ignores a relation that holds many documents', () => {
    const muitos: PaletteBlock = {
      slug: 'lista',
      fields: [{ type: 'relation', name: 'referencia', relationTo: 'componentes', hasMany: true }],
    };

    expect(referenceTarget(muitos)).toBeNull();
  });
});

describe('paletteEntries', () => {
  const labelOf = (definition: PaletteBlock) =>
    String((definition.labels as { singular: string }).singular);

  it('lists one entry per document, already pointing at it', () => {
    const entries = paletteEntries(
      [texto, referencia],
      () => [cartao, aviso],
      () => 'nome',
      labelOf,
    );

    expect(entries.map((entry) => entry.label)).toEqual(['Texto', 'Cartão de destaque', 'Aviso']);
    expect(entries[1]?.block).toEqual({ referencia: 'cartao-de-destaque' });
    expect(entries[2]?.slug).toBe('componente');
  });

  it('keeps the block itself when the collection is still empty', () => {
    const entries = paletteEntries(
      [referencia],
      () => [],
      () => 'nome',
      labelOf,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe('Componente');
    expect(entries[0]?.block).toBeUndefined();
  });

  it('leaves the palette empty for a collection that is still loading', () => {
    const entries = paletteEntries(
      [referencia],
      () => null,
      () => 'nome',
      labelOf,
    );

    expect(entries).toEqual([]);
  });

  it('never reuses a key across documents', () => {
    const entries = paletteEntries(
      [referencia],
      () => [cartao, aviso],
      () => 'nome',
      labelOf,
    );
    const keys = new Set(entries.map((entry) => entry.key));

    expect(keys.size).toBe(entries.length);
  });
});

describe('documentLabel', () => {
  it('uses the configured title field, then the usual ones, then the id', () => {
    expect(documentLabel({ id: 'x', nome: 'Nome', titulo: 'Título' }, 'nome')).toBe('Nome');
    expect(documentLabel({ id: 'x', nome: 'Nome', titulo: 'Título' })).toBe('Título');
    expect(documentLabel({ id: 'x', nome: 'Nome' })).toBe('Nome');
    expect(documentLabel({ id: 'x' })).toBe('x');
  });
});
