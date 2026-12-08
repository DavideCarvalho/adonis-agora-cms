import { resolve } from 'node:path';
import type { CmsConfig } from '../config/types.js';
import { resolveLocalization, resolveStorage } from '../config/types.js';
import { detectEngine } from '../db/sync.js';
import type { CmsKnex } from '../db/types.js';
import { CmsConfigError, CmsSchemaError } from '../errors.js';
import type { CmsEventBus } from '../integrations/durable.js';
import type { MediaAdapter } from '../integrations/media.js';
import type { CmsObservation } from '../integrations/telescope.js';
import type { FindQuery, OperationOptions } from '../repository/crud.js';
import type { RepoContext } from '../repository/document.js';
import { compileSchema } from '../schema/compile.js';
import type { Engine, SchemaSpec } from '../schema/types.js';
import { createStore } from '../storage/index.js';
import type { CmsStore, StorageScope, StoreEnv } from '../storage/types.js';
import type {
  CmsCreateInput,
  CmsDocument,
  CmsUpdateInput,
  CollectionSlug,
  GlobalSlug,
} from '../types/document.js';
import type { DocumentLock, ReadVersionOptions } from '../versions/actions.js';
import type { DocumentSchedule } from '../versions/schedule.js';
import type { VersionRecord } from '../versions/store.js';

export type CreateCmsOptions = {
  config: CmsConfig;
  /**
   * Knex instance (usually `db.connection().getWriteClient()`). Required by the `db` store and
   * unused by `files`, which needs no database at all.
   */
  client?: CmsKnex;
  /**
   * Database tenancy: the write connection for a tenant.
   *
   * `forTenant(t)` — which the REST routes, the dev tools and the CLI all go through — resolves
   * its client here, so isolation comes from the connection rather than from a `_tenant_id`
   * column. A null tenant gets `client`, the default connection. Every connection must be the same
   * engine; a mismatch is only in the quoting, not in the data.
   */
  resolveClient?: (tenant: string | null) => CmsKnex;
  engine?: Engine;
  /** Absolute content root for the `files` store. Defaults to `<cwd>/<files.root>`. */
  root?: string;
  user?: unknown;
  tenant?: string | null;
  req?: unknown;
  locale?: string;
  /** Resolves `upload` ids into `{ id, url, … }` on read. */
  media?: MediaAdapter;
  /** Called after every committed write (telescope wiring). */
  observer?: (observation: CmsObservation) => void;
  /** Post-commit events (durable wiring). */
  events?: CmsEventBus;
};

export type CmsCollectionApi<C, S extends string> = {
  create(data: CmsCreateInput<C, S>, options?: OperationOptions): Promise<CmsDocument<C, S>>;
  find(
    query?: FindQuery,
    options?: OperationOptions,
  ): Promise<{
    docs: CmsDocument<C, S>[];
    totalDocs: number;
    limit: number;
    page: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  }>;
  /** First document matching the query, or `null` — the common "page by slug" case. */
  findOne(query?: FindQuery, options?: OperationOptions): Promise<CmsDocument<C, S> | null>;
  findByID(id: string, options?: OperationOptions): Promise<CmsDocument<C, S> | null>;
  update(
    id: string,
    data: CmsUpdateInput<C, S>,
    options?: OperationOptions,
  ): Promise<CmsDocument<C, S>>;
  delete(id: string, options?: OperationOptions): Promise<void>;
  restore(id: string, options?: OperationOptions): Promise<CmsDocument<C, S>>;
  count(query?: FindQuery): Promise<number>;
  /** Whether `password` matches a `fields.password` value, which no read returns. */
  checkPassword(id: string, field: string, password: string): Promise<boolean>;
  publish(id: string, options?: OperationOptions): Promise<CmsDocument<C, S>>;
  unpublish(id: string, options?: OperationOptions): Promise<CmsDocument<C, S>>;
  /** Needs read access to the document; `overrideAccess` skips it. */
  versions(
    id: string,
    options?: { locale?: string | null; limit?: number; page?: number; overrideAccess?: boolean },
  ): Promise<{ docs: VersionRecord[]; totalDocs: number }>;
  /**
   * With its snapshot, which needs draft read access and leaves out fields the caller's
   * `access.read` rules hide. `{ snapshot: false }` returns the details only.
   */
  version(id: string, version: number, options?: ReadVersionOptions): Promise<VersionRecord | null>;
  discardDraft(id: string, options?: OperationOptions): Promise<CmsDocument<C, S>>;
  schedule(
    id: string,
    schedule: DocumentSchedule,
    options?: OperationOptions,
  ): Promise<DocumentSchedule>;
  unschedule(id: string, options?: OperationOptions): Promise<void>;
  /** Needs read access to the document; `overrideAccess` skips it. */
  scheduled(id: string, options?: { overrideAccess?: boolean }): Promise<DocumentSchedule | null>;
  restoreVersion(
    id: string,
    version: number,
    options?: OperationOptions,
  ): Promise<CmsDocument<C, S>>;
  /**
   * Needs `update` access. `ttlSeconds` defaults to `versions.lockTtl` and may not exceed
   * `versions.maxLockTtl`.
   */
  lock(
    id: string,
    ttlSeconds?: number,
    options?: { overrideAccess?: boolean },
  ): Promise<DocumentLock>;
  unlock(id: string, options?: { overrideAccess?: boolean }): Promise<void>;
};

export type CmsGlobalApi<C, S extends string> = {
  get(options?: OperationOptions): Promise<CmsDocument<C, S> | null>;
  update(data: CmsUpdateInput<C, S>, options?: OperationOptions): Promise<CmsDocument<C, S>>;
};

export type Cms<C extends CmsConfig = CmsConfig> = {
  readonly spec: SchemaSpec;
  readonly config: C;
  readonly user: unknown;
  readonly tenant: string | null;
  collection<S extends CollectionSlug<C>>(slug: S): CmsCollectionApi<C, S>;
  global<S extends GlobalSlug<C>>(slug: S): CmsGlobalApi<C, S>;
  /** A scoped instance sharing the same schema and connection. */
  forTenant(tenant: string | null): Cms<C>;
  /** A scoped instance with a different request user. */
  as(user: unknown): Cms<C>;
  /** Recompiles the config (dev tooling / `cms.refresh()`). */
  refresh(): Promise<SchemaSpec>;
  /**
   * Internal repository context, for token management and ops tooling. The `files` store has no
   * database, so this throws there: api tokens and the built-in login live in tables.
   */
  repoContext(): RepoContext;
  /** Post-commit events: `cms.events?.on(listener)`. Set when the host wires a bus. */
  readonly events: CmsEventBus | undefined;
  /** Applies scheduled publishes that are due; returns how many ran. */
  runDueSchedules(now?: Date): Promise<number>;
};

type Overrides = Partial<Pick<CreateCmsOptions, 'tenant' | 'user' | 'req' | 'locale'>>;

/**
 * Local API — the server-side entry point.
 *
 * No HTTP: hooks, access and tenancy run exactly as they do over REST, so a script, a job or a
 * server component all get the same rules.
 *
 * The store comes from `storage`: `db` (default, Lucid) compiles the schema to tables, `files`
 * keeps one Markdown file per document in the repository. Nothing above this function knows
 * which one it got, so access rules, hooks, REST and the panel behave identically.
 */
export function createCms<C extends CmsConfig>(options: CreateCmsOptions): Cms<C> {
  const storage = resolveStorage(options.config);
  if (storage.kind === 'db' && !options.client && !options.resolveClient) {
    throw new CmsConfigError(
      'storage',
      'storage "db" needs a Lucid connection; pass `client` (or `resolveClient` for database tenancy), or set `storage: \'files\'` to keep content as Markdown files',
    );
  }

  const engine = options.engine ?? (options.client ? detectEngine(options.client) : 'pg');
  const localization = resolveLocalization(options.config);
  const defaultLocale = options.locale ?? localization.defaultLocale;

  let spec = compileSchema(options.config, { engine });

  const env: StoreEnv = {
    config: options.config,
    getSpec: () => spec,
    engine,
    client: options.client ?? null,
    resolveClient: options.resolveClient,
    storage,
    // A relative `files.root` is relative to the app, like every other Adonis path.
    root: options.root ?? (storage.kind === 'files' ? resolve(storage.root) : null),
    media: options.media,
    observer: options.observer,
    events: options.events,
  };

  const makeStore = createStore(env);

  function instance(overrides: Overrides = {}): Cms<C> {
    const scope: StorageScope = {
      tenant: overrides.tenant !== undefined ? overrides.tenant : (options.tenant ?? null),
      user: overrides.user !== undefined ? overrides.user : options.user,
      req: overrides.req ?? options.req ?? null,
      locale: overrides.locale ?? defaultLocale,
    };
    const store: CmsStore = makeStore(scope);

    return {
      get spec() {
        return spec;
      },

      get config() {
        return options.config as C;
      },

      get user() {
        return scope.user;
      },

      get tenant() {
        return scope.tenant;
      },

      collection<S extends string>(slug: S): CmsCollectionApi<C, S> {
        return {
          async create(data, operation) {
            return (await store.create(
              slug,
              data as Record<string, unknown>,
              operation,
            )) as CmsDocument<C, S>;
          },

          async find(query, operation) {
            const result = await store.find(slug, query, operation);
            return result as unknown as Awaited<ReturnType<CmsCollectionApi<C, S>['find']>>;
          },

          async findOne(query, operation) {
            const result = await store.find(slug, { ...query, limit: 1 }, operation);
            return (result.docs[0] as CmsDocument<C, S> | undefined) ?? null;
          },

          async findByID(id, operation) {
            return (await store.findByID(slug, id, operation)) as CmsDocument<C, S> | null;
          },

          async update(id, data, operation) {
            return (await store.update(
              slug,
              id,
              data as Record<string, unknown>,
              operation,
            )) as CmsDocument<C, S>;
          },

          async delete(id, operation) {
            await store.delete(slug, id, operation);
          },

          async restore(id, operation) {
            return (await store.restore(slug, id, operation)) as CmsDocument<C, S>;
          },

          checkPassword(id, field, password) {
            return store.checkPassword(slug, id, field, password);
          },

          async count(query) {
            const result = await store.find(slug, { ...query, limit: 1 });
            return result.totalDocs;
          },

          async publish(id, operation) {
            return (await store.publish(slug, id, operation)) as CmsDocument<C, S>;
          },

          async unpublish(id, operation) {
            return (await store.unpublish(slug, id, operation)) as CmsDocument<C, S>;
          },

          async versions(id, versionsOptions) {
            return store.versions(slug, id, versionsOptions);
          },

          async discardDraft(id, operation) {
            return (await store.discardDraft(slug, id, operation)) as CmsDocument<C, S>;
          },

          async version(id, version, versionOptions) {
            return store.version(slug, id, version, versionOptions);
          },

          async schedule(id, schedule, operation) {
            return store.schedule(slug, id, schedule, operation);
          },

          async unschedule(id, operation) {
            await store.unschedule(slug, id, operation);
          },

          async scheduled(id, scheduledOptions) {
            return store.scheduled(slug, id, scheduledOptions);
          },

          async restoreVersion(id, version, operation) {
            return (await store.restoreVersion(slug, id, version, operation)) as CmsDocument<C, S>;
          },

          async lock(id, ttlSeconds, lockOptions) {
            return store.lock(slug, id, ttlSeconds, lockOptions);
          },

          async unlock(id, unlockOptions) {
            await store.unlock(slug, id, unlockOptions);
          },
        };
      },

      global<S extends string>(slug: S): CmsGlobalApi<C, S> {
        return {
          async get(operation) {
            const result = await store.find(slug, { limit: 1 }, operation);
            return (result.docs[0] as CmsDocument<C, S> | undefined) ?? null;
          },

          async update(data, operation) {
            const existing = await store.find(slug, { limit: 1 }, { overrideAccess: true });
            const row = existing.docs[0];

            if (row) {
              return (await store.update(
                slug,
                String(row.id),
                data as Record<string, unknown>,
                operation,
              )) as CmsDocument<C, S>;
            }

            return (await store.create(
              slug,
              data as Record<string, unknown>,
              operation,
            )) as CmsDocument<C, S>;
          },
        };
      },

      forTenant(tenant) {
        return instance({ ...overrides, tenant });
      },

      as(user) {
        return instance({ ...overrides, user });
      },

      async refresh() {
        spec = compileSchema(options.config, { engine });
        return spec;
      },

      runDueSchedules(now) {
        return store.runDueSchedules(now);
      },

      events: options.events,

      repoContext() {
        const client = options.resolveClient?.(scope.tenant) ?? options.client;
        if (!client) {
          throw new CmsSchemaError(
            "the files store has no database: api tokens and the built-in login need `storage: 'db'`",
          );
        }

        return {
          spec,
          config: options.config,
          client,
          engine: options.resolveClient ? detectEngine(client) : engine,
          tenant: scope.tenant,
          user: scope.user,
          req: scope.req,
          locale: scope.locale,
          media: options.media,
          observer: options.observer,
          events: options.events,
        };
      },
    };
  }

  return instance();
}
