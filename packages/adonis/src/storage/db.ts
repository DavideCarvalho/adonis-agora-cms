/**
 * The database store: a thin adapter over the repository.
 *
 * Every method here is the free function it replaces, with the request context already applied,
 * so the SQL path behaves exactly as it did before the store existed.
 */
import { detectEngine } from '../db/sync.js';
import type { CmsKnex } from '../db/types.js';
import {
  checkDocumentPassword,
  createDocument,
  deleteDocument,
  findDocumentByID,
  findDocuments,
  restoreDocument,
  updateDocument,
} from '../repository/crud.js';
import type { RepoContext } from '../repository/document.js';
import {
  discardDraft,
  lockDocument,
  publishDocument,
  readVersion,
  readVersions,
  restoreVersion,
  unlockDocument,
  unpublishDocument,
} from '../versions/actions.js';
import {
  cancelSchedule,
  readSchedule,
  runDueSchedules,
  scheduleDocument,
} from '../versions/schedule.js';
import type { CmsStore, StorageScope, StoreEnv, StoreFactory } from './types.js';

export function createDbStore(env: StoreEnv & { client: CmsKnex }): StoreFactory {
  // Database tenancy puts each tenant on its own connection; a WeakMap keeps `detectEngine` off
  // the request path without assuming they all share the boot engine.
  const engines = new WeakMap<CmsKnex, ReturnType<typeof detectEngine>>();

  const engineOf = (client: CmsKnex) => {
    let engine = engines.get(client);
    if (engine === undefined) {
      engine = detectEngine(client);
      engines.set(client, engine);
    }
    return engine;
  };

  return (scope: StorageScope): CmsStore => {
    const client = env.resolveClient?.(scope.tenant) ?? env.client;
    const engine = env.resolveClient ? engineOf(client) : env.engine;

    const ctx = (): RepoContext => ({
      spec: env.getSpec(),
      config: env.config,
      client,
      engine,
      tenant: scope.tenant,
      user: scope.user,
      req: scope.req,
      locale: scope.locale,
      media: env.media,
      observer: env.observer,
      events: env.events,
    });

    return {
      create: (slug, data, options) => createDocument(ctx(), slug, data, options),
      find: (slug, query, options) => findDocuments(ctx(), slug, query, options),
      findByID: (slug, id, options) => findDocumentByID(ctx(), slug, id, options),
      update: (slug, id, data, options) => updateDocument(ctx(), slug, id, data, options),
      delete: (slug, id, options) => deleteDocument(ctx(), slug, id, options),
      restore: (slug, id, options) => restoreDocument(ctx(), slug, id, options),
      checkPassword: (slug, id, field, password) =>
        checkDocumentPassword(ctx(), slug, id, field, password),
      publish: (slug, id, options) => publishDocument(ctx(), slug, id, options),
      unpublish: (slug, id, options) => unpublishDocument(ctx(), slug, id, options),
      versions: (slug, id, options) => readVersions(ctx(), slug, id, options),
      version: (slug, id, version, options) => readVersion(ctx(), slug, id, version, options),
      discardDraft: (slug, id, options) => discardDraft(ctx(), slug, id, options),
      schedule: (slug, id, schedule, options) =>
        scheduleDocument(ctx(), slug, id, schedule, options),
      unschedule: (slug, id, options) => cancelSchedule(ctx(), slug, id, options),
      scheduled: (slug, id, options) => readSchedule(ctx(), slug, id, options),
      restoreVersion: (slug, id, version, options) =>
        restoreVersion(ctx(), slug, id, version, options),
      lock: (slug, id, ttlSeconds, options) => lockDocument(ctx(), slug, id, ttlSeconds, options),
      unlock: (slug, id, options) => unlockDocument(ctx(), slug, id, options),
      runDueSchedules: (now) => runDueSchedules(ctx(), now),
    };
  };
}
