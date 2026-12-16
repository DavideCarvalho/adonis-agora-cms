import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseCommand, flags } from '@adonisjs/core/ace';
import type { CommandOptions } from '@adonisjs/core/types/ace';

/**
 * Copies of the panel sources an ejected project needs, with the entry and build
 * glue written for the app. The admin provider detects `resources/js/admin` and
 * serves its build (or its Vite dev server) instead of the embedded bundle.
 */
const ENTRY = `import { mountCmsAdmin } from './app/mount.js';

mountCmsAdmin();
`;

const VITE_CONFIG = `import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { cmsAdmin } from '@adonis-agora/cms-admin/vite';

// The panel sources live in this folder (copied by node ace cms:eject-admin):
// edit app/ and react/ freely — the provider serves this project's build in
// production and mounts its Vite dev server here in development.
export default defineConfig({
  plugins: [react(), tailwindcss(), cmsAdmin()],
});
`;

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>CMS</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/entry.tsx"></script>
  </body>
</html>
`;

const README = `# Ejected CMS admin

This is your copy of the panel: the app/ and react/ folders are yours to edit, and the
admin provider serves this project's build under admin.path instead of the
embedded bundle.

## Install the build dependencies (once)

There is no package.json here on purpose: the project resolves its dependencies
from your app's \`node_modules\`, so install them in the app root:

\`\`\`bash
# from the app root
npm install -D vite @vitejs/plugin-react @tailwindcss/vite @tanstack/charts @tiptap/core @tiptap/react @tiptap/starter-kit @tiptap/extension-image @dnd-kit/core @dnd-kit/sortable @dnd-kit/utilities @base-ui/react tw-animate-css @fontsource/sora @fontsource/jetbrains-mono nuqs cmdk class-variance-authority clsx @adonis-agora/filter-client
npm install react react-dom @tanstack/react-query lucide-react tailwind-merge
\`\`\`

## Develop and build

\`\`\`bash
# from the app root
npm run dev                     # the provider mounts this Vite in dev (Fast Refresh)
npx vite build resources/js/admin  # production build into dist/, served by the provider
\`\`\`

Re-running \`node ace cms:eject-admin\` refreshes the copy; use \`--force\` to
overwrite your edits.

Two app-side adjustments so the host app's own build ignores this project:

1. Point your app \`tsconfig.json\` \`include\` at your app folders
   (\`adonisrc.ts\`, \`app/**\`, \`bin/**\`, \`config/**\`, \`start/**\`, ...) instead
   of \`**/*\` — this project builds separately, under different compiler
   settings. (An \`exclude\` entry alone breaks the assembler build in
   Adonis v7, and leaving out \`adonisrc.ts\`/\`bin/**\` drops them from
   the build output.)
2. In production the provider looks for the build at
   \`resources/js/admin/dist\` under the app root it runs from — add
   \`resources/js/admin/dist/**\` to \`metaFiles\` in \`adonisrc.ts\` so
   \`node ace build\` copies it into the built output, and run this
   project's \`vite build\` before \`ace build\`.
   gitignore \`resources/js/admin/dist/\` — it is a build artifact.
`;

export type EjectAdminResult = {
  /** Directory the project was written to (absolute). */
  root: string;
  /** Files written, relative to the app root. */
  created: string[];
  /** Files left untouched because they already existed. */
  skipped: string[];
};

async function copyTree(
  from: string,
  to: string,
  appRoot: string,
  created: string[],
  skipped: string[],
  force: boolean,
): Promise<void> {
  const entries = await readdir(from, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.includes('.spec.') || entry.name === '__snapshots__') continue;
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) {
      await copyTree(source, target, appRoot, created, skipped, force);
      continue;
    }
    if (!entry.isFile()) continue;
    const rel = relative(appRoot, target);
    if (existsSync(target) && !force) {
      skipped.push(rel);
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    await cp(source, target);
    created.push(rel);
  }
}

/**
 * Writes the ejectable panel project under `<appRoot>/resources/js/admin`:
 * the admin app sources, the cms-react sources (aliased in place of the
 * package by the `cmsAdmin()` Vite plugin), and the entry/build glue.
 * Existing files are kept unless `force` — your edits survive a re-run.
 */
export async function ejectAdminScaffold(options: {
  appRoot: string;
  adminSrcDir: string;
  reactSrcDir: string;
  force?: boolean;
}): Promise<EjectAdminResult> {
  const { appRoot, force = false } = options;
  const root = join(appRoot, 'resources/js/admin');
  const created: string[] = [];
  const skipped: string[] = [];

  await copyTree(
    join(options.adminSrcDir, 'app'),
    join(root, 'app'),
    appRoot,
    created,
    skipped,
    force,
  );
  await copyTree(
    join(options.adminSrcDir, 'agora-kit'),
    join(root, 'agora-kit'),
    appRoot,
    created,
    skipped,
    force,
  );
  await copyTree(options.reactSrcDir, join(root, 'react/src'), appRoot, created, skipped, force);

  const glue: Record<string, string> = {
    'entry.tsx': ENTRY,
    'vite.config.ts': VITE_CONFIG,
    'index.html': INDEX_HTML,
    'README.md': README,
  };
  for (const [name, contents] of Object.entries(glue)) {
    const rel = relative(appRoot, join(root, name));
    if (existsSync(join(root, name)) && !force) {
      skipped.push(rel);
      continue;
    }
    await mkdir(root, { recursive: true });
    await writeFile(join(root, name), contents, 'utf8');
    created.push(rel);
  }

  return { root, created, skipped };
}

export default class CmsEjectAdmin extends BaseCommand {
  static override commandName = 'cms:eject-admin';
  static override description =
    'Eject the admin panel source into resources/js/admin to customize it';
  static override options: CommandOptions = { startApp: true };

  @flags.boolean({ description: 'Overwrite existing files', alias: 'f' })
  declare force: boolean;

  override async run(): Promise<void> {
    const appRoot =
      this.app.appRoot instanceof URL ? fileURLToPath(this.app.appRoot) : String(this.app.appRoot);
    let adminSrcDir: string;
    let reactSrcDir: string;
    try {
      const requireFrom = createRequire(join(appRoot, 'package.json'));
      // Packages rarely export `./package.json`; fall back to the main entry's
      // directory (dist/.. is the package root) when the subpath is refused.
      const packageDir = (name: string): string => {
        try {
          return dirname(requireFrom.resolve(`${name}/package.json`));
        } catch {
          const main = dirname(requireFrom.resolve(name));
          return basename(main) === 'dist' ? dirname(main) : main;
        }
      };
      adminSrcDir = join(packageDir('@adonis-agora/cms-admin'), 'src');
      reactSrcDir = join(packageDir('@adonis-agora/cms-react'), 'src');
    } catch {
      this.logger.error(
        'cms:eject-admin needs @adonis-agora/cms-admin and @adonis-agora/cms-react installed. Install them first, then run the command again.',
      );
      this.exitCode = 1;
      return;
    }

    if (!existsSync(adminSrcDir) || !existsSync(reactSrcDir)) {
      this.logger.error(
        'The installed @adonis-agora/cms-admin/@adonis-agora/cms-react packages do not ship their sources (needed to eject). Upgrade to a version that includes them.',
      );
      this.exitCode = 1;
      return;
    }

    const { root, created, skipped } = await ejectAdminScaffold({
      appRoot,
      adminSrcDir,
      reactSrcDir,
      force: this.force === true,
    });

    this.logger.log(`Ejected the admin panel into ${root}`);
    this.logger.log(`  created ${created.length} file(s), kept ${skipped.length} existing`);
    this.logger.log('Next: install the build dependencies listed in resources/js/admin/README.md,');
    this.logger.log('then `npx vite build` there (production) — in development the admin provider');
    this.logger.log('mounts that Vite server for you. Re-run with --force to refresh the copy.');
    this.exitCode = 0;
  }
}
