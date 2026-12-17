/**
 * The `files` store: one Markdown file per document, no database.
 *
 * Everything the SQL repository guarantees above the storage layer is reproduced here from the
 * same parts — `decideAccess`, `runHooks`, `validateDocument`, `hiddenFields` — so a collection
 * does not change behavior when it moves from rows to files. What is genuinely different is the
 * storage:
 *
 * - the file name **is** the id, so a slug change renames the file;
 * - the Markdown body is the `markdown` field, the rest is YAML frontmatter;
 * - drafts are `_status` in the frontmatter, and a soft delete moves the file to `_trash/`;
 * - history is git: `versions()` reads the log, and there is nothing to schedule or lock.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { FieldConfig, WhereConstraint } from '../../config/types.js';
import { versionsFor } from '../../config/types.js';
import {
  CmsConflictError,
  CmsNotFoundError,
  CmsSchemaError,
  CmsValidationError,
} from '../../errors.js';
import { decideAccess } from '../../repository/access.js';
import type { FindQuery, FindResult, OperationOptions } from '../../repository/crud.js';
import {
  accessArgs,
  assertDraftAccess,
  collectionAccess,
  denied,
  hiddenFields,
  mergeDocument,
  runHooks,
  validate,
} from '../../repository/crud.js';
import type { AccessContext } from '../../repository/document.js';
import { documentFields, passwordFields } from '../../repository/document.js';
import { slugify } from '../../repository/validate.js';
import type { DocumentLock } from '../../versions/actions.js';
import type { VersionRecord } from '../../versions/store.js';
import type { CmsStore, StorageScope, StoreEnv, StoreFactory, VersionsQuery } from '../types.js';
import { joinFrontmatter, splitFrontmatter } from './frontmatter.js';
import { fileAt, fileHistory, restoreFile } from './git.js';
import { flattenFields, type MapContext, resolveBodyField, toDocument, toEntry } from './map.js';
import {
  assertInside,
  collectionDir,
  entryPath,
  GLOBALS_DIR,
  globalPath,
  idFromFilename,
  isSafeId,
  slugToId,
  TRASH_DIR,
  trashPath,
} from './paths.js';
import { matchesWhere, runQuery } from './query.js';

type FilesEnv = StoreEnv & { root: string };

/** Locks are per process, obviously: there is no lock server in a file store. */
type LockTable = Map<string, DocumentLock>;

/**
 * How far back `version()` looks. git parses `--max-count` as a 32-bit integer, so an unbounded
 * history is not an option; a thousand commits of one entry is far past useful.
 */
const MAX_HISTORY = 1000;

export function createFilesStore(env: FilesEnv): StoreFactory {
  const locks: LockTable = new Map();
  return (scope: StorageScope) => build(env, scope, locks);
}

function build(env: FilesEnv, scope: StorageScope, locks: LockTable): CmsStore {
  const extension = env.storage.extension;

  /* ------------------------------------------------------------------ context */

  const accessContext = (): AccessContext => ({
    spec: env.getSpec(),
    config: env.config,
    user: scope.user,
    req: scope.req,
    locale: scope.locale,
    tenant: scope.tenant,
  });

  const collection = (slug: string) =>
    (env.config.collections ?? []).find((item) => item.slug === slug);

  const global = (slug: string) => (env.config.globals ?? []).find((item) => item.slug === slug);

  const fieldsOf = (slug: string): readonly FieldConfig[] => documentFields(env.config, slug);

  const isGlobal = (slug: string): boolean => global(slug) !== undefined;

  const mapContext = (slug: string): MapContext => {
    const fields = fieldsOf(slug);
    const configured = collection(slug)?.storage?.bodyField ?? env.storage.bodyField;
    return { fields, bodyField: resolveBodyField(fields, configured ?? undefined) };
  };

  /* --------------------------------------------------------------- file access */

  const absolute = (path: string): string => assertInside(env.root, path);

  // Reading is the hot path (every find/list/search re-reads the collection), so file
  // contents and decoded documents are cached by path + mtime + size: an unchanged file
  // costs one stat instead of a read + YAML parse + decode. Writes through this store
  // drop the entry; an outside edit changes mtime/size and misses naturally. Callers
  // always receive clones from the document cache, since listing code mutates docs
  // (field stripping, relation population) on the way out.
  type FileStamp = { mtimeMs: number; size: number };
  const textCache = new Map<string, FileStamp & { text: string; updatedAt: Date }>();
  const entryCache = new Map<string, FileStamp & { doc: Record<string, unknown> }>();
  const remember = <V>(cache: Map<string, V>, key: string, value: V): void => {
    if (cache.size > 1000) cache.clear();
    cache.set(key, value);
  };

  const readText = async (
    path: string,
  ): Promise<{ text: string; updatedAt: Date; stamp: FileStamp; path: string } | null> => {
    const target = absolute(path);
    try {
      const info = await stat(target);
      const stamp = { mtimeMs: info.mtimeMs, size: info.size };
      const cached = textCache.get(target);
      if (cached && cached.mtimeMs === stamp.mtimeMs && cached.size === stamp.size) {
        return { text: cached.text, updatedAt: cached.updatedAt, stamp, path: target };
      }
      const text = await readFile(target, 'utf8');
      remember(textCache, target, { ...stamp, text, updatedAt: info.mtime });
      return { text, updatedAt: info.mtime, stamp, path: target };
    } catch {
      textCache.delete(target);
      entryCache.delete(target);
      return null;
    }
  };

  const writeText = async (path: string, text: string): Promise<void> => {
    const target = absolute(path);
    await mkdir(dirname(target), { recursive: true });
    // Written next to the target and renamed: a reader never sees half a JSON of frontmatter.
    const temporary = `${target}.tmp-${randomUUID()}`;
    await writeFile(temporary, text, 'utf8');
    await rename(temporary, target);
    textCache.delete(target);
    entryCache.delete(target);
  };

  const listDirectory = async (path: string): Promise<string[]> => {
    try {
      const names = await readdir(absolute(path));
      return names.filter((name) => name.endsWith(`.${extension}`)).sort();
    } catch {
      return [];
    }
  };

  /* --------------------------------------------------------------- reading docs */

  type ReadFile = { text: string; updatedAt: Date; stamp: FileStamp; path: string };

  const decorate = async (
    slug: string,
    id: string,
    file: ReadFile,
  ): Promise<Record<string, unknown>> => {
    const cached = entryCache.get(file.path);
    if (cached && cached.mtimeMs === file.stamp.mtimeMs && cached.size === file.stamp.size) {
      return structuredClone(cached.doc);
    }
    const entry = splitFrontmatter(file.text, `${slug}/${id}.${extension}`);
    const target = join(collectionDir(env.root, slug), `${id}.${extension}`);
    const createdAt = await birthTime(target, file.updatedAt);
    const doc = toDocument(mapContext(slug), id, entry, { createdAt, updatedAt: file.updatedAt });
    remember(entryCache, file.path, { ...file.stamp, doc });
    return structuredClone(doc);
  };

  const readDoc = async (slug: string, id: string): Promise<Record<string, unknown> | null> => {
    if (!isSafeId(id)) return null;
    const file = await readText(entryPath(env.root, slug, id, extension));
    if (!file) return null;
    return decorate(slug, id, file);
  };

  const readFromTrash = async (
    slug: string,
    id: string,
  ): Promise<Record<string, unknown> | null> => {
    if (!isSafeId(id)) return null;
    const file = await readText(trashPath(env.root, slug, id, extension));
    if (!file) return null;
    return decorate(slug, id, file);
  };

  const listDocs = async (slug: string, deleted: boolean): Promise<Record<string, unknown>[]> => {
    const directory = deleted ? join(env.root, TRASH_DIR, slug) : collectionDir(env.root, slug);
    const names = await listDirectory(directory);

    const docs: Record<string, unknown>[] = [];
    for (const name of names) {
      const id = idFromFilename(name, extension);
      if (!isSafeId(id)) continue;
      const file = await readText(join(directory, name));
      if (!file) continue;
      docs.push(await decorate(slug, id, file));
    }
    // No sort means id order: readdir order is whatever the file system feels like.
    return docs;
  };

  const writeDoc = async (slug: string, doc: Record<string, unknown>): Promise<void> => {
    const id = String(doc.id);
    const entry = toEntry(mapContext(slug), doc);
    await writeText(entryPath(env.root, slug, id, extension), joinFrontmatter(entry));
  };

  const writeGlobal = async (slug: string, doc: Record<string, unknown>): Promise<void> => {
    const entry = toEntry(mapContext(slug), doc);
    await writeText(globalPath(env.root, slug, extension), joinFrontmatter(entry));
  };

  /* ------------------------------------------------------- referential integrity */

  type Referrer = { slug: string; id: string; path: string };

  const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};

  /** Every relation/upload value pointing at `targetSlug/targetId`, with its field path. */
  const referrersOf = async (targetSlug: string, targetId: string): Promise<Referrer[]> => {
    const found: Referrer[] = [];
    const seen = new Set<string>();
    const push = (slug: string, id: string, path: string) => {
      const key = `${slug}/${id}@${path}`;
      if (seen.has(key)) return;
      seen.add(key);
      found.push({ slug, id, path });
    };
    const collect = (slug: string, docId: string, value: unknown, path: string): void => {
      if (typeof value === 'string') {
        if (value === targetId) push(slug, docId, path);
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((item, index) => {
          collect(slug, docId, item, `${path}[${index}]`);
        });
        return;
      }
      if (
        value &&
        typeof value === 'object' &&
        String((value as { id?: unknown }).id) === targetId
      ) {
        push(slug, docId, path);
      }
    };
    const scan = (
      slug: string,
      docId: string,
      fields: readonly FieldConfig[],
      container: Record<string, unknown>,
      prefix: string,
    ): void => {
      for (const field of fields) {
        if (field.type === 'tabs') {
          for (const tab of field.tabs) scan(slug, docId, tab.fields, container, prefix);
          continue;
        }
        if (field.type === 'row' || field.type === 'collapsible') {
          scan(slug, docId, field.fields, container, prefix);
          continue;
        }
        const path = prefix ? `${prefix}.${field.name}` : field.name;
        const value = container[field.name];
        if (field.type === 'relation' || field.type === 'upload') {
          const targets = Array.isArray(field.relationTo) ? field.relationTo : [field.relationTo];
          if (targets.includes(targetSlug)) collect(slug, docId, value, path);
          continue;
        }
        if (field.type === 'array' && Array.isArray(value)) {
          value.forEach((row, index) => {
            scan(slug, docId, field.fields, asObject(row), `${path}[${index}]`);
          });
          continue;
        }
        if (field.type === 'blocks' && Array.isArray(value)) {
          value.forEach((row, index) => {
            const object = asObject(row);
            const definition = field.blocks.find(
              (block) => block.slug === String(object.type ?? ''),
            );
            if (definition) {
              scan(slug, docId, definition.fields, object, `${path}[${index}]`);
            }
          });
          continue;
        }
        if (field.type === 'group') {
          scan(slug, docId, field.fields, asObject(value), path);
        }
      }
    };
    const scanDoc = (slug: string, doc: Record<string, unknown>) => {
      const docId = String(doc.id ?? slug);
      // A document referencing itself never blocks its own deletion or rename.
      if (slug === targetSlug && docId === targetId) return;
      scan(slug, docId, fieldsOf(slug), doc, '');
    };

    for (const item of env.config.collections ?? []) {
      for (const doc of await listDocs(item.slug, false)) scanDoc(item.slug, doc);
    }
    for (const item of env.config.globals ?? []) {
      const doc = await readGlobalDoc(item.slug);
      if (doc) scanDoc(item.slug, doc);
    }
    return found;
  };

  const describeReferrers = (refs: Referrer[]): string => {
    const shown = refs
      .slice(0, 3)
      .map((ref) => `${ref.slug}/${ref.id} (${ref.path})`)
      .join(', ');
    return refs.length > 3 ? `${shown} and ${refs.length - 3} more` : shown;
  };

  /**
   * Deleting or renaming (the file name IS the id here) a referenced document breaks every
   * reference to it, silently, on the public site. Refuse with the referrers named;
   * `{ force: true }` is the explicit override, like force delete.
   */
  const guardUnreferenced = async (
    slug: string,
    id: string,
    options: { force?: boolean },
    action: 'delete' | 'rename',
  ): Promise<void> => {
    if (options.force === true) return;
    const refs = await referrersOf(slug, id);
    if (refs.length === 0) return;
    throw new CmsConflictError(
      action === 'delete'
        ? `"${slug}/${id}" is referenced by ${describeReferrers(refs)} — remove those references first, or pass { force: true }`
        : `renaming "${slug}/${id}" would break references from ${describeReferrers(refs)} — remove those references first, or pass { force: true }`,
    );
  };

  /* ------------------------------------------------------------------- creation */

  const idFrom = (slug: string, fields: readonly FieldConfig[], data: Record<string, unknown>) => {
    const flat = flattenFields(fields);

    const slugField = flat.find((field) => field.type === 'slug');
    const slugValue = slugField ? data[slugField.name] : undefined;
    if (slugField && typeof slugValue === 'string' && slugValue !== '') {
      return assertValidId(String(slugValue), slugField.name);
    }

    const titleField = collection(slug)?.admin?.useAsTitle;
    const titleValue = titleField ? data[titleField] : undefined;
    if (typeof titleValue === 'string') {
      const derived = slugify(titleValue);
      if (derived !== '') return assertValidId(derived, titleField ?? 'title');
    }

    // A readable file name beats a uuid: a content repository is read, reviewed and diffed by
    // people. `title`/`name` first, then any text field that has a value.
    const candidates = [
      ...flat.filter((field) => field.name === 'title' || field.name === 'name'),
      ...flat.filter((field) => field.type === 'text'),
    ];
    for (const field of candidates) {
      const value = data[field.name];
      if (typeof value !== 'string') continue;
      const derived = slugify(value);
      if (derived !== '') return assertValidId(derived, field.name);
    }

    return randomUUID();
  };

  const assertValidId = (value: string, field: string): string => {
    const id = slugToId(value);
    if (!isSafeId(id)) {
      throw new CmsValidationError({
        [field]: 'must become a file name: letters, digits, dot, dash or underscore',
      });
    }
    return id;
  };

  const assertUnique = async (
    slug: string,
    fields: readonly FieldConfig[],
    data: Record<string, unknown>,
    ignoreId: string | undefined,
  ): Promise<void> => {
    const uniqueFields = flattenFields(fields).filter(
      (field) => 'unique' in field && field.unique === true,
    );
    if (uniqueFields.length === 0) return;

    const docs = await listDocs(slug, false);
    for (const field of uniqueFields) {
      const value = data[field.name];
      if (value === undefined || value === null || value === '') continue;

      const clash = docs.find(
        (doc) =>
          String(doc.id) !== ignoreId && JSON.stringify(doc[field.name]) === JSON.stringify(value),
      );
      if (clash) {
        throw new CmsValidationError({ [field.name]: 'already taken' });
      }
    }
  };

  /* ---------------------------------------------------------------------- read */

  const constraintClause = (constraint: WhereConstraint): Record<string, unknown> => {
    if ('and' in constraint) return { and: constraint.and.map(constraintClause) };
    if ('or' in constraint) return { or: constraint.or.map(constraintClause) };
    return { [constraint.field]: { [constraint.operator]: constraint.value } };
  };

  const emptyResult = (query: FindQuery): FindResult => {
    const limit = Math.max(1, Math.min(query.limit ?? 20, 200));
    const page = Math.max(1, query.page ?? 1);
    return {
      docs: [],
      totalDocs: 0,
      limit,
      page,
      totalPages: 1,
      hasNextPage: false,
      hasPrevPage: page > 1,
    };
  };

  const stripForCaller = async (
    slug: string,
    docs: Record<string, unknown>[],
    hidden: ReadonlySet<string>,
  ): Promise<void> => {
    for (const doc of docs) {
      for (const name of hidden) delete doc[name];
      for (const name of passwordFields(fieldsOf(slug))) delete doc[name];
    }
    await resolveUploads(slug, docs);
    await populateJoins(slug, docs);
  };

  const resolveUploads = async (slug: string, docs: Record<string, unknown>[]): Promise<void> => {
    const media = env.media;
    if (!media) return;

    const uploadFields = flattenFields(fieldsOf(slug)).filter((field) => field.type === 'upload');
    for (const field of uploadFields) {
      const ids = [
        ...new Set(
          docs
            .map((doc) => doc[field.name])
            .filter((value): value is string => typeof value === 'string' && value.length > 0),
        ),
      ];
      if (ids.length === 0) continue;

      const resolved = await media.resolveMany(ids, { user: scope.user, tenant: scope.tenant });
      for (const doc of docs) {
        const id = doc[field.name];
        if (typeof id !== 'string') continue;
        doc[field.name] = resolved.get(id) ?? { id };
      }
    }
  };

  const populateJoins = async (slug: string, docs: Record<string, unknown>[]): Promise<void> => {
    const joins = flattenFields(fieldsOf(slug)).filter((field) => field.type === 'join');
    if (joins.length === 0) return;

    for (const field of joins) {
      if (field.type !== 'join') continue;

      const decision = await decideAccess(
        collectionAccess(accessContext(), field.collection)?.read,
        accessArgs(accessContext()),
      );
      const related = decision.allowed ? await listDocs(field.collection, false) : [];

      for (const doc of docs) {
        const matches = related.filter((row) => pointsAt(row, field.on, String(doc.id)));
        doc[field.name] = {
          docs: matches.slice(0, field.limit ?? 10),
          totalDocs: matches.length,
        };
      }
    }
  };

  /* --------------------------------------------------------------------- write */

  const dropDenied = async (
    slug: string,
    data: Record<string, unknown>,
    override: boolean | undefined,
    doc?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (override) return data;
    const ctx = accessContext();

    for (const field of fieldsOf(slug)) {
      if (!field.access?.update || !(field.name in data)) continue;
      const decision = await decideAccess(
        field.access.update,
        accessArgs(ctx, { data, ...(doc ? { doc } : {}) }),
      );
      if (!decision.allowed) delete data[field.name];
    }

    return data;
  };

  /* -------------------------------------------------------------------- globals */

  const readGlobalDoc = async (slug: string): Promise<Record<string, unknown> | null> => {
    const file = await readText(globalPath(env.root, slug, extension));
    if (!file) return null;
    const entry = splitFrontmatter(file.text, `${GLOBALS_DIR}/${slug}.${extension}`);
    const createdAt = await birthTime(globalPath(env.root, slug, extension), file.updatedAt);
    return toDocument(mapContext(slug), slug, entry, { createdAt, updatedAt: file.updatedAt });
  };

  /* ----------------------------------------------------------------- the store */

  const store: CmsStore = {
    async create(slug, data, options = {}) {
      if (isGlobal(slug)) return createGlobal(slug, data, options);

      const ctx = accessContext();
      const fields = fieldsOf(slug);

      const access = await decideAccess(
        collectionAccess(ctx, slug)?.create,
        accessArgs(ctx),
        options.overrideAccess,
      );
      if (!access.allowed) throw denied(ctx, `create "${slug}" is not allowed`);

      let payload = await dropDenied(slug, { ...data }, options.overrideAccess);
      payload = await runHooks(ctx, slug, 'beforeValidate', payload, { operation: 'create' });
      payload = await runHooks(ctx, slug, 'beforeChange', payload, { operation: 'create' });

      const validated = await validate(ctx, slug, payload);
      await assertUnique(slug, fields, validated, undefined);

      const id = idFrom(slug, fields, validated);
      const taken =
        (await readText(entryPath(env.root, slug, id, extension))) ??
        (await readText(trashPath(env.root, slug, id, extension)));
      if (taken) throw new CmsConflictError(`"${slug}/${id}" already exists`);

      const status = options.status ?? (options.draft === true ? 'draft' : 'published');
      const now = new Date();
      const doc = { ...validated, id, createdAt: now, updatedAt: now, _status: status };

      await writeDoc(slug, doc);
      await runHooks(ctx, slug, 'afterChange', payload, { operation: 'create', doc });

      return (await store.findByID(slug, id, { ...options, overrideAccess: true })) ?? doc;
    },

    async find(slug, query = {}, options = {}) {
      if (isGlobal(slug)) {
        const doc = await filterGlobal(slug, await readGlobalDoc(slug), options);
        return doc
          ? {
              docs: [doc],
              totalDocs: 1,
              limit: 1,
              page: 1,
              totalPages: 1,
              hasNextPage: false,
              hasPrevPage: false,
            }
          : emptyResult(query);
      }

      const ctx = accessContext();
      const access = await decideAccess(
        collectionAccess(ctx, slug)?.read,
        accessArgs(ctx),
        options.overrideAccess,
      );
      if (!access.allowed) return emptyResult(query);

      const versions = versionsFor(env.config, slug);
      const includeDrafts = query.draft === true || options.draft === true;
      assertDraftAccess(ctx, versions.drafts, includeDrafts, options.overrideAccess);

      const hidden = options.overrideAccess ? new Set<string>() : await hiddenFields(ctx, slug);
      let docs = await listDocs(slug, query.deleted === true);

      if (access.constraint) {
        const clause = constraintClause(access.constraint);
        docs = docs.filter((doc) => matchesWhere(doc, clause, hidden));
      }

      const result = runQuery(
        docs,
        { where: query.where, sort: query.sort, limit: query.limit, page: query.page },
        { drafts: versions.drafts, includeDrafts, hidden },
      );

      if (result.docs.length > 0) {
        await stripForCaller(slug, result.docs, hidden);
      }

      if (options.select && options.select.length > 0) {
        keepOnly(result.docs, options.select);
      }

      return result;
    },

    async findByID(slug, id, options = {}) {
      if (isGlobal(slug)) return filterGlobal(slug, await readGlobalDoc(slug), options);
      if (!isSafeId(id)) return null;

      const ctx = accessContext();
      const versions = versionsFor(env.config, slug);
      const includeDrafts = options.draft === true;
      assertDraftAccess(ctx, versions.drafts, includeDrafts, options.overrideAccess);

      const doc = await readDoc(slug, id);
      if (!doc) return null;

      const access = await decideAccess(
        collectionAccess(ctx, slug)?.read,
        accessArgs(ctx, { id, doc }),
        options.overrideAccess,
      );
      if (!access.allowed) return null;

      if (
        access.constraint &&
        !matchesWhere(doc, constraintClause(access.constraint), new Set<string>())
      ) {
        return null;
      }

      const hidden = options.overrideAccess ? new Set<string>() : await hiddenFields(ctx, slug);
      for (const name of hidden) delete doc[name];
      for (const name of passwordFields(fieldsOf(slug))) delete doc[name];

      if (
        versions.drafts &&
        !includeDrafts &&
        !options.overrideAccess &&
        doc._status !== 'published'
      ) {
        return null;
      }

      await resolveUploads(slug, [doc]);
      await populateJoins(slug, [doc]);
      if (options.select && options.select.length > 0) keepOnly([doc], options.select);

      return doc;
    },

    async update(slug, id, data, options = {}) {
      if (isGlobal(slug)) return updateGlobal(slug, data, options);

      const ctx = accessContext();
      const fields = fieldsOf(slug);
      const current = await readDoc(slug, id);
      if (!current) throw new CmsNotFoundError(`"${slug}/${id}" does not exist`);

      const access = await decideAccess(
        collectionAccess(ctx, slug)?.update,
        accessArgs(ctx, { id, data, doc: current }),
        options.overrideAccess,
      );
      if (!access.allowed) throw denied(ctx, `update "${slug}" is not allowed`);

      let payload = await dropDenied(slug, { ...data }, options.overrideAccess, current);
      payload = await runHooks(ctx, slug, 'beforeValidate', payload, {
        operation: 'update',
        previousData: current,
      });
      payload = await runHooks(ctx, slug, 'beforeChange', payload, {
        operation: 'update',
        previousData: current,
      });

      // The merge base is the stored document, so a partial patch validates as a whole document.
      const merged = options.replace === true ? payload : mergeDocument(current, payload);
      const validated = await validate(ctx, slug, merged);
      await assertUnique(slug, fields, validated, id);

      const nextId = renamedId(fields, id, validated);
      if (nextId !== id) {
        await guardUnreferenced(slug, id, options, 'rename');
        const target = entryPath(env.root, slug, nextId, extension);
        if (await readText(target)) {
          throw new CmsConflictError(`"${slug}/${nextId}" already exists`);
        }
        await mkdir(dirname(absolute(target)), { recursive: true });
        await rename(absolute(entryPath(env.root, slug, id, extension)), absolute(target));
      }

      const doc = {
        ...merged,
        id: nextId,
        createdAt: current.createdAt,
        updatedAt: new Date(),
        _status: options.status ?? current._status,
      };

      await writeDoc(slug, doc);
      await runHooks(ctx, slug, 'afterChange', payload, {
        operation: 'update',
        doc,
        previousData: current,
      });

      return (await store.findByID(slug, nextId, { ...options, overrideAccess: true })) ?? doc;
    },

    async delete(slug, id, options = {}) {
      const ctx = accessContext();
      const current = await readDoc(slug, id);
      if (!current) throw new CmsNotFoundError(`"${slug}/${id}" does not exist`);

      const access = await decideAccess(
        collectionAccess(ctx, slug)?.delete,
        accessArgs(ctx, { id, doc: current }),
        options.overrideAccess,
      );
      if (!access.allowed) throw denied(ctx, `delete "${slug}" is not allowed`);

      await guardUnreferenced(slug, id, options, 'delete');

      await runHooks(ctx, slug, 'beforeDelete', {}, { operation: 'delete', id, doc: current });

      const source = absolute(entryPath(env.root, slug, id, extension));
      const soft = collection(slug)?.softDelete === true && options.force !== true;

      if (soft) {
        const target = absolute(trashPath(env.root, slug, id, extension));
        await mkdir(dirname(target), { recursive: true });
        await rename(source, target);
      } else {
        await rm(source, { force: true });
      }

      await runHooks(ctx, slug, 'afterDelete', {}, { operation: 'delete', id, doc: current });
    },

    async restore(slug, id, options = {}) {
      if (!isSafeId(id)) throw new CmsNotFoundError(`"${slug}/${id}" does not exist`);

      const ctx = accessContext();
      const trashed = await readFromTrash(slug, id);
      if (!trashed) throw new CmsNotFoundError(`"${slug}/${id}" is not in the trash`);

      const access = await decideAccess(
        collectionAccess(ctx, slug)?.update,
        accessArgs(ctx, { id, doc: trashed }),
        options.overrideAccess,
      );
      if (!access.allowed) throw denied(ctx, `restore "${slug}" is not allowed`);

      const source = absolute(trashPath(env.root, slug, id, extension));
      const target = absolute(entryPath(env.root, slug, id, extension));
      await mkdir(dirname(target), { recursive: true });
      await rename(source, target);

      return (await store.findByID(slug, id, { ...options, overrideAccess: true })) ?? trashed;
    },

    async checkPassword() {
      // `password` fields are refused at config validation for this store: a hash in a committed
      // file is a credential in a repository's history forever.
      return false;
    },

    async publish(slug, id, options = {}) {
      return store.update(slug, id, {}, { ...options, status: 'published' });
    },

    async unpublish(slug, id, options = {}) {
      return store.update(slug, id, {}, { ...options, status: 'draft' });
    },

    async versions(slug, id, options = {}) {
      const history = await historyOf(slug, id, options);
      return {
        docs: history.records,
        totalDocs: history.records.length,
      };
    },

    async version(slug, id, version, options = {}) {
      const history = await historyOf(slug, id, { ...options, limit: MAX_HISTORY });
      const commit = history.commits[history.commits.length - version];
      if (!commit) return null;

      const record = history.records.find((item) => item.version === version);
      if (!record) return null;

      if (options.snapshot === false) return record;

      const text = await fileAt(collectionDir(env.root, slug), `${id}.${extension}`, commit.sha);
      if (text === null) return record;

      const entry = splitFrontmatter(text, `${slug}/${id}.${extension}`);
      const snapshot = toDocument(mapContext(slug), id, entry, {
        createdAt: commit.date,
        updatedAt: commit.date,
      });

      let status: string = 'unknown';
      if (snapshot._status === 'published' || snapshot._status === 'draft') {
        status = String(snapshot._status);
      }

      return { ...record, status, snapshot };
    },

    async discardDraft(slug, id, options = {}) {
      const ctx = accessContext();
      const current = await readDoc(slug, id);
      if (!current) throw new CmsNotFoundError(`"${slug}/${id}" does not exist`);

      const access = await decideAccess(
        collectionAccess(ctx, slug)?.update,
        accessArgs(ctx, { id, doc: current }),
        options.overrideAccess,
      );
      if (!access.allowed) throw denied(ctx, `update "${slug}" is not allowed`);

      const restored = await restoreFile(
        collectionDir(env.root, slug),
        `${id}.${extension}`,
        'HEAD',
      );
      if (!restored) throw gitRequired();

      const doc = await readDoc(slug, id);
      if (!doc) throw new CmsNotFoundError(`"${slug}/${id}" does not exist`);
      return doc;
    },

    async schedule() {
      throw schedulingUnsupported();
    },

    async unschedule() {
      throw schedulingUnsupported();
    },

    async scheduled() {
      return null;
    },

    async restoreVersion(slug, id, version, options = {}) {
      const record = await store.version(slug, id, version, { snapshot: true });
      if (!record || record.snapshot === undefined) {
        throw new CmsNotFoundError(`version ${version} of "${slug}/${id}" does not exist`);
      }

      const snapshot = record.snapshot as Record<string, unknown>;
      return store.update(slug, id, snapshot, { ...options, replace: true });
    },

    async lock(slug, id, ttlSeconds, options = {}) {
      const ctx = accessContext();
      const current = await readDoc(slug, id);
      if (!current) throw new CmsNotFoundError(`"${slug}/${id}" does not exist`);

      const access = await decideAccess(
        collectionAccess(ctx, slug)?.update,
        accessArgs(ctx, { id, doc: current }),
        options.overrideAccess,
      );
      if (!access.allowed) throw denied(ctx, `update "${slug}" is not allowed`);

      const versions = versionsFor(env.config, slug);
      const ttl = Math.min(ttlSeconds ?? versions.lockTtl, versions.maxLockTtl);
      const lock: DocumentLock = {
        userId: scope.user ? String((scope.user as { id?: unknown }).id ?? 'anonymous') : null,
        expiresAt: new Date(Date.now() + ttl * 1000),
      };
      locks.set(`${slug}/${id}`, lock);
      return lock;
    },

    async unlock(slug, id) {
      locks.delete(`${slug}/${id}`);
    },

    async runDueSchedules() {
      // Nothing to run: a scheduled publish would have to write a file on a timer, which is a
      // repository change nobody asked for.
      return 0;
    },
  };

  /* ------------------------------------------------------------------ internals */

  const historyOf = async (
    slug: string,
    id: string,
    options: VersionsQuery,
  ): Promise<{ commits: { sha: string; date: Date }[]; records: VersionRecord[] }> => {
    if (!env.storage.git) throw gitRequired();

    const directory = collectionDir(env.root, slug);
    const limit = Math.min(options.limit ?? 100, MAX_HISTORY);
    const commits = await fileHistory(directory, `${id}.${extension}`, limit);
    const total = commits.length;

    const records: VersionRecord[] = commits.map((commit, index) => ({
      id: total - index,
      version: total - index,
      status: 'unknown',
      autosave: false,
      locale: null,
      createdBy: commit.author,
      createdAt: commit.date,
      isLatest: index === 0,
    }));

    return { commits, records };
  };

  const createGlobal = async (
    slug: string,
    data: Record<string, unknown>,
    options: OperationOptions,
  ): Promise<Record<string, unknown>> => {
    const ctx = accessContext();
    if (await readGlobalDoc(slug)) {
      return updateGlobal(slug, data, options);
    }

    let payload = await dropDenied(slug, { ...data }, options.overrideAccess);
    payload = await runHooks(ctx, slug, 'beforeValidate', payload, { operation: 'create' });
    payload = await runHooks(ctx, slug, 'beforeChange', payload, { operation: 'create' });

    const validated = await validate(ctx, slug, payload);
    const now = new Date();
    const doc = {
      ...validated,
      id: slug,
      createdAt: now,
      updatedAt: now,
      _status: options.status ?? 'published',
    };

    await writeGlobal(slug, doc);
    await runHooks(ctx, slug, 'afterChange', payload, { operation: 'create', doc });
    return (await filterGlobal(slug, await readGlobalDoc(slug), {})) ?? doc;
  };

  const updateGlobal = async (
    slug: string,
    data: Record<string, unknown>,
    options: OperationOptions,
  ): Promise<Record<string, unknown>> => {
    const ctx = accessContext();
    const current = await readGlobalDoc(slug);
    if (!current) return createGlobal(slug, data, options);

    let payload = await dropDenied(slug, { ...data }, options.overrideAccess, current);
    payload = await runHooks(ctx, slug, 'beforeValidate', payload, {
      operation: 'update',
      previousData: current,
    });
    payload = await runHooks(ctx, slug, 'beforeChange', payload, {
      operation: 'update',
      previousData: current,
    });

    const validated = await validate(ctx, slug, payload);
    const doc = {
      ...current,
      ...validated,
      id: slug,
      createdAt: current.createdAt,
      updatedAt: new Date(),
      _status: options.status ?? current._status,
    };

    await writeGlobal(slug, doc);
    await runHooks(ctx, slug, 'afterChange', payload, {
      operation: 'update',
      doc,
      previousData: current,
    });
    return (await filterGlobal(slug, await readGlobalDoc(slug), {})) ?? doc;
  };

  /** A global has one document; every read of it goes through the same trimming. */
  const filterGlobal = async (
    slug: string,
    doc: Record<string, unknown> | null,
    options: { overrideAccess?: boolean | undefined; select?: string[] | undefined },
  ): Promise<Record<string, unknown> | null> => {
    if (!doc) return null;

    const ctx = accessContext();
    const access = await decideAccess(
      collectionAccess(ctx, slug)?.read,
      accessArgs(ctx, { doc }),
      options.overrideAccess,
    );
    if (!access.allowed) return null;

    if (!options.overrideAccess) {
      const hidden = await hiddenFields(ctx, slug);
      for (const name of hidden) delete doc[name];
    }
    for (const name of passwordFields(fieldsOf(slug))) delete doc[name];

    await resolveUploads(slug, [doc]);
    await populateJoins(slug, [doc]);
    if (options.select && options.select.length > 0) keepOnly([doc], options.select);

    return doc;
  };

  const renamedId = (
    fields: readonly FieldConfig[],
    currentId: string,
    merged: Record<string, unknown>,
  ): string => {
    const slugField = flattenFields(fields).find((field) => field.type === 'slug');
    if (!slugField) return currentId;

    const value = merged[slugField.name];
    if (typeof value !== 'string' || value === '') return currentId;
    if (value === currentId) return currentId;
    return assertValidId(value, slugField.name);
  };

  return store;
}

/* -------------------------------------------------------------------- helpers */

/** Creation time the file system keeps; mtime is the honest fallback where it does not. */
async function birthTime(path: string, fallback: Date): Promise<Date> {
  try {
    const info = await stat(path);
    const born = info.birthtimeMs;
    if (Number.isFinite(born) && born > 0 && born <= info.mtimeMs) return info.birthtime;
    return fallback;
  } catch {
    return fallback;
  }
}

function pointsAt(row: Record<string, unknown>, path: string, id: string): boolean {
  const segments = path.split('.');
  let current: unknown[] = [row];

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

  return current.some((value) =>
    Array.isArray(value) ? value.map(String).includes(id) : String(value) === id,
  );
}

function keepOnly(docs: Record<string, unknown>[], select: readonly string[]): void {
  const keep = new Set(['id', 'createdAt', 'updatedAt', '_status', ...select]);
  for (const doc of docs) {
    for (const key of Object.keys(doc)) {
      if (!keep.has(key)) delete doc[key];
    }
  }
}

function gitRequired(): CmsSchemaError {
  return new CmsSchemaError(
    'this needs git: the files store keeps history in the repository. Set `files.git: false` to silence it, or run inside a work tree',
  );
}

function schedulingUnsupported(): CmsSchemaError {
  return new CmsSchemaError(
    "scheduled publishing needs `storage: 'db'`: a scheduled write to a file is a repository change nobody asked for",
  );
}
