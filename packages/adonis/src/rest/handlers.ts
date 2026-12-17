import { offsetPage } from '@adonis-agora/filter';
import { toAdminSchema } from '../admin/schema.js';
import type { CmsConfig } from '../config/types.js';
import { CmsNotFoundError, CmsValidationError } from '../errors.js';
import type { Cms } from '../local_api/index.js';
import { previewUrl, signPreviewToken } from '../preview/token.js';
import { toRestError } from './errors.js';
import { parseListQuery, parseVersionsQuery } from './list.js';
import { parseReadOptions } from './parse.js';

export type RestRequest = {
  params: Record<string, string | undefined>;
  query: Record<string, unknown>;
  body: Record<string, unknown> | undefined;
};

export type RestResponse = {
  status: number;
  body: unknown;
};

const NO_CONTENT = 204;

/**
 * HTTP-shaped handlers with no framework types.
 *
 * The Adonis routes are a thin translation layer over these, which keeps the whole REST
 * surface testable without booting a server.
 */
export async function handleAdminSchema(cms: Cms<CmsConfig>): Promise<RestResponse> {
  return run(async () => ({
    status: 200,
    body: await toAdminSchema(cms.config, { user: cms.user }),
  }));
}

/**
 * Issues a short-lived preview token for a document.
 *
 * The site verifies it with the shared secret; the panel only puts it in the iframe URL, so the
 * draft never becomes public.
 */
export async function handlePreviewToken(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const livePreview = cms.config.admin?.livePreview;

    if (!livePreview?.url || !livePreview.secret) {
      return {
        status: 501,
        body: {
          error: {
            code: 'CMS_PREVIEW_DISABLED',
            message: 'configure admin.livePreview.url and admin.livePreview.secret',
          },
        },
      };
    }

    // A preview token is a signed pass to the draft, so minting one requires being
    // able to read it (the draft included): without this, anyone who can guess a
    // slug can preview unpublished documents, secret or not. Unknown ids 404 here
    // instead of after the iframe loads.
    //
    // Only a signed-in caller may ask for the draft overlay; an anonymous caller
    // gets the published view it is allowed to read (and a draft-only document is
    // invisible to it). Asking for `draft: true` anonymously would throw 403.
    const known = cms.config.collections?.some((item) => item.slug === slug);
    const target = known ? cms.collection(slug as never) : null;
    const doc = target ? await target.findByID(id, cms.user ? { draft: true } : {}) : null;
    if (!doc) {
      return {
        status: 404,
        body: { error: { code: 'CMS_NOT_FOUND', message: `"${slug}" ${id} not found` } },
      };
    }

    const own = cms.config.collections?.find((item) => item.slug === slug)?.admin?.livePreview;
    const ownUrl = typeof own === 'object' ? own.url : undefined;
    const ttlSeconds = livePreview.ttlSeconds ?? 300;
    const userId = (cms.user as { id?: unknown } | null)?.id;
    const token = signPreviewToken(
      {
        collection: slug,
        documentId: id,
        userId: userId === undefined || userId === null ? null : String(userId),
        tenant: cms.tenant,
        exp: Date.now() + ttlSeconds * 1000,
      },
      livePreview.secret,
    );

    return {
      status: 200,
      body: { token, url: previewUrl(ownUrl ?? livePreview.url, token), expiresIn: ttlSeconds },
    };
  });
}

export async function handleCollectionFind(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const query = parseListQuery(cms.spec, cms.config, slug, request.query);
    const result = await cms.collection(slug).find(query);
    return {
      status: 200,
      body: offsetPage(result.docs, {
        total: result.totalDocs,
        page: result.page,
        size: result.limit,
      }),
    };
  });
}

export async function handleCollectionFindOne(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const doc = await cms.collection(slug).findByID(id, parseReadOptions(request.query));
    if (!doc) {
      return {
        status: 404,
        body: { error: { code: 'CMS_NOT_FOUND', message: `"${slug}" ${id} not found` } },
      };
    }
    return { status: 200, body: doc };
  });
}

export async function handleCollectionCreate(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const draft = request.query.draft === 'true';
    const doc = await cms
      .collection(slug)
      .create((request.body ?? {}) as never, draft ? { draft: true } : undefined);
    return { status: 201, body: doc };
  });
}

export async function handleCollectionUpdate(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const autosave = request.query.autosave === 'true';
    const asDraft = request.query.draft === 'true';
    const doc = await cms
      .collection(slug)
      .update(
        id,
        (request.body ?? {}) as never,
        autosave || asDraft ? { autosave, asDraft } : undefined,
      );
    return { status: 200, body: doc };
  });
}

export async function handleCollectionDelete(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const force = request.query.force === 'true' || request.query.force === '1';
    await cms.collection(slug).delete(id, force ? { force: true } : undefined);
    return { status: NO_CONTENT, body: null };
  });
}

export async function handleCollectionRestore(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const doc = await cms.collection(slug).restore(id);
    return { status: 200, body: doc };
  });
}

export async function handleGlobalGet(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const doc = await cms.global(slug).get(parseReadOptions(request.query));
    if (!doc) {
      return {
        status: 404,
        body: { error: { code: 'CMS_NOT_FOUND', message: `global "${slug}" has no document yet` } },
      };
    }
    return { status: 200, body: doc };
  });
}

export async function handleGlobalUpdate(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const doc = await cms.global(slug).update((request.body ?? {}) as never);
    return { status: 200, body: doc };
  });
}

async function run(callback: () => Promise<RestResponse>): Promise<RestResponse> {
  try {
    return await callback();
  } catch (error) {
    return toRestError(error);
  }
}

function requireParam(value: string | undefined, name: string): string {
  if (!value) throw new CmsNotFoundError(`missing "${name}" parameter`);
  return value;
}

export async function handleCollectionPublish(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const doc = await cms.collection(slug).publish(id);
    return { status: 200, body: doc };
  });
}

export async function handleCollectionUnpublish(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const doc = await cms.collection(slug).unpublish(id);
    return { status: 200, body: doc };
  });
}

export async function handleCollectionVersions(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const options = parseVersionsQuery(request.query);
    const result = await cms.collection(slug).versions(id, options);
    return {
      status: 200,
      body: offsetPage(result.docs, {
        total: result.totalDocs,
        page: options.page,
        size: options.limit,
      }),
    };
  });
}

export async function handleCollectionVersion(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const version = Number(requireParam(request.params.version, 'version'));
    // `version()` checks the caller may read the document's history and trims the snapshot to
    // the fields their `access.read` rules show.
    const snapshot = request.query.snapshot === 'true';
    const record = Number.isInteger(version)
      ? await cms.collection(slug).version(id, version, { snapshot })
      : null;

    if (!record) {
      return {
        status: 404,
        body: { error: { code: 'CMS_NOT_FOUND', message: `version ${version} not found` } },
      };
    }

    return { status: 200, body: record };
  });
}

export async function handleCollectionRestoreVersion(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const version = Number(requireParam(request.params.version, 'version'));
    const doc = await cms.collection(slug).restoreVersion(id, version);
    return { status: 200, body: doc };
  });
}

export async function handleCollectionDiscardDraft(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    return { status: 200, body: await cms.collection(slug).discardDraft(id) };
  });
}

export async function handleCollectionSchedule(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const at = new Date(String(request.body?.at ?? ''));
    const action = request.body?.action === 'unpublish' ? 'unpublish' : 'publish';
    if (Number.isNaN(at.getTime())) {
      throw new CmsValidationError({ at: 'expected a date' });
    }
    return { status: 200, body: await cms.collection(slug).schedule(id, { at, action }) };
  });
}

export async function handleCollectionScheduled(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    return { status: 200, body: { schedule: await cms.collection(slug).scheduled(id) } };
  });
}

export async function handleCollectionUnschedule(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    await cms.collection(slug).unschedule(id);
    return { status: 204, body: undefined };
  });
}

export async function handleCollectionLock(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    const raw = request.body?.ttlSeconds;
    // Anything sent is checked (a positive number up to `versions.maxLockTtl`), never ignored.
    const ttl = raw === undefined || raw === null ? undefined : (raw as number);
    const lock = await cms.collection(slug).lock(id, ttl);
    return { status: 200, body: lock };
  });
}

export async function handleCollectionUnlock(
  cms: Cms<CmsConfig>,
  request: RestRequest,
): Promise<RestResponse> {
  return run(async () => {
    const slug = requireParam(request.params.slug, 'slug');
    const id = requireParam(request.params.id, 'id');
    await cms.collection(slug).unlock(id);
    return { status: NO_CONTENT, body: null };
  });
}
