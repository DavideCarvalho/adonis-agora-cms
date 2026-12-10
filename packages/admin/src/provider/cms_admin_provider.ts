import { readFile } from 'node:fs/promises';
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
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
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
export default class CmsAdminProvider {
  constructor(protected app: ApplicationService) {}

  async boot(): Promise<void> {
    const config = this.app.config.get('cms') as { admin?: { path?: string } } | undefined;
    const basePath = (config?.admin?.path ?? '/admin').replace(/\/$/, '') || '/admin';
    const root = new URL('../spa/', import.meta.url);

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

      const body = await readSpaFile(root, file, basePath);
      if (!body) {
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
      ctx.response.send(body.body);
    };

    router.get(basePath, serve);
    router.get(`${basePath}/*`, serve);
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
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//');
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
