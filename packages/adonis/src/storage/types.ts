/**
 * The store contract.
 *
 * Everything above this line — access, hooks, validation, REST, the admin panel — is written
 * against these methods only. A collection therefore behaves the same whether its documents are
 * rows in a table or files in the repository, and the caller never learns which it is.
 */
import type { CmsConfig, ResolvedStorage } from '../config/types.js';
import type { CmsKnex } from '../db/types.js';
import type { CmsEventBus } from '../integrations/durable.js';
import type { MediaAdapter } from '../integrations/media.js';
import type { CmsObservation } from '../integrations/telescope.js';
import type { FindQuery, FindResult, OperationOptions } from '../repository/crud.js';
import type { Engine, SchemaSpec } from '../schema/types.js';
import type { DocumentLock, ReadVersionOptions } from '../versions/actions.js';
import type { DocumentSchedule } from '../versions/schedule.js';
import type { VersionRecord } from '../versions/store.js';

/** The request-scoped identity a store answers for. */
export type StorageScope = {
  tenant: string | null;
  user: unknown;
  req: unknown;
  locale: string;
};

export type VersionsQuery = {
  locale?: string | null;
  limit?: number;
  page?: number;
  overrideAccess?: boolean;
};

export type CmsStore = {
  create(
    slug: string,
    data: Record<string, unknown>,
    options?: OperationOptions,
  ): Promise<Record<string, unknown>>;
  find(slug: string, query?: FindQuery, options?: OperationOptions): Promise<FindResult>;
  findByID(
    slug: string,
    id: string,
    options?: OperationOptions,
  ): Promise<Record<string, unknown> | null>;
  update(
    slug: string,
    id: string,
    data: Record<string, unknown>,
    options?: OperationOptions,
  ): Promise<Record<string, unknown>>;
  delete(slug: string, id: string, options?: OperationOptions): Promise<void>;
  restore(slug: string, id: string, options?: OperationOptions): Promise<Record<string, unknown>>;
  checkPassword(slug: string, id: string, field: string, password: string): Promise<boolean>;
  publish(slug: string, id: string, options?: OperationOptions): Promise<Record<string, unknown>>;
  unpublish(slug: string, id: string, options?: OperationOptions): Promise<Record<string, unknown>>;
  versions(
    slug: string,
    id: string,
    options?: VersionsQuery,
  ): Promise<{ docs: VersionRecord[]; totalDocs: number }>;
  version(
    slug: string,
    id: string,
    version: number,
    options?: ReadVersionOptions,
  ): Promise<VersionRecord | null>;
  discardDraft(
    slug: string,
    id: string,
    options?: OperationOptions,
  ): Promise<Record<string, unknown>>;
  schedule(
    slug: string,
    id: string,
    schedule: DocumentSchedule,
    options?: OperationOptions,
  ): Promise<DocumentSchedule>;
  unschedule(slug: string, id: string, options?: OperationOptions): Promise<void>;
  scheduled(
    slug: string,
    id: string,
    options?: { overrideAccess?: boolean },
  ): Promise<DocumentSchedule | null>;
  restoreVersion(
    slug: string,
    id: string,
    version: number,
    options?: OperationOptions,
  ): Promise<Record<string, unknown>>;
  lock(
    slug: string,
    id: string,
    ttlSeconds?: number,
    options?: { overrideAccess?: boolean },
  ): Promise<DocumentLock>;
  unlock(slug: string, id: string, options?: { overrideAccess?: boolean }): Promise<void>;
  runDueSchedules(now?: Date): Promise<number>;
};

/** Built once, at boot; a store per scope is a cheap closure over it. */
export type StoreEnv = {
  config: CmsConfig;
  /** Re-read on every call, so `cms.refresh()` is visible to the store. */
  getSpec: () => SchemaSpec;
  engine: Engine;
  /** The default connection. `resolveClient` wins when it is set. */
  client: CmsKnex | null;
  /**
   * Database tenancy: the connection for a tenant, resolved per scope. The default connection
   * answers for a null tenant.
   */
  resolveClient?: ((tenant: string | null) => CmsKnex) | undefined;
  storage: ResolvedStorage;
  /** Absolute content root (`files` only). */
  root: string | null;
  media?: MediaAdapter | undefined;
  observer?: ((observation: CmsObservation) => void) | undefined;
  events?: CmsEventBus | undefined;
};

export type StoreFactory = (scope: StorageScope) => CmsStore;
