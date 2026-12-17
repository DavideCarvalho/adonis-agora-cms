import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import CmsEjectAdmin, { ejectAdminScaffold } from '../../src/commands/eject_admin.js';
import { getCommand, getMetaData } from '../../src/commands/main.js';

let appRoot: string;
let adminSrc: string;
let reactSrc: string;

afterEach(async () => {
  for (const dir of [appRoot, adminSrc, reactSrc]) {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function fixture() {
  appRoot = await mkdtemp(join(tmpdir(), 'cms-eject-app-'));
  adminSrc = await mkdtemp(join(tmpdir(), 'cms-eject-admin-'));
  reactSrc = await mkdtemp(join(tmpdir(), 'cms-eject-react-'));
  await mkdir(join(adminSrc, 'app'), { recursive: true });
  await mkdir(join(adminSrc, 'agora-kit'), { recursive: true });
  await writeFile(join(adminSrc, 'app/main.tsx'), 'export const main = true;\n');
  await writeFile(join(adminSrc, 'app/main.spec.ts'), 'test only\n');
  await writeFile(join(adminSrc, 'agora-kit/ui.ts'), 'export const ui = true;\n');
  await writeFile(join(reactSrc, 'index.ts'), 'export const react = true;\n');
  await writeFile(join(reactSrc, 'preview.ts'), 'export const preview = true;\n');
}

describe('cms:eject-admin scaffold', () => {
  test('copies sources and writes entry, vite config, index and README', async () => {
    await fixture();
    const result = await ejectAdminScaffold({
      appRoot,
      adminSrcDir: adminSrc,
      reactSrcDir: reactSrc,
    });

    const root = join(appRoot, 'resources/js/admin');
    expect(result.root).toBe(root);
    expect(result.created).toContain('resources/js/admin/entry.tsx');
    expect(result.created).toContain('resources/js/admin/vite.config.ts');
    expect(result.created).toContain('resources/js/admin/index.html');
    expect(result.created).toContain('resources/js/admin/app/main.tsx');
    expect(result.created).toContain('resources/js/admin/react/src/preview.ts');
    // Specs don't ship into the app copy.
    expect(existsSync(join(root, 'app/main.spec.ts'))).toBe(false);

    const entry = await readFile(join(root, 'entry.tsx'), 'utf8');
    expect(entry).toContain('mountCmsAdmin()');
    const viteConfig = await readFile(join(root, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain('cmsAdmin()');
  });

  test('keeps existing files without force, overwrites with it', async () => {
    await fixture();
    const root = join(appRoot, 'resources/js/admin');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'entry.tsx'), 'my custom entry\n');

    const first = await ejectAdminScaffold({
      appRoot,
      adminSrcDir: adminSrc,
      reactSrcDir: reactSrc,
    });
    expect(first.skipped).toContain('resources/js/admin/entry.tsx');
    expect(await readFile(join(root, 'entry.tsx'), 'utf8')).toBe('my custom entry\n');

    await ejectAdminScaffold({
      appRoot,
      adminSrcDir: adminSrc,
      reactSrcDir: reactSrc,
      force: true,
    });
    expect(await readFile(join(root, 'entry.tsx'), 'utf8')).toContain('mountCmsAdmin()');
  });

  test('command metadata matches the class and resolves through the barrel', async () => {
    const meta = await getMetaData();
    const entry = meta.find((item) => item.commandName === 'cms:eject-admin');
    expect(entry).toBeDefined();
    const {
      filePath: _f,
      exportName,
      ...listed
    } = entry as typeof entry & {
      exportName?: string;
    };
    expect(listed).toEqual(
      (CmsEjectAdmin as unknown as { serialize(): Record<string, unknown> }).serialize(),
    );
    expect(await getCommand({ commandName: 'cms:eject-admin' })).toBe(CmsEjectAdmin);
  });
});
