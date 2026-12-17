/**
 * Where an entry lives.
 *
 * ```
 * content/posts/hello-world.md      ← content/posts/hello-world
 * content/_globals/site-settings.md ← the single settings document
 * content/_trash/posts/old-post.md  ← a soft-deleted entry, still restorable
 * ```
 *
 * Every id that reaches a path is checked first: `..`, a leading dot or a path separator in an id
 * would let a request write outside the content root.
 */
import { join, resolve, sep } from 'node:path';
import { CmsValidationError } from '../../errors.js';

export const GLOBALS_DIR = '_globals';
export const TRASH_DIR = '_trash';

/** Slugs and file names share this alphabet; ids come from slugs, so they always match. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_ID_LENGTH = 200;
const MAX_SLUG_LENGTH = 120;

export function isSafeId(id: string): boolean {
  if (!id || id.length > MAX_ID_LENGTH) return false;
  if (id.includes('..') || id.startsWith('.') || id.endsWith('.')) return false;
  return ID_PATTERN.test(id);
}

/** Throws `CmsValidationError` on an id that must not become part of a path. */
export function assertSafeId(id: string, field = 'id'): string {
  if (!isSafeId(id)) {
    throw new CmsValidationError({ [field]: 'must be a slug: letters, digits, dot, dash or dash' });
  }
  return id;
}

export function slugToId(slug: string): string {
  return slug.slice(0, MAX_SLUG_LENGTH);
}

export function collectionDir(root: string, slug: string): string {
  return join(root, slug);
}

export function entryPath(root: string, slug: string, id: string, extension: string): string {
  return join(root, slug, `${assertSafeId(id)}.${extension}`);
}

export function globalPath(root: string, slug: string, extension: string): string {
  return join(root, GLOBALS_DIR, `${assertSafeId(slug, 'collection')}.${extension}`);
}

export function trashPath(root: string, slug: string, id: string, extension: string): string {
  return join(root, TRASH_DIR, slug, `${assertSafeId(id)}.${extension}`);
}

/**
 * Resolves a path and refuses it unless it stays inside `root`.
 *
 * A second check on top of {@link isSafeId}: the id check covers what a request controls, this
 * covers the root itself (`files.root: '../..'`).
 */
export function assertInside(root: string, path: string): string {
  const base = resolve(root);
  const target = resolve(path);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new CmsValidationError({ root: `path "${path}" escapes the content root` });
  }
  return target;
}

/** `hello-world.md` → `hello-world`. */
export function idFromFilename(filename: string, extension: string): string {
  return filename.endsWith(`.${extension}`) ? filename.slice(0, -(extension.length + 1)) : filename;
}
