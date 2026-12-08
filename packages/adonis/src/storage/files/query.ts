/**
 * In-memory querying for the `files` store.
 *
 * It mirrors `repository/crud.ts`: the same `where` shapes (`{ and }`, `{ or }`, an operator
 * object or a bare value), the same operators, the same treatment of a field hidden by
 * `access.read` (a filter on it matches nothing), and the same page limit. A list request written
 * against the SQL store therefore returns the same documents here.
 *
 * The one diagram difference is nesting: SQL maps `layout.heading` to a child table and filters
 * with `exists`, while here the path fans out over arrays in memory. A row matches when **any**
 * resolved value matched, which is what `exists` means.
 */
import type { FindResult } from '../../repository/crud.js';

export type QueryInput = {
  where?: Record<string, unknown> | undefined;
  sort?: string | undefined;
  limit?: number | undefined;
  page?: number | undefined;
  deleted?: boolean | undefined;
};

export type QueryOptions = {
  /** `versions.drafts` for the collection. */
  drafts: boolean;
  /** The caller asked for drafts (`?draft=true`). */
  includeDrafts: boolean;
  /** Fields the caller cannot read: a filter on one matches nothing. */
  hidden: ReadonlySet<string>;
};

export const MAX_LIMIT = 200;

export function runQuery(
  docs: Record<string, unknown>[],
  query: QueryInput,
  options: QueryOptions,
): FindResult {
  const limit = Math.max(1, Math.min(query.limit ?? 20, MAX_LIMIT));
  const page = Math.max(1, query.page ?? 1);

  const matched = docs.filter((doc) => {
    if (options.drafts && !options.includeDrafts && doc._status !== 'published') return false;
    if (query.where && !matchesWhere(doc, query.where, options.hidden)) return false;
    return true;
  });

  const sorted = sortDocs(matched, query.sort, options.hidden);
  const totalDocs = sorted.length;
  const start = (page - 1) * limit;
  const pageDocs = sorted.slice(start, start + limit);
  const totalPages = Math.max(1, Math.ceil(totalDocs / limit));

  return {
    docs: pageDocs,
    totalDocs,
    limit,
    page,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

/* ---------------------------------------------------------------------- where */

export function matchesWhere(
  doc: Record<string, unknown>,
  where: Record<string, unknown>,
  hidden: ReadonlySet<string>,
): boolean {
  for (const [field, value] of Object.entries(where)) {
    if (!matchesEntry(doc, field, value, hidden)) return false;
  }
  return true;
}

function matchesEntry(
  doc: Record<string, unknown>,
  field: string,
  value: unknown,
  hidden: ReadonlySet<string>,
): boolean {
  if (field === 'and' || field === 'or') {
    const items = Array.isArray(value) ? value : [];
    if (items.length === 0) return field === 'and';
    const results = items.map((item) =>
      matchesWhere(doc, (item ?? {}) as Record<string, unknown>, hidden),
    );
    return field === 'and' ? results.every(Boolean) : results.some(Boolean);
  }

  // The workflow column is not a field, but the panel filters its list by it.
  if (field === '_status') {
    const expected = isOperatorObject(value) ? (value as Record<string, unknown>).equals : value;
    return equals(doc._status, String(expected ?? ''));
  }

  const root = field.split('.')[0] ?? field;
  // SQL answers `1 = 0`: a filter on a field the caller cannot read must not narrow the result.
  if (hidden.has(root)) return false;

  const values = resolveValues(doc, field);

  if (isOperatorObject(value)) {
    return Object.entries(value as Record<string, unknown>).every(([operator, operand]) =>
      applyOperator(values, operator, operand),
    );
  }

  return values.some((item) => equals(item, value));
}

function isOperatorObject(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Date) {
    return false;
  }
  return true;
}

/**
 * Every value a dotted path reaches, fanning out over arrays.
 *
 * `layout.heading` with `layout` an array yields one entry per block.
 */
export function resolveValues(doc: Record<string, unknown>, path: string): unknown[] {
  const segments = path.split('.').filter(Boolean);
  let current: unknown[] = [doc];

  for (const segment of segments) {
    const next: unknown[] = [];
    for (const item of current) {
      if (Array.isArray(item)) {
        for (const element of item) {
          if (element && typeof element === 'object') {
            next.push((element as Record<string, unknown>)[segment]);
          }
        }
        continue;
      }
      if (item && typeof item === 'object') {
        next.push((item as Record<string, unknown>)[segment]);
      }
    }
    current = next;
  }

  return current.filter((item) => item !== undefined);
}

/* ------------------------------------------------------------------ operators */

function applyOperator(values: unknown[], operator: string, operand: unknown): boolean {
  switch (operator) {
    case 'equals':
      return values.some((item) => equals(item, operand));

    case 'not_equals':
      if (operand === null) return values.some((item) => item !== null && item !== undefined);
      return values.length === 0 || values.some((item) => !equals(item, operand));

    case 'greater_than':
      return values.some((item) => ordered(item, operand) > 0);
    case 'greater_than_equal':
      return values.some((item) => ordered(item, operand) >= 0);
    case 'less_than':
      return values.some((item) => ordered(item, operand) < 0);
    case 'less_than_equal':
      return values.some((item) => ordered(item, operand) <= 0);

    case 'in':
    case 'not_in': {
      const list = Array.isArray(operand) ? operand : [operand];
      if (list.length === 0) return operator === 'not_in';
      const hit = values.some((item) => list.some((candidate) => equals(item, candidate)));
      return operator === 'in' ? hit : !hit;
    }

    case 'like':
      return values.some((item) => typeof item === 'string' && likePattern(operand).test(item));
    case 'not_like':
      return (
        values.length === 0 ||
        values.some((item) => typeof item !== 'string' || !likePattern(operand).test(item))
      );

    case 'contains':
      return values.some((item) => textOf(item).includes(String(operand)));
    case 'not_contains':
      return values.length === 0 || values.some((item) => !textOf(item).includes(String(operand)));

    case 'icontains': {
      const needle = fold(String(operand));
      return values.some((item) => fold(textOf(item)).includes(needle));
    }

    case 'starts_with':
      return values.some((item) => textOf(item).startsWith(String(operand)));
    case 'ends_with':
      return values.some((item) => textOf(item).endsWith(String(operand)));

    case 'is_null':
      return values.length === 0 || values.some((item) => item === null);
    case 'is_not_null':
      return values.some((item) => item !== null);

    // An unknown operator matches nothing, like `compileOperator` returning no condition.
    default:
      return false;
  }
}

/** SQL `like`: `%` is any run of characters, `_` is one. */
function likePattern(operand: unknown): RegExp {
  const pattern = String(operand);
  let source = '';
  for (const character of pattern) {
    if (character === '%') source += '.*';
    else if (character === '_') source += '.';
    else source += character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 's');
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function equals(left: unknown, right: unknown): boolean {
  if (left === null || left === undefined) return right === null || right === undefined;
  if (right === null || right === undefined) return false;

  if (left instanceof Date || right instanceof Date) {
    const a = toTime(left);
    const b = toTime(right);
    if (a === null || b === null) return false;
    return a === b;
  }

  if (typeof left === 'object' || typeof right === 'object') {
    return JSON.stringify(left) === JSON.stringify(right);
  }

  // `1 = '1'` is true in SQL; a filter value often arrives as a string.
  if (typeof left === 'number' && typeof right === 'string') return String(left) === right;
  if (typeof left === 'boolean' && typeof right === 'string') return String(left) === right;

  return left === right;
}

function toTime(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = new Date(value).getTime();
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** -1/0/1 for sorting and for the comparison operators. */
export function ordered(left: unknown, right: unknown): number {
  const a = rank(left);
  const b = rank(right);

  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function rank(value: unknown): number | string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return String(value);
}

/* --------------------------------------------------------------------- sorting */

export function sortDocs(
  docs: Record<string, unknown>[],
  sort: string | undefined,
  hidden: ReadonlySet<string>,
): Record<string, unknown>[] {
  if (!sort) return docs;

  const keys = sort
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) =>
      item.startsWith('-')
        ? { path: item.slice(1), direction: -1 as const }
        : { path: item, direction: 1 as const },
    )
    // A sort on a hidden field would leak it by ordering, so it is ignored, like SQL refuses it.
    .filter((key) => !hidden.has(key.path.split('.')[0] ?? key.path));

  if (keys.length === 0) return docs;

  return [...docs].sort((left, right) => {
    for (const key of keys) {
      const a = firstValue(resolveValues(left, key.path));
      const b = firstValue(resolveValues(right, key.path));
      const comparison = ordered(a, b);
      if (comparison !== 0) return comparison * key.direction;
    }
    return 0;
  });
}

function firstValue(values: unknown[]): unknown {
  return values.length > 0 ? values[0] : null;
}
