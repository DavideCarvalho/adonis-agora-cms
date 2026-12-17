import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CmsConfig } from '../config/types.js';
import { resolveStorage } from '../config/types.js';
import type { Cms } from '../local_api/index.js';
import { createCms } from '../local_api/index.js';

export type CreateTestFilesCmsOptions<C extends CmsConfig> = {
  /** Must declare `storage: 'files'`; the root is overridden by this kit. */
  config: C;
  /** Content root. A temporary directory by default, removed by `destroy()`. */
  root?: string;
  /** The user the first instance answers for. */
  user?: unknown;
  tenant?: string | null;
};

export type TestFilesCms<C extends CmsConfig> = {
  /** The content directory the kit owns. */
  readonly root: string;
  /** Rebuilt whenever `actAs`/`actAsTenant` changes the scope, so read it again after those. */
  readonly cms: Cms<C>;
  actAs(user: unknown): void;
  actAsTenant(tenant: string | null): void;
  current(): { user: unknown; tenant: string | null };
  destroy(): Promise<void>;
};

/**
 * Harness for the `files` store: a temporary content directory, nothing else.
 *
 * The `db` store gets an in-memory SQLite per test; this one gets a directory per test, so a suite
 * can write documents, read them back and assert on the files themselves.
 *
 * ```ts
 * const kit = await createTestFilesCms({ config });
 * await kit.cms.collection('posts').create({ title: 'Hello' });
 * expect(await readFile(join(kit.root, 'posts', 'hello.md'), 'utf8')).toContain('title: Hello');
 * await kit.destroy();
 * ```
 */
export async function createTestFilesCms<C extends CmsConfig>(
  options: CreateTestFilesCmsOptions<C>,
): Promise<TestFilesCms<C>> {
  if (resolveStorage(options.config).kind !== 'files') {
    throw new Error(
      "createTestFilesCms needs `storage: 'files'` in the config; use createTestCms for the db store",
    );
  }

  const owned = options.root === undefined;
  const root = options.root ?? (await mkdtemp(join(tmpdir(), 'adonis-cms-')));
  let user: unknown = options.user ?? null;
  let tenant: string | null = options.tenant ?? null;

  const build = (): Cms<C> => createCms({ config: options.config, root, user, tenant });
  let cms = build();

  return {
    root,

    get cms() {
      return cms;
    },

    actAs(next: unknown) {
      user = next;
      cms = build();
    },

    actAsTenant(next: string | null) {
      tenant = next;
      cms = build();
    },

    current() {
      return { user, tenant };
    },

    async destroy() {
      // A root the caller passed in is theirs to keep.
      if (owned) await rm(root, { recursive: true, force: true });
    },
  };
}
