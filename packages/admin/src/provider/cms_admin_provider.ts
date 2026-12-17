import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ApplicationService } from '@adonisjs/core/types';

/** The `createCmsConsole` value `@adonis-agora/cms` binds at `'cms.console'`, read structurally. */
type CmsConsoleLike = {
  shellFields(ctx: unknown): Promise<unknown>;
  register(container: unknown, router: unknown, logger?: unknown): Promise<void>;
  authorize?(ctx: unknown): Promise<{ allowed: boolean; reason?: string; redirectTo?: string }>;
};

const CMS_CONSOLE_BINDING = 'cms.console';
/** The id of the page's JSON data block; the SPA reads it with `readShellConfig`. */
export const CONFIG_ELEMENT_ID = 'cms-config';

const BASE_PLACEHOLDER = '/__CMS_ADMIN__/';

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

const TEXTUAL = new Set(['.js', '.mjs', '.css', '.html', '.json']);

type RouterLike = {
  get(path: string, handler: (context: unknown) => unknown): unknown;
};

type ContainerLike = {
  hasBinding(binding: string): boolean;
  make(binding: string): Promise<unknown>;
};

type ContextLike = {
  request: { url(): string };
  response: {
    header(name: string, value: string): void;
    status(code: number): { send(body: unknown): void };
    send(body: unknown): void;
  };
};

/**
 * Serves the built admin SPA.
 *
 * The bundle is built with a placeholder base so the same build mounts under any
 * `admin.path`: the placeholder is rewritten per request, and unknown paths fall back to
 * `index.html` so hash routes survive a reload.
 *
 * The panel is an Agora console: it joins the app's `'agora.consoles'` registry (through the
 * console `@adonis-agora/cms` binds at `'cms.console'`), and every `index.html` carries a JSON data
 * block (`#cms-config`) with the console switcher, ⌘K search, the signed-in viewer and the sign-out.
 */
/**
 * An ejected panel (`node ace cms:eject-admin`) lives at `resources/js/admin` in the
 * app: its `dist/` is served in production, and in development its own Vite server
 * runs in middleware mode under the admin path (Fast Refresh included). Without an
 * ejected project, the embedded prebuilt SPA serves as always.
 */
type DevServerLike = {
  middlewares: { handle: (req: unknown, res: unknown, next: () => void) => void };
  transformIndexHtml: (url: string, html: string) => Promise<string>;
  close: () => Promise<void>;
};

export function ejectedAdminDirs(appRoot: string): {
  project: string;
  dist: string;
  hasProject: boolean;
  hasBuild: boolean;
} {
  const project = join(appRoot, 'resources/js/admin');
  const dist = join(project, 'dist');
  const hasProject = [
    'vite.config.ts',
    'vite.config.js',
    'vite.config.mts',
    'vite.config.mjs',
  ].some((name) => existsSync(join(project, name)));
  return { project, dist, hasProject, hasBuild: existsSync(join(dist, 'index.html')) };
}

export default class CmsAdminProvider {
  constructor(protected app: ApplicationService) {}

  private devServer: DevServerLike | null = null;
  private devServerPromise: Promise<DevServerLike | null> | null = null;

  async boot(): Promise<void> {
    const config = this.app.config.get('cms') as { admin?: { path?: string } } | undefined;
    const basePath = (config?.admin?.path ?? '/admin').replace(/\/$/, '') || '/admin';
    const appRootPath =
      this.app.appRoot instanceof URL ? fileURLToPath(this.app.appRoot) : String(this.app.appRoot);
    const ejected = ejectedAdminDirs(appRootPath);
    const root = ejected.hasBuild
      ? pathToFileURL(`${ejected.dist}/`)
      : new URL('../spa/', import.meta.url);

    // Ejected + development: mount the project's own Vite (middleware mode) so edits
    // to the copied sources hot-refresh. Creation starts on the FIRST panel request
    // (see ensureDevServer below), never at boot: a Vite server keeps watchers alive,
    // so spawning one during boot hangs every ace command's exit in an ejected app.

    const router = (await this.app.container.make('router')) as RouterLike;
    const container = this.app.container as unknown as ContainerLike;

    // The CMS provider binds its console during its own boot; join the registry once every
    // provider has booted, whatever their order in adonisrc.
    this.app.booted(async () => {
      if (!container.hasBinding(CMS_CONSOLE_BINDING)) return;
      const cmsConsole = (await container.make(CMS_CONSOLE_BINDING)) as CmsConsoleLike;
      let logger: unknown;
      try {
        logger = await container.make('logger');
      } catch {
        logger = undefined;
      }
      await cmsConsole.register(this.app.container, router, logger);
    });

    const page = async (context: unknown, html: string): Promise<string> => {
      if (!container.hasBinding(CMS_CONSOLE_BINDING)) return html;
      try {
        const cmsConsole = (await container.make(CMS_CONSOLE_BINDING)) as CmsConsoleLike;
        return injectDataBlock(html, await cmsConsole.shellFields(context));
      } catch {
        // The shell fields are extras: without them the panel still works, minus switcher and footer.
        return html;
      }
    };

    // The shell page is gated by the console's `authorize` (`admin.authorize` in the CMS config,
    // the shared Agora console contract); static assets are public — the data behind them is
    // governed by the REST access rules. A missing gate (an older console copy) serves as before.
    const gate = async (context: unknown): Promise<boolean> => {
      if (!container.hasBinding(CMS_CONSOLE_BINDING)) return true;
      let decision: Awaited<ReturnType<NonNullable<CmsConsoleLike['authorize']>>> | undefined;
      try {
        const cmsConsole = (await container.make(CMS_CONSOLE_BINDING)) as CmsConsoleLike;
        if (typeof cmsConsole.authorize !== 'function') return true;
        decision = await cmsConsole.authorize(context);
      } catch {
        decision = { allowed: false, reason: 'forbidden' };
      }
      const action = panelShellAction(decision);
      if (action.type === 'serve') return true;
      const ctx = context as ContextLike;
      if (action.type === 'redirect') {
        ctx.response.header('location', action.to);
        ctx.response.status(302).send('');
        return false;
      }
      ctx.response.status(action.status).send(action.message);
      return false;
    };

    const serve = async (context: unknown) => {
      const ctx = context as ContextLike;
      const url = ctx.request.url().split('?')[0] ?? '';
      const relative = url.startsWith(basePath) ? url.slice(basePath.length) : url;
      const file = relative === '' || relative === '/' ? '/index.html' : relative;

      const devServer =
        this.devServer ??
        (ejected.hasProject && this.app.inDev
          ? await Promise.race([
              this.ensureDevServer(ejected.project),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
            ])
          : null);
      if (devServer) {
        if (file === '/index.html') {
          if (!(await gate(context))) return;
          const raw = await readFile(join(ejected.project, 'index.html'), 'utf8').catch(() => null);
          if (raw) {
            const transformed = await devServer.transformIndexHtml(url, raw).catch(() => raw);
            sendPage(ctx, await page(context, transformed));
            return;
          }
        }
        const nodeReq =
          (ctx.request as unknown as { request?: unknown }).request ??
          (ctx.request as unknown as { raw?: unknown }).raw;
        const nodeRes = (ctx.response as unknown as { response?: unknown }).response;
        if (nodeReq && nodeRes) {
          await new Promise<void>((resolve) => {
            devServer.middlewares.handle(nodeReq, nodeRes, () => resolve());
          });
          return;
        }
      }

      const body = await readSpaFile(root, file, basePath);
      if (!body) {
        // A missing asset (a stale hashed bundle, a typo) must 404 instead of
        // returning index.html with a 200 — the browser would try to run HTML
        // as a script or stylesheet. Extensionless paths still fall back to the
        // shell so client-side routes survive a reload.
        if (isAssetPath(file)) {
          ctx.response.status(404).send('Not found');
          return;
        }
        const html = await readSpaFile(root, '/index.html', basePath);
        if (!html) {
          ctx.response
            .status(404)
            .send('Admin bundle not built. Run `pnpm --filter @adonis-agora/cms-admin build`.');
          return;
        }
        if (!(await gate(context))) return;
        sendPage(ctx, await page(context, String(html.body)));
        return;
      }

      if (file === '/index.html') {
        if (!(await gate(context))) return;
        sendPage(ctx, await page(context, String(body.body)));
        return;
      }
      ctx.response.header('content-type', body.contentType);
      ctx.response.header(
        'cache-control',
        relative.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=0, must-revalidate',
      );
      ctx.response.send(body.body);
    };

    router.get(basePath, serve);
    router.get(`${basePath}/*`, serve);
  }

  /** Starts the ejected project's Vite on first use; never called from boot. */
  private ensureDevServer(project: string): Promise<DevServerLike | null> {
    if (!this.devServerPromise) {
      this.devServerPromise = (async (): Promise<DevServerLike | null> => {
        try {
          const vite = (await import('vite')) as unknown as {
            createServer: (options: Record<string, unknown>) => Promise<DevServerLike>;
          };
          this.devServer = await vite.createServer({
            root: project,
            logLevel: 'warn',
            appType: 'spa',
            server: { middlewareMode: true },
          });
        } catch (error) {
          console.warn(
            '[cms-admin] ejected admin dev server unavailable, serving the build instead:',
            error instanceof Error ? error.message : error,
          );
          this.devServer = null;
        }
        return this.devServer;
      })();
    }
    return this.devServerPromise;
  }

  async shutdown(): Promise<void> {
    await this.devServerPromise?.catch(() => null);
    await this.devServer?.close().catch(() => undefined);
    this.devServer = null;
    this.devServerPromise = null;
  }
}

/** What the provider does with a console `authorize` verdict on the shell page. */
export type PanelShellAction =
  | { type: 'serve' }
  | { type: 'redirect'; to: string }
  | { type: 'deny'; status: 401 | 403; message: string };

/**
 * Map a console `authorize` verdict to the shell response: allowed serves; a same-origin
 * `redirectTo` (the sign-in page) redirects a page navigation; anything else is denied — `401`
 * when unauthenticated, `403` otherwise. A redirect off-origin is refused and denied instead:
 * the verdict comes from app config, but a `//host` or absolute URL must never turn the panel
 * into an open redirector.
 */
export function panelShellAction(
  decision: { allowed: boolean; reason?: string; redirectTo?: string } | undefined,
): PanelShellAction {
  if (decision?.allowed) return { type: 'serve' };
  if (decision?.redirectTo && isSameOriginPath(decision.redirectTo)) {
    return { type: 'redirect', to: decision.redirectTo };
  }
  return decision?.reason === 'unauthenticated'
    ? { type: 'deny', status: 401, message: 'Sign in to open the CMS panel.' }
    : { type: 'deny', status: 403, message: 'Forbidden: you may not open the CMS panel.' };
}

function isSameOriginPath(path: unknown): path is string {
  if (typeof path !== 'string' || !path.startsWith('/') || /[\r\n\t\\]/.test(path)) return false;
  try {
    const base = 'http://panel.invalid';
    return new URL(path, base).origin === base;
  } catch {
    return false;
  }
}

/** A path whose last segment has a file extension (other than .html) is an asset, not a route. */
function isAssetPath(file: string): boolean {
  const name = file.slice(file.lastIndexOf('/') + 1);
  return /\.[a-z0-9]+$/i.test(name) && !/\.html?$/i.test(name);
}

/** The page carries the viewer and a CSRF token: never cache it. */
function sendPage(ctx: ContextLike, html: string): void {
  ctx.response.header('content-type', 'text/html; charset=utf-8');
  ctx.response.header('cache-control', 'no-store, must-revalidate');
  ctx.response.send(html);
}

/**
 * Adds the console's JSON data block before `</head>`. A `type="application/json"` script is data,
 * not code, so a CSP that drops un-nonced scripts leaves it alone. `<`, `>` and `&` are escaped so
 * no value can close the element.
 */
export function injectDataBlock(html: string, fields: unknown): string {
  const json = JSON.stringify(fields ?? {})
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const block = `<script type="application/json" id="${CONFIG_ELEMENT_ID}">${json}</script>`;
  return html.includes('</head>')
    ? html.replace('</head>', () => `${block}</head>`)
    : `${block}${html}`;
}

async function readSpaFile(
  root: URL,
  file: string,
  basePath: string,
): Promise<{ body: string | Uint8Array; contentType: string } | null> {
  const normalized = file.replace(/^\/+/, '');
  if (normalized.includes('..')) return null;

  const extension = normalized.slice(normalized.lastIndexOf('.'));
  const target = new URL(normalized || 'index.html', root);

  try {
    const buffer = await readFile(target);
    const contentType = CONTENT_TYPES[extension] ?? 'application/octet-stream';

    if (!TEXTUAL.has(extension)) return { body: buffer, contentType };

    const text = buffer.toString('utf8').split(BASE_PLACEHOLDER).join(`${basePath}/`);
    return { body: text, contentType };
  } catch {
    return null;
  }
}
