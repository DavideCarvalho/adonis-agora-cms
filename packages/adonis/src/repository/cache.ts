import { resolveCache } from '../config/types.js';
import type { RawDocument, RepoContext } from './document.js';
import { loadRawDocument } from './document.js';

type CacheEntry = { expiresAt: number; value: RawDocument };

const caches = new WeakMap<object, Map<string, CacheEntry>>();

function cacheFor(client: object): Map<string, CacheEntry> {
  let cache = caches.get(client);
  if (!cache) {
    cache = new Map();
    caches.set(client, cache);
  }
  return cache;
}

/** Drops every cached document for this connection. Called after writes commit. */
export function invalidateDocumentCache(ctx: RepoContext): void {
  caches.get(ctx.client)?.clear();
}

/**
 * Raw root + child rows, cached for `cache.ttlMs`. The cached value holds no access-filtered or
 * related documents, so every caller still runs its own rules on a clone of the rows.
 */
export async function loadCachedRawDocument(
  ctx: RepoContext,
  slug: string,
  id: string,
  includeDeleted: boolean,
): Promise<RawDocument | null> {
  const config = resolveCache(ctx.config);
  if (!config.enabled) return loadRawDocument(ctx, slug, id, { includeDeleted });

  const cache = cacheFor(ctx.client);
  const key = `${ctx.spec.hash}|${slug}|${id}|${ctx.tenant === null ? '\u0000' : ctx.tenant}|${includeDeleted ? '1' : '0'}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit) {
    if (hit.expiresAt > now) return structuredClone(hit.value);
    cache.delete(key);
  }

  const loaded = await loadRawDocument(ctx, slug, id, { includeDeleted });
  if (loaded) {
    if (cache.size >= config.maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { expiresAt: now + config.ttlMs, value: structuredClone(loaded) });
  }
  return loaded;
}
