import { isAbsolute } from 'node:path';
import type { ApplicationService } from '@adonisjs/core/types';
import type { CmsConfig, ResolvedStorage } from '../config/types.js';
import { resolveStorage } from '../config/types.js';
import { assertValidConfig } from '../config/validate.js';
import { detectEngine } from '../db/sync.js';
import type { CmsKnex } from '../db/types.js';
import { CmsConfigError } from '../errors.js';
import { compileSchema } from '../schema/compile.js';
import type { Engine, SchemaSpec } from '../schema/types.js';

export type CliContext = {
  config: CmsConfig;
  spec: SchemaSpec;
  client: CmsKnex;
  engine: Engine;
};

/** Either store: `client` is null for `files`, and `root` is where the Markdown lives. */
export type StorageCliContext = {
  config: CmsConfig;
  spec: SchemaSpec;
  storage: ResolvedStorage;
  client: CmsKnex | null;
  engine: Engine;
  root: string;
};

type ConfigRepository = { get(key: string): unknown };
type LucidDatabase = { connection(name?: string): { getWriteClient(): unknown } };

/** Reads and validates `config/cms.ts` from the running app. */
export async function readCliConfig(app: ApplicationService): Promise<CmsConfig> {
  const configRepository = (await app.container.make('config')) as ConfigRepository;
  const config = configRepository.get('cms') as CmsConfig | undefined;

  if (!config) {
    throw new CmsConfigError(
      'config/cms.ts',
      'CMS config not found; run `node ace configure @adonis-agora/cms`',
    );
  }

  assertValidConfig(config);
  return config;
}

/**
 * Resolves the config and — for the `db` store — the write connection.
 *
 * The config comes from the app's config repository (`config/cms.ts`), not from a relative
 * import, so the package works whatever the user's directory layout is.
 */
export async function resolveCliContext(
  app: ApplicationService,
  connectionName?: string,
): Promise<CliContext> {
  const context = await resolveStorageCliContext(app, connectionName);

  if (!context.client) {
    throw new CmsConfigError(
      'storage',
      "this command manages the database schema, and the CMS is on `storage: 'files'`: the content is Markdown in the repository, so there is nothing to sync. `node ace cms:status` lists the documents.",
    );
  }

  return {
    config: context.config,
    spec: context.spec,
    client: context.client,
    engine: context.engine,
  };
}

/** Like {@link resolveCliContext}, but works for both stores. */
export async function resolveStorageCliContext(
  app: ApplicationService,
  connectionName?: string,
): Promise<StorageCliContext> {
  const config = await readCliConfig(app);
  const storage = resolveStorage(config);

  const client =
    storage.kind === 'files'
      ? null
      : (((await app.container.make('lucid.db')) as LucidDatabase)
          .connection(connectionName)
          .getWriteClient() as CmsKnex);

  const engine = client ? detectEngine(client) : 'pg';

  return {
    config,
    spec: compileSchema(config, { engine }),
    storage,
    client,
    engine,
    root: isAbsolute(storage.root) ? storage.root : app.makePath(storage.root),
  };
}
