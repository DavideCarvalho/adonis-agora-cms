/**
 * Document ↔ entry mapping.
 *
 * The frontmatter holds every field except the body field, which becomes the Markdown body. YAML
 * already expresses arrays, blocks and groups, so those round-trip without a special encoding —
 * that is the whole reason the format is frontmatter and not JSON next to Markdown.
 *
 * Two things are not stored: the row ids of `array`/`blocks` rows (files stay readable; ids are
 * regenerated on read) and anything the CMS computes (`join`, `createdAt`, `updatedAt`).
 */
import { randomUUID } from 'node:crypto';
import type { FieldConfig } from '../../config/types.js';
import type { EntryFile } from './frontmatter.js';

export type MapContext = {
  fields: readonly FieldConfig[];
  /** Field whose value is the body, or `null` when the collection has none. */
  bodyField: string | null;
};

/** Keys that must never come from a document, whatever the YAML says. */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Expands `tabs`/`row`/`collapsible`, which only group fields, into the fields themselves. */
export function flattenFields(fields: readonly FieldConfig[]): FieldConfig[] {
  const output: FieldConfig[] = [];
  for (const field of fields) {
    if (field.type === 'tabs') {
      for (const tab of field.tabs) output.push(...flattenFields(tab.fields));
      continue;
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      output.push(...flattenFields(field.fields));
      continue;
    }
    output.push(field);
  }
  return output;
}

/**
 * The field whose value is the body: the configured one, else the first `markdown` field.
 *
 * A collection with no Markdown field simply has no body, and every field goes to the
 * frontmatter — still a valid entry file.
 */
export function resolveBodyField(
  fields: readonly FieldConfig[],
  configured?: string | undefined,
): string | null {
  const flat = flattenFields(fields);
  if (configured) {
    if (flat.some((field) => field.name === configured)) return configured;
  }
  return flat.find((field) => field.type === 'markdown')?.name ?? null;
}

/* ------------------------------------------------------------------- encoding */

export function toEntry(ctx: MapContext, doc: Record<string, unknown>): EntryFile {
  const data = encodeFields(ctx, ctx.fields, doc);
  const status = doc._status === 'published' ? 'published' : 'draft';
  const body = ctx.bodyField ? asText(doc[ctx.bodyField]) : '';

  return { data: { _status: status, ...data }, body };
}

function encodeFields(
  ctx: MapContext,
  fields: readonly FieldConfig[],
  source: Record<string, unknown>,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};

  for (const field of fields) {
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        Object.assign(output, encodeFields(ctx, tab.fields, source));
      }
      continue;
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      Object.assign(output, encodeFields(ctx, field.fields, source));
      continue;
    }
    if (field.type === 'join' || field.name === ctx.bodyField) continue;
    if (FORBIDDEN_KEYS.has(field.name)) continue;

    const value = source[field.name];
    if (value === undefined) continue;
    output[field.name] = encodeValue(ctx, field, value);
  }

  return output;
}

function encodeValue(ctx: MapContext, field: FieldConfig, value: unknown): unknown {
  if (value === null) return null;

  switch (field.type) {
    case 'date':
      return value instanceof Date ? value.toISOString() : value;

    case 'array':
      return asArray(value).map((row) => encodeFields(ctx, field.fields, asObject(row)));

    case 'blocks':
      return asArray(value).map((row) => {
        const object = asObject(row);
        const type = String(object.type ?? '');
        const definition = field.blocks.find((block) => block.slug === type);
        return { type, ...encodeFields(ctx, definition?.fields ?? [], object) };
      });

    case 'group':
      return encodeFields(ctx, field.fields, asObject(value));

    case 'upload':
      // Reads hand back `{ id, url, … }`; the file keeps the id it can resolve again.
      if (value && typeof value === 'object' && 'id' in (value as Record<string, unknown>)) {
        return String((value as Record<string, unknown>).id);
      }
      return value;

    default:
      return value;
  }
}

/* ------------------------------------------------------------------- decoding */

export function toDocument(
  ctx: MapContext,
  id: string,
  entry: EntryFile,
  times: { createdAt: Date; updatedAt: Date },
): Record<string, unknown> {
  const decoded = decodeFields(ctx, ctx.fields, entry.data, entry.body);
  const status = entry.data._status === 'published' ? 'published' : 'draft';

  // System fields last: a frontmatter key cannot shadow the id or the workflow status.
  return {
    ...decoded,
    id,
    createdAt: times.createdAt,
    updatedAt: times.updatedAt,
    _status: status,
  };
}

function decodeFields(
  ctx: MapContext,
  fields: readonly FieldConfig[],
  data: Record<string, unknown>,
  body: string,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};

  for (const field of fields) {
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        Object.assign(output, decodeFields(ctx, tab.fields, data, body));
      }
      continue;
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      Object.assign(output, decodeFields(ctx, field.fields, data, body));
      continue;
    }
    if (field.type === 'join' || FORBIDDEN_KEYS.has(field.name)) continue;

    if (field.name === ctx.bodyField) {
      output[field.name] = body === '' ? null : body;
      continue;
    }

    const raw = data[field.name];
    if (raw === undefined || raw === null) {
      output[field.name] = emptyValue(field);
      continue;
    }

    output[field.name] = decodeValue(ctx, field, raw);
  }

  return output;
}

function decodeValue(ctx: MapContext, field: FieldConfig, raw: unknown): unknown {
  switch (field.type) {
    case 'date': {
      if (raw instanceof Date) return raw;
      const parsed = new Date(String(raw));
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    case 'number': {
      const value = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(value) ? value : null;
    }

    case 'checkbox':
      return raw === true || raw === 'true';

    case 'array':
      return asArray(raw).map((row) => ({
        id: randomUUID(),
        ...decodeFields(ctx, field.fields, asObject(row), ''),
      }));

    case 'blocks':
      return asArray(raw).map((row) => {
        const object = asObject(row);
        const type = String(object.type ?? '');
        const definition = field.blocks.find((block) => block.slug === type);
        return {
          type,
          id: randomUUID(),
          ...decodeFields(ctx, definition?.fields ?? [], object, ''),
        };
      });

    case 'group': {
      const decoded = decodeFields(ctx, field.fields, asObject(raw), '');
      return Object.keys(decoded).length === 0 ? null : decoded;
    }

    case 'markdown':
      return asText(raw);

    case 'json':
    case 'richText':
      return raw;

    case 'relation':
      return field.hasMany ? asArray(raw).map(String) : String(raw);

    case 'select':
      return field.hasMany ? asArray(raw).map(String) : String(raw);

    case 'upload':
      if (raw && typeof raw === 'object' && 'id' in (raw as Record<string, unknown>)) {
        return String((raw as Record<string, unknown>).id);
      }
      return String(raw);

    default:
      return typeof raw === 'string' ? raw : raw;
  }
}

function emptyValue(field: FieldConfig): unknown {
  switch (field.type) {
    case 'array':
    case 'blocks':
      return [];
    case 'checkbox':
      return false;
    default:
      return null;
  }
}

/* --------------------------------------------------------------------- values */

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  return [value];
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}
