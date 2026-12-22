import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { ApplicationService } from '@adonisjs/core/types';
import { setCms } from '../services/main.js';
import { resolveApiToken } from '../src/auth/api_tokens.js';
import { detectAttemptStore } from '../src/auth/attempt_store.js';
import { type BuiltinAuth, registerAuthRoutes } from '../src/auth/builtin.js';
import type { CmsConfig, CmsUploadHandler, UploadsConfig } from '../src/config/types.js';
import { resolveDbConfig, resolveStorage, resolveTenancy } from '../src/config/types.js';
import { validateConfig } from '../src/config/validate.js';
import { CMS_CONSOLE_BINDING, createCmsConsole } from '../src/console/cms_console.js';
import { detectEngine, readSchemaState, syncCmsSchema } from '../src/db/sync.js';
import type { CmsKnex } from '../src/db/types.js';
import { registerCmsDevTools } from '../src/dev_tools/tools.js';
import { CmsConfigError, CmsSchemaError } from '../src/errors.js';
import { createCmsEvents } from '../src/integrations/durable.js';
import type { BuiltIntegrations } from '../src/integrations/factories.js';
import { buildAdapters } from '../src/integrations/factories.js';
import { describeCmsDatabase } from '../src/integrations/stack.js';
import { listenQueuedWebhooks, listenWebhooks } from '../src/integrations/webhooks.js';
import { createCms } from '../src/local_api/index.js';
import type { CmsRouter, RegisterCmsRoutesOptions, RouteContext } from '../src/rest/routes.js';
import { registerCmsRoutes } from '../src/rest/routes.js';
import { compileSchema } from '../src/schema/compile.js';

type LucidDatabase = {
  connection(name?: string): { getWriteClient(): unknown };
};

type UploadRouteContext = {
  request: {
    qs?(): Record<string, unknown>;
    headers?(): Record<string, string>;
    file(name: string): {
      clientName: string;
      size?: number;
      type?: string;
      headers?: Record<string, string>;
      tmpPath?: string;
      toBuffer?: () => Promise<Buffer>;
    } | null;
  };
  response: {
    status(code: number): { json(payload: unknown): unknown };
  };
};

/** Container access the login-attempt detection needs. */
type BindingContainer = {
  hasBinding(name: string): boolean;
  make(name: string): Promise<unknown>;
};

function matchesMime(mimeType: string, accepted: readonly string[]): boolean {
  return accepted.some((pattern) =>
    pattern.endsWith('/*') ? mimeType.startsWith(pattern.slice(0, -1)) : pattern === mimeType,
  );
}

/**
 * Wires the CMS into the app.
 *
 * - validates the config at boot;
 * - registers the REST routes when `rest.enabled !== false`;
 * - in `managed` mode applies the schema in development/test and only reports drift in
 *   production — DDL never runs silently against a production database.
 */
export default class CmsProvider {
  constructor(protected app: ApplicationService) {}

  register() {
    const container = this.app.container as unknown as {
      singleton(name: string, factory: () => unknown): void;
    };
    container.singleton('cms.config', () => this.app.config.get('cms'));
  }

  private scheduler: ReturnType<typeof setInterval> | undefined;
  private schedulerTickRunning = false;

  async boot(): Promise<void> {
    const declared = this.app.config.get('cms') as CmsConfig | undefined;
    if (!declared) return;
    const config = await buildAdapters(declared, this.app as never);

    const errors = validateConfig(config);
    if (errors.length > 0) {
      throw new CmsConfigError(
        'config',
        `invalid CMS configuration:\n${errors.map((error) => `  - ${error.message}`).join('\n')}`,
      );
    }

    const storage = resolveStorage(config);
    const filesMode = storage.kind === 'files';

    // For telescope's Architecture page: the documents live in the default Lucid connection.
    if (!filesMode) describeCmsDatabase(declared, this.app.config.get('database', undefined));

    const hasLucid = (
      this.app.container as unknown as { hasBinding(name: string): boolean }
    ).hasBinding('lucid.db');

    if (!filesMode && !hasLucid) {
      throw new CmsConfigError('db', 'the CMS needs Lucid: run `node ace add @adonisjs/lucid`');
    }

    const database = filesMode
      ? null
      : ((await this.app.container.make('lucid.db')) as LucidDatabase);
    const client = database ? (database.connection().getWriteClient() as CmsKnex) : null;
    const engine = client ? detectEngine(client) : 'pg';
    const spec = compileSchema(config, { engine });
    const events = createCmsEvents();
    const integrations = config.integrations as BuiltIntegrations | undefined;

    // Database tenancy isolates by connection, so every scoped instance — REST, the dev tools and
    // the CLI all go through `forTenant` — has to answer on its tenant's connection.
    const tenancy = resolveTenancy(config);
    const tenantConnection = tenancy.connection;
    const resolveClient =
      tenancy.strategy === 'database' && tenantConnection && database
        ? (tenant: string | null): CmsKnex =>
            database
              .connection(tenant === null ? undefined : tenantConnection(tenant))
              .getWriteClient() as CmsKnex
        : undefined;

    const cms = createCms({
      config,
      engine,
      ...(client ? { client } : {}),
      ...(resolveClient ? { resolveClient } : {}),
      // Content lives next to the app, in a directory that is part of the repository —
      // unless `files.root` is absolute, which points at a persistent directory outside
      // the build output.
      ...(filesMode
        ? {
            root: isAbsolute(storage.root) ? storage.root : this.app.makePath(storage.root),
          }
        : {}),
      events,
      ...(typeof integrations?.media === 'object' ? { media: integrations.media } : {}),
      ...(integrations?.observer ? { observer: integrations.observer } : {}),
    });
    if (config.webhooks?.length) {
      if (integrations?.jobs) listenQueuedWebhooks(events, config.webhooks, integrations.jobs);
      else listenWebhooks(events, config.webhooks);
    }
    if (!filesMode) this.startScheduler(config, cms);
    for (const listener of config.listeners ?? []) {
      events.on(async (event) => {
        try {
          await listener(event, cms);
        } catch (error) {
          console.error('[cms] write listener failed', error);
        }
      });
    }

    // Server-side entry point for app code (routes, jobs, server components):
    // `import cms from '@adonis-agora/cms/services/main'` returns this same instance, with hooks
    // and access applied. The binding stays for anyone who prefers the container.
    (
      this.app.container as unknown as {
        singleton(name: string, factory: () => unknown): void;
      }
    ).singleton('cms', () => cms);
    setCms(cms);

    if (config.rest?.enabled !== false) {
      await this.registerRoutes(config, cms);
      await this.registerDevTools(config, cms);
      // The admin as an Agora console (switcher, ⌘K, viewer, sign-out). `@adonis-agora/cms-admin`
      // registers it in `'agora.consoles'` when it mounts the panel; without the panel it stays idle.
      const cmsConsole = createCmsConsole({
        cms,
        request: this.requestOptions(config, cms),
        inProduction: this.app.inProduction,
      });
      (
        this.app.container as unknown as {
          singleton(name: string, factory: () => unknown): void;
        }
      ).singleton(CMS_CONSOLE_BINDING, () => cmsConsole);
      const auth = config.integrations?.auth as BuiltinAuth | undefined;
      if (auth?.builtin && !filesMode) {
        const attemptStore = await this.loginAttemptStore(auth);
        registerAuthRoutes(
          (await this.app.container.make('router')) as CmsRouter,
          cms as never,
          auth,
          {
            prefix: config.rest?.prefix ?? '/api/cms',
            adminPath: config.admin?.path ?? '/admin',
            ...(attemptStore ? { attemptStore } : {}),
          },
        );
      }
    }

    if (config.uploads) {
      await this.registerUploadRoute(config, cms);
    }

    // Past this point the provider is doing database work only.
    if (!client) return;
    if (resolveDbConfig(config).schema !== 'managed') return;

    if (this.app.inProduction) {
      const state = await readSchemaState(client, spec.tablePrefix);
      if (state?.hash !== spec.hash) {
        const logger = await this.app.container.make('logger');
        (logger as { error(message: string): void }).error(
          'cms: schema drift detected. Run `node ace cms:sync` before serving traffic.',
        );
      }
      return;
    }

    try {
      await syncCmsSchema(client, spec, { engine });
    } catch (error) {
      // Removing a field must not stop the app, or the command that would apply it could not run.
      if (!(error instanceof CmsSchemaError)) throw error;
      const logger = await this.app.container.make('logger');
      (logger as { warn(message: string): void }).warn(
        'cms: the schema was not updated, it would delete data. See it with `node ace cms:diff`, apply it with `node ace cms:sync --force`.',
      );
    }
  }

  /**
   * `POST {prefix}/uploads` — the endpoint behind the admin's upload dropzone.
   *
   * The provider normalizes the Adonis multipart file into `CmsUploadFile` and hands it to
   * `config.uploads.handler`, so the handler never depends on `@adonisjs/core`. Files are read
   * into memory: uploads here are assets (images, PDFs), not streamed archives.
   */
  private async registerUploadRoute(
    config: CmsConfig,
    cms: ReturnType<typeof createCms>,
  ): Promise<void> {
    const router = (await this.app.container.make('router')) as CmsRouter;
    const prefix = config.rest?.prefix ?? '/api/cms';
    const uploads = config.uploads as (UploadsConfig & { handler: CmsUploadHandler }) | undefined;

    if (!uploads) return;

    router.post(`${prefix}/uploads`, async (context) => {
      const ctx = context as UploadRouteContext;
      const write = ctx.response.status(403);

      const authorization = ctx.request.headers?.().authorization ?? '';
      const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7) : null;
      // There are no api tokens without a database, so a files store has no bearer principal.
      const principal =
        bearer && resolveStorage(config).kind !== 'files'
          ? await resolveApiToken(cms.repoContext(), bearer)
          : null;

      if (principal && !principal.abilities.includes('write')) {
        write.json({ error: { code: 'CMS_FORBIDDEN', message: 'token is read-only' } });
        return;
      }

      if (this.app.inProduction && !principal && config.rest?.publicWrites !== true) {
        const auth = (config.integrations as BuiltIntegrations | undefined)?.auth;
        const user = auth
          ? await auth.resolveUser(context)
          : (context as { auth?: { user?: unknown } }).auth?.user;
        if (!user) {
          ctx.response.status(401).json({
            error: { code: 'CMS_UNAUTHORIZED', message: 'sign in to upload' },
          });
          return;
        }
      }

      const file = ctx.request.file('file');
      if (!file) {
        ctx.response.status(400).json({
          error: {
            code: 'CMS_UPLOAD_MISSING',
            message:
              'expected a "file" part: let the bodyparser auto-process multipart on this route (config/bodyparser.ts → multipart.autoProcess includes the uploads path)',
          },
        });
        return;
      }

      // Adonis reports the part's type as `image` (top level) in `file.type`; the full value with
      // the subtype lives in the part headers.
      const mimeType =
        (file.headers?.['content-type'] ?? '').split(';')[0]?.trim() ||
        file.type ||
        'application/octet-stream';
      const size = file.size ?? 0;

      if (uploads.maxSize && size > uploads.maxSize) {
        ctx.response.status(413).json({
          error: { code: 'CMS_UPLOAD_TOO_LARGE', message: `file exceeds ${uploads.maxSize} bytes` },
        });
        return;
      }

      if (uploads.mimeTypes?.length && !matchesMime(mimeType, uploads.mimeTypes)) {
        ctx.response.status(415).json({
          error: {
            code: 'CMS_UPLOAD_UNSUPPORTED',
            message: `${mimeType} is not an accepted type`,
          },
        });
        return;
      }

      const contents =
        typeof file.toBuffer === 'function'
          ? await file.toBuffer()
          : await readFile(file.tmpPath ?? '');

      const asset = await uploads.handler(
        { filename: file.clientName, mimeType, size, contents },
        {
          field: String(ctx.request.qs?.().field ?? ''),
          collection: String(ctx.request.qs?.().collection ?? ''),
        },
      );

      ctx.response.status(201).json(asset);
    });
  }

  /**
   * Off unless configured: the web process does not poll the schedule table by default. Run
   * `CmsRunDueSchedules` with durable, or set `schedulerInterval` to poll from every web process.
   * Only the web process polls: ace commands must be able to exit.
   */
  private startScheduler(config: CmsConfig, cms: ReturnType<typeof createCms>): void {
    if (config.schedulerInterval === undefined || config.schedulerInterval === false) return;
    if (this.app.getEnvironment() !== 'web') return;

    const tick = () => {
      if (this.schedulerTickRunning) return;
      this.schedulerTickRunning = true;
      cms
        .runDueSchedules()
        .catch((error: unknown) => {
          console.error('[cms] scheduler tick failed', error);
        })
        .finally(() => {
          this.schedulerTickRunning = false;
        });
    };
    this.scheduler = setInterval(tick, config.schedulerInterval);
    this.scheduler.unref?.();
  }

  async shutdown(): Promise<void> {
    if (this.scheduler) clearInterval(this.scheduler);
  }

  /**
   * The request options the REST routes run with: who the principal is, which tenant and locale.
   * The dev tools on `/mcp/agora` get the same ones, so both surfaces answer alike.
   */
  private requestOptions(
    config: CmsConfig,
    cms: ReturnType<typeof createCms>,
  ): Omit<RegisterCmsRoutesOptions, 'prefix'> {
    const tenancy = resolveTenancy(config);
    return {
      requireUserForWrites: this.app.inProduction && config.rest?.publicWrites !== true,
      resolveToken: (token) => resolveApiToken(cms.repoContext(), token),
      resolveLocale: (context) => {
        const i18n = (context as { i18n?: { locale?: string } }).i18n;
        return i18n?.locale;
      },
      resolveContext: async (context: RouteContext) => {
        const auth = (config.integrations as BuiltIntegrations | undefined)?.auth;
        const user = auth
          ? await auth.resolveUser(context)
          : ((context as { auth?: { user?: unknown } }).auth?.user ?? null);
        const hostname = context.request.hostname?.() ?? '';

        const tenant =
          tenancy.strategy === 'single'
            ? null
            : await tenancy.resolve({ hostname, path: '', request: context });

        return { user, tenant };
      },
    };
  }

  /**
   * Where the built-in login counts failures: the app's `@adonisjs/limiter` or `@adonisjs/redis`
   * when it has one, so the limits hold across processes. Otherwise memory, which production is
   * told about once.
   */
  private async loginAttemptStore(auth: BuiltinAuth) {
    if (auth.builtin.loginAttempts?.store) return undefined;
    const container = this.app.container as unknown as BindingContainer;
    const detected = await detectAttemptStore(container);
    if (detected) return detected.store;
    if (this.app.inProduction) {
      const logger = (await this.app.container.make('logger')) as { warn(message: string): void };
      logger.warn(
        'cms: login attempt limits are counted in memory, per process. With more than one process each counts on its own. Install @adonisjs/limiter or @adonisjs/redis (picked up automatically) or pass `loginAttempts.store` to the builtin auth to share them.',
      );
    }
    return undefined;
  }
  private async registerRoutes(
    config: CmsConfig,
    cms: ReturnType<typeof createCms>,
  ): Promise<void> {
    const router = (await this.app.container.make('router')) as CmsRouter;
    registerCmsRoutes(router, cms, {
      prefix: config.rest?.prefix ?? '/api/cms',
      ...this.requestOptions(config, cms),
    });
  }

  /**
   * Registers the `cms_*` tools into the agora MCP hub (`/mcp/agora`) when the app has
   * `@adonis-agora/agent/mcp_provider`. The CMS has no console gate of its own, so the hub's
   * `devTools.authorize` gates the lib, and each call runs as the request's CMS principal.
   */
  private async registerDevTools(
    config: CmsConfig,
    cms: ReturnType<typeof createCms>,
  ): Promise<void> {
    const outcome = await registerCmsDevTools(
      this.app.container as unknown as {
        hasBinding(binding: string): boolean;
        make(binding: string): Promise<unknown>;
      },
      { cms, request: this.requestOptions(config, cms) },
    );
    if (outcome === 'unsupported' || outcome === 'failed') {
      const logger = (await this.app.container.make('logger')) as { warn(message: string): void };
      logger.warn(
        outcome === 'unsupported'
          ? 'cms: the agora MCP hub is too old for the CMS tools (needs endpoint-authorize); upgrade @adonis-agora/agent'
          : 'cms: registering the CMS tools into the agora MCP hub failed',
      );
    }
  }
}
