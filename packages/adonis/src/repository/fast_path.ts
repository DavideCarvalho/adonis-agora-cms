import type { TableSpec } from '../schema/types.js';
import type { RepoContext, Row, WriteRows } from './document.js';
import { ident, placeholders } from './sql.js';

/**
 * Postgres fast paths for the hot document paths.
 *
 * Postgres can return a document and its whole child tree in one statement (JSON aggregation) and
 * apply a write and its child rows in one data-modifying CTE. The other engines keep the portable
 * multi-statement composition; they produce the same documents and rows.
 */
export function supportsJsonChildren(ctx: RepoContext): boolean {
  return ctx.engine === 'pg';
}

export function supportsWriteFastPath(ctx: RepoContext): boolean {
  return ctx.engine === 'pg' && ctx.spec.idKind === 'uuid';
}

export type ChildColumn = {
  alias: string;
  table: TableSpec;
  sql: string;
  children: ChildColumn[];
};

/** SELECT-list expressions that embed every child table of `parentTable`, recursively. */
export function buildChildColumns(
  ctx: RepoContext,
  parentTable: TableSpec,
  parentRef: string,
): { columns: ChildColumn[]; bindings: unknown[] } {
  const bindings: unknown[] = [];
  const counter = { n: 0 };
  const columns = childColumns(ctx, parentTable, parentRef, counter, bindings);
  return { columns, bindings };
}

function childColumns(
  ctx: RepoContext,
  parentTable: TableSpec,
  parentRef: string,
  counter: { n: number },
  bindings: unknown[],
): ChildColumn[] {
  const result: ChildColumn[] = [];
  for (const child of ctx.spec.tables) {
    if (child.kind !== 'child' || child.owner !== parentTable.name) continue;
    const alias = `__cms_c${counter.n++}`;
    const quoted = ident(alias, ctx.engine);
    // Nested subqueries appear inside this subquery's SELECT list, so their bindings come first.
    const nested = childColumns(
      ctx,
      child,
      `${quoted}.${ident('id', ctx.engine)}`,
      counter,
      bindings,
    );
    let rowExpr = `to_jsonb(${quoted})`;
    for (const node of nested) {
      rowExpr = `(${rowExpr} || jsonb_build_object('${node.alias}', ${node.sql}))`;
    }
    const conditions = [`${quoted}.${ident('_parent_id', ctx.engine)} = ${parentRef}`];
    const tenant = ctx.spec.tenancy.column;
    if (tenant) {
      const column = `${quoted}.${ident(tenant, ctx.engine)}`;
      if (ctx.tenant === null) conditions.push(`${column} is null`);
      else {
        conditions.push(`${column} = ?`);
        bindings.push(ctx.tenant);
      }
    }
    const sql = `(select coalesce(jsonb_agg(${rowExpr} order by ${quoted}.${ident('_order', ctx.engine)} asc), '[]'::jsonb) from ${ident(child.name, ctx.engine)} as ${quoted} where ${conditions.join(' and ')})`;
    result.push({ alias, table: child, sql, children: nested });
  }
  return result;
}

/** Rebuilds `loadChildTree`'s `table -> parentId -> rows` map from the JSON columns. */
export function extractChildren(
  columns: readonly ChildColumn[],
  rows: Row[],
): Map<string, Map<string, Row[]>> {
  const result = new Map<string, Map<string, Row[]>>();
  collectChildren(columns, rows, result);
  return result;
}

function collectChildren(
  columns: readonly ChildColumn[],
  rows: Row[],
  result: Map<string, Map<string, Row[]>>,
): void {
  for (const row of rows) {
    for (const column of columns) {
      const raw = row[column.alias];
      delete row[column.alias];
      const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!Array.isArray(list)) continue;
      let byParent = result.get(column.table.name);
      if (!byParent) {
        byParent = new Map<string, Row[]>();
        result.set(column.table.name, byParent);
      }
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const childRow = item as Row;
        collectChildren(column.children, [childRow], result);
        const key = String(childRow._parent_id);
        const existing = byParent.get(key);
        if (existing) existing.push(childRow);
        else byParent.set(key, [childRow]);
      }
    }
  }
}

/* ------------------------------------------------------------------- writes */

const MAX_PARAMS = 30_000;

function childInsert(
  ctx: RepoContext,
  table: TableSpec,
  rows: readonly Row[],
  bindings: unknown[],
): string | null {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]
    .filter((key) => key !== '__nested')
    .filter((key) => rows.some((row) => row[key] !== undefined));
  const tuples: string[] = [];
  for (const row of rows) {
    const tuple: string[] = [];
    for (const column of columns) {
      tuple.push('?');
      bindings.push(row[column] === undefined ? null : row[column]);
    }
    tuples.push(`(${tuple.join(', ')})`);
  }
  return `insert into ${ident(table.name, ctx.engine)} (${columns.map((name) => ident(name, ctx.engine)).join(', ')}) values ${tuples.join(', ')}`;
}

function childParamCount(rows: WriteRows): number {
  let total = 0;
  for (const child of rows.children) {
    const columns = [...new Set(child.rows.flatMap((row) => Object.keys(row)))].filter(
      (key) => key !== '__nested',
    );
    total += columns.length * child.rows.length;
  }
  return total;
}

/** One statement that inserts the root row and every child row (Postgres, uuid ids). */
export function buildInsertStatement(
  ctx: RepoContext,
  table: TableSpec,
  rows: WriteRows,
): { sql: string; bindings: unknown[] } | null {
  if (!supportsWriteFastPath(ctx)) return null;
  const rootColumns = Object.keys(rows.root).filter((key) => rows.root[key] !== undefined);
  if (rootColumns.length + childParamCount(rows) > MAX_PARAMS) return null;

  const bindings: unknown[] = rootColumns.map((key) => rows.root[key]);
  let sql = `with ${ident('__root', ctx.engine)} as (insert into ${ident(table.name, ctx.engine)} (${rootColumns.map((name) => ident(name, ctx.engine)).join(', ')}) values (${placeholders(rootColumns.length)}) returning ${ident('id', ctx.engine)})`;

  let index = 0;
  for (const child of rows.children) {
    const childTable = ctx.spec.tables.find((item) => item.name === child.table);
    if (!childTable) return null;
    const insert = childInsert(ctx, childTable, child.rows, bindings);
    if (!insert) return null;
    sql += `, ${ident(`__c${index++}`, ctx.engine)} as (${insert})`;
  }

  sql += ` select ${ident('id', ctx.engine)} from ${ident('__root', ctx.engine)}`;
  return { sql, bindings };
}

/**
 * One statement that replaces the root row's children and updates the root row (Postgres, uuid
 * ids). Direct child tables are deleted; their nested tables cascade. Every child row is then
 * inserted with the ids `buildWriteRows` generated.
 */
export function buildUpdateStatement(
  ctx: RepoContext,
  table: TableSpec,
  id: string,
  rows: WriteRows,
): { sql: string; bindings: unknown[] } | null {
  if (!supportsWriteFastPath(ctx)) return null;

  const columns = Object.keys(rows.root).filter(
    (key) => rows.root[key] !== undefined && key !== 'id' && key !== 'created_at',
  );
  const direct = ctx.spec.tables.filter(
    (item) => item.kind === 'child' && item.owner === table.name,
  );
  if (direct.length + columns.length + 1 + childParamCount(rows) > MAX_PARAMS) return null;

  const bindings: unknown[] = [];
  const ctes: string[] = [];
  let index = 0;

  for (const child of direct) {
    const alias = `__d${index++}`;
    ctes.push(
      `${ident(alias, ctx.engine)} as (delete from ${ident(child.name, ctx.engine)} where ${ident('_parent_id', ctx.engine)} = ?)`,
    );
    bindings.push(id);
  }

  const setSql = columns.map((name) => `${ident(name, ctx.engine)} = ?`).join(', ');
  bindings.push(...columns.map((name) => rows.root[name]), id);
  ctes.push(
    `${ident('__root', ctx.engine)} as (update ${ident(table.name, ctx.engine)} set ${setSql} where ${ident('id', ctx.engine)} = ? returning ${ident('id', ctx.engine)})`,
  );

  for (const child of rows.children) {
    const childTable = ctx.spec.tables.find((item) => item.name === child.table);
    if (!childTable) return null;
    const insert = childInsert(ctx, childTable, child.rows, bindings);
    if (!insert) return null;
    ctes.push(`${ident(`__i${index++}`, ctx.engine)} as (${insert})`);
  }

  const sql = `with ${ctes.join(', ')} select ${ident('id', ctx.engine)} from ${ident('__root', ctx.engine)}`;
  return { sql, bindings };
}
