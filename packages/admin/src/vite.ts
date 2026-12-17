import { resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Vite plugin for an ejected panel (`node ace cms:eject-admin`): the copied sources
 * under `resources/js/admin/` build as their own project, with the local
 * `@adonis-agora/cms-react` copy aliased in place of the package, React deduped to
 * the app's copy, and the build landing in `dist/` for the admin provider to serve
 * under `admin.path`.
 */
export function cmsAdmin(options: { adminPath?: string } = {}): Plugin {
  const adminPath = (options.adminPath ?? '/admin').replace(/\/$/, '') || '/admin';
  return {
    name: 'cms-admin',
    config(config) {
      const root = config.root ? resolve(config.root) : process.cwd();
      const reactSrc = resolve(root, 'react/src');
      return {
        base: `${adminPath}/`,
        resolve: {
          alias: [
            { find: /^@adonis-agora\/cms-react$/, replacement: resolve(reactSrc, 'index.ts') },
            {
              find: /^@adonis-agora\/cms-react\/(.+)$/,
              replacement: resolve(reactSrc, '$1'),
            },
          ],
          dedupe: ['react', 'react-dom'],
        },
        build: { outDir: 'dist', emptyOutDir: true },
      };
    },
  };
}
