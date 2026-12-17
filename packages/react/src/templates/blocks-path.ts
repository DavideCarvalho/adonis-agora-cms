import type { AdminField } from '../types.js';

/**
 * `layout[1].items[0].title` -> ['layout', '1', 'items', '0', 'title'].
 *
 * Array indices are just segments, so the same walk works for root fields, rows and
 * blocks nested inside blocks.
 */
export function pathSegments(path: string): string[] {
  return path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
}

export type BlocksAtPath = {
  /** The blocks field that owns the path. */
  field: AdminField;
  /** Its rows, straight from the document. */
  rows: Record<string, unknown>[];
};

/**
 * The blocks field at `path`, with its rows.
 *
 * `layout[0].itens` walks the document: the top-level `layout` field, row 0, that row's
 * block definition, then the `itens` field inside it. Returns `null` when the path ends
 * on an index (a block, not a blocks field), on a field that is not `blocks`, on a
 * missing row, or on a row whose type has no definition.
 *
 * The visual editor needs this to select a block inside a block from a click on the
 * canvas: the bridge reports `layout[0].itens[1]`, and the inspector must read the rows
 * of `layout[0].itens`, not of `layout`.
 */
export function blocksAtPath(
  values: Record<string, unknown>,
  fields: readonly AdminField[],
  path: string,
): BlocksAtPath | null {
  const segments = pathSegments(path);
  if (segments.length === 0) return null;

  let value: unknown = values;
  let scope: readonly AdminField[] = fields;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index] as string;

    if (/^\d+$/.test(segment)) {
      value = Array.isArray(value) ? value[Number(segment)] : undefined;
      continue;
    }

    const field = scope.find((item) => item.name === segment);
    if (!field) return null;

    const next = (value as Record<string, unknown> | undefined)?.[segment];

    if (field.type !== 'blocks' || !Array.isArray(next)) return null;

    if (index === segments.length - 1) {
      return { field, rows: next as Record<string, unknown>[] };
    }

    const rowIndex = Number(segments[index + 1]);
    if (!Number.isInteger(rowIndex)) return null;

    const row = next[rowIndex] as Record<string, unknown> | undefined;
    const definition = field.blocks?.find((item) => item.slug === row?.type);
    if (!row || !definition) return null;

    value = row;
    scope = definition.fields;
    // The index belongs to the field just walked into.
    index += 1;
  }

  return null;
}
