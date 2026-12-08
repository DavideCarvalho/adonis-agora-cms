import { describe, expect, it } from 'vitest';
import { blocksAtPath, pathSegments } from '../src/templates/blocks-path.js';
import type { AdminField } from '../src/types.js';

const texto: AdminField = { type: 'text', name: 'texto', label: 'Texto' };
const valor: AdminField = { type: 'text', name: 'valor', label: 'Valor' };

const itens: AdminField = {
  type: 'blocks',
  name: 'itens',
  label: 'Itens',
  blocks: [
    { slug: 'titulo', fields: [texto] },
    { slug: 'numeros', fields: [{ type: 'array', name: 'numeros', fields: [valor] }] },
  ],
};

const layout: AdminField = {
  type: 'blocks',
  name: 'layout',
  label: 'Layout',
  blocks: [
    { slug: 'hero', fields: [itens] },
    { slug: 'sobre', fields: [{ type: 'text', name: 'titulo', label: 'Título' }] },
  ],
};

const fields: AdminField[] = [layout];

const values = {
  layout: [
    {
      type: 'hero',
      itens: [
        { type: 'titulo', texto: 'Pensar' },
        { type: 'numeros', numeros: [{ valor: '95+' }] },
      ],
    },
    { type: 'sobre', titulo: 'Sobre' },
  ],
};

describe('pathSegments', () => {
  it('splits field names and indices', () => {
    expect(pathSegments('layout[1].items[0].title')).toEqual([
      'layout',
      '1',
      'items',
      '0',
      'title',
    ]);
    expect(pathSegments('titulo')).toEqual(['titulo']);
  });
});

describe('blocksAtPath', () => {
  it('resolves the top-level blocks field', () => {
    const found = blocksAtPath(values, fields, 'layout');

    expect(found?.field.name).toBe('layout');
    expect(found?.rows).toHaveLength(2);
  });

  it('resolves a blocks field inside a block', () => {
    const found = blocksAtPath(values, fields, 'layout[0].itens');

    expect(found?.field.name).toBe('itens');
    expect(found?.rows.map((row) => row.type)).toEqual(['titulo', 'numeros']);
  });

  it('resolves it from inside the nested block itself (the canvas reports the block)', () => {
    // A click on a region posts the block path; the inspector reads its parent's field.
    const found = blocksAtPath(values, fields, 'layout[0].itens');

    expect(found?.rows[1]?.numeros).toEqual([{ valor: '95+' }]);
  });

  it('gives up on a path that is not a blocks field', () => {
    expect(blocksAtPath(values, fields, 'layout[1].titulo')).toBeNull();
    expect(blocksAtPath(values, fields, 'layout[0]')).toBeNull();
    expect(blocksAtPath(values, fields, 'layout[9].itens')).toBeNull();
    expect(blocksAtPath(values, fields, 'nada')).toBeNull();
    expect(blocksAtPath(values, fields, 'layout[5].itens')).toBeNull();
  });
});
