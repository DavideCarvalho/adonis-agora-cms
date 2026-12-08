import { CmsSchemaError } from '../errors.js';
import { createDbStore } from './db.js';
import { createFilesStore } from './files/store.js';
import type { StoreEnv, StoreFactory } from './types.js';

/**
 * Picks the store from `storage`.
 *
 * `db` is the default and keeps working exactly as before; `files` keeps each document as a
 * Markdown file in the repository. Nothing above this function learns which one it got.
 */
export function createStore(env: StoreEnv): StoreFactory {
  if (env.storage.kind === 'files') {
    if (!env.root) {
      throw new CmsSchemaError('the files store needs a content root');
    }
    return createFilesStore({ ...env, root: env.root });
  }

  if (!env.client) {
    throw new CmsSchemaError('the db store needs a Lucid connection');
  }
  return createDbStore({ ...env, client: env.client });
}
