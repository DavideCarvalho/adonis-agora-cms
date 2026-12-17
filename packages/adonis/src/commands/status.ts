import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { BaseCommand, flags } from '@adonisjs/core/ace';
import type { CommandOptions } from '@adonisjs/core/types/ace';
import { firstRow } from '../db/introspect/index.js';
import { readSchemaState } from '../db/sync.js';
import { resolveStorageCliContext, type StorageCliContext } from './shared.js';

/**
 * Schema state for the `db` store, document counts for either.
 *
 * In `files` mode there is no applied hash to compare — the schema is the config, and the config
 * is code — so the useful answer is where the content lives and how much of it there is.
 */
export default class CmsStatus extends BaseCommand {
  static override commandName = 'cms:status';
  static override description = 'Show the CMS schema state and document counts';
  static override options: CommandOptions = { startApp: true };

  @flags.boolean({ description: 'Print status as JSON', alias: 'j' })
  declare json: boolean;

  @flags.string({ description: 'Database connection to inspect', alias: 'c' })
  declare connection: string;

  override async run(): Promise<void> {
    const context = await resolveStorageCliContext(this.app, this.connection);

    if (!context.client) {
      await this.reportFiles(context);
      return;
    }

    const { spec, client } = context;
    const state = await readSchemaState(client, spec.tablePrefix);
    const inSync = state?.hash === spec.hash;

    const counts: Record<string, number> = {};
    for (const table of spec.tables) {
      if (table.kind !== 'collection' && table.kind !== 'global') continue;
      try {
        const row = firstRow(await client.raw(`select count(*) as total from ${table.name}`));
        counts[table.slug] = Number(row?.total ?? 0);
      } catch {
        counts[table.slug] = 0;
      }
    }

    if (this.json) {
      this.logger.log(
        JSON.stringify({ storage: 'db', inSync, state, hash: spec.hash, counts }, null, 2),
      );
      return;
    }

    this.logger.log(`storage: db`);
    this.logger.log(`schema: ${inSync ? 'up to date' : 'drift detected'}`);
    if (state) {
      this.logger.log(`applied: ${state.appliedAt?.toISOString() ?? 'unknown'} (${state.hash})`);
    } else {
      this.logger.log('applied: never (run `node ace cms:sync` or a migration)');
    }
    this.logger.log(`current: ${spec.hash}`);
    this.logger.log(`tables: ${spec.tables.length}`);
    this.logger.log('');
    for (const [slug, total] of Object.entries(counts)) {
      this.logger.log(`  ${slug}: ${total}`);
    }

    this.exitCode = inSync ? 0 : 1;
  }

  private async reportFiles(context: StorageCliContext): Promise<void> {
    const extension = context.storage.extension;
    const counts: Record<string, number> = {};

    const count = async (directory: string): Promise<number> => {
      try {
        const names = await readdir(directory);
        return names.filter((name) => name.endsWith(`.${extension}`)).length;
      } catch {
        return 0;
      }
    };

    for (const collection of context.config.collections ?? []) {
      counts[collection.slug] = await count(join(context.root, collection.slug));
    }
    for (const item of context.config.globals ?? []) {
      counts[item.slug] = await count(join(context.root, '_globals'));
    }

    const payload = {
      storage: 'files',
      root: context.storage.root,
      absolute: context.root,
      extension,
      git: context.storage.git,
      counts,
    };

    if (this.json) {
      this.logger.log(JSON.stringify(payload, null, 2));
      return;
    }

    this.logger.log('storage: files (Markdown in the repository, no database)');
    this.logger.log(`root: ${payload.root} (${payload.absolute})`);
    this.logger.log(`extension: .${extension}`);
    this.logger.log(`history: ${payload.git ? 'git' : 'off'}`);
    this.logger.log('');
    for (const [slug, total] of Object.entries(counts)) {
      this.logger.log(`  ${slug}: ${total}`);
    }

    this.exitCode = 0;
  }
}
