import type { ConsoleAuthorize } from '../console/authorize.js';
import type { SignOutOption, ViewerHook } from '../console/shell.js';
import type { CmsAuthAdapter } from '../integrations/authkit.js';
import type { CmsAdapter } from '../integrations/container.js';
import type { CmsEvent } from '../integrations/durable.js';
import type { MediaAdapter } from '../integrations/media.js';
import type { CmsObserver } from '../integrations/telescope.js';
import type { CmsJobs, WebhookConfig } from '../integrations/webhooks.js';
/**
 * Configuration types.
 *
 * These describe the *shape* a user writes in `config/cms.ts`. Everything here is plain data:
 * no classes, no getters, no functions that need `this`. That is what makes the config
 * serializable to the admin panel and hashable for drift detection.
 */

export type LocaleCode = string;

export type FieldType =
  | 'text'
  | 'textarea'
  | 'email'
  | 'password'
  | 'number'
  | 'checkbox'
  | 'date'
  | 'select'
  | 'radio'
  | 'json'
  | 'code'
  | 'slug'
  | 'richText'
  | 'relation'
  | 'upload'
  | 'array'
  | 'group'
  | 'blocks'
  | 'tabs'
  | 'row'
  | 'collapsible'
  | 'join';

export type Labels = {
  singular: string;
  plural: string;
};

export type FieldAdmin = {
  description?: string;
  /** Component id registered in the admin `FieldRegistry`. */
  component?: string;
  placeholder?: string;
  /**
   * Data, so it reaches the panel (a function cannot cross the wire): the field shows only while the sibling `field` equals `equals` (or one of them, for an array).
   */
  visibleWhen?: { field: string; equals: unknown };
  /** Hide from the list view. */
  hiddenInList?: boolean;
  /**
   * Array and blocks rows are reorderable by drag in the admin. Set `false` to pin the order
   * (Payload exposes the same switch under `admin.isSortable`).
   */
  isSortable?: boolean;
};

export type FieldAccess = {
  read?: AccessFn;
  update?: AccessFn;
};

export type FieldValidator = (args: {
  value: unknown;
  data: Record<string, unknown>;
  locale?: LocaleCode;
}) => string | undefined | Promise<string | undefined>;

/** Plain-data column metadata for a custom field type (serializable on purpose). */
export type CustomColumn = {
  type:
    | 'string'
    | 'text'
    | 'integer'
    | 'bigint'
    | 'decimal'
    | 'float'
    | 'boolean'
    | 'timestamp'
    | 'json'
    | 'binary';
  length?: number;
  precision?: number;
  scale?: number;
};

export type CustomFieldConfig = FieldCommon & {
  type: string;
  /** Emitted by `defineField`; tells the compiler which column to create. */
  __column: CustomColumn;
};

export type FieldCommon = {
  name: string;
  label?: string | Record<LocaleCode, string>;
  required?: boolean;
  unique?: boolean;
  index?: boolean;
  localized?: boolean;
  defaultValue?: unknown;
  hidden?: boolean;
  admin?: FieldAdmin;
  access?: FieldAccess;
  validate?: FieldValidator;
  /** Set by `defineField` on custom types; the compiler reads it to emit the column. */
  __column?: CustomColumn;
};

export type SelectOption<Value extends string = string> = {
  label: string;
  value: Value;
};

export type TextField = FieldCommon & {
  type: 'text';
  maxLength?: number;
  minLength?: number;
  pattern?: string;
};

export type TextareaField = FieldCommon & {
  type: 'textarea';
  maxLength?: number;
};

export type EmailField = FieldCommon & {
  type: 'email';
};

export type PasswordField = FieldCommon & {
  type: 'password';
};

export type NumberFormat = 'int' | 'float' | 'decimal';

export type NumberField = FieldCommon & {
  type: 'number';
  format?: NumberFormat;
  min?: number;
  max?: number;
  precision?: number;
  scale?: number;
};

export type CheckboxField = FieldCommon & {
  type: 'checkbox';
};

export type DateField = FieldCommon & {
  type: 'date';
};

export type SelectField<Options extends readonly SelectOption[] = readonly SelectOption[]> =
  FieldCommon & {
    type: 'select';
    hasMany?: boolean;
    options: Options;
  };

export type RadioField<Options extends readonly SelectOption[] = readonly SelectOption[]> =
  FieldCommon & {
    type: 'radio';
    options: Options;
  };

export type JsonField = FieldCommon & {
  type: 'json';
};

export type CodeField = FieldCommon & {
  type: 'code';
};

export type SlugField = FieldCommon & {
  type: 'slug';
  /** Field used to derive the slug when the value is empty. */
  from?: string;
};

export type RichTextField = FieldCommon & {
  type: 'richText';
  /** Editor id; defaults to the configured `RichTextEditor`. */
  editor?: string;
  /** Blocks an editor can place inside the text. Stored in the rich text value itself. */
  blocks?: readonly BlockDefinition[];
};

/**
 * Markdown source, held as a string.
 *
 * Unlike `richText`, which stores an editor document as JSON, the value *is* the Markdown. That is
 * what lets the `files` storage put it in the file body instead of the frontmatter, and it is why
 * the SQL column is `text`: the same field type reads and writes the same in both storages.
 */
export type MarkdownField = FieldCommon & {
  type: 'markdown';
  /** Editor id; defaults to the bundled Markdown editor. */
  editor?: string;
};

export type RelationField = FieldCommon & {
  type: 'relation';
  relationTo: string | readonly string[];
  hasMany?: boolean;
};

/** The other side of a relation. No column: it is read from the collection that points here. */
export type JoinField = FieldCommon & {
  type: 'join';
  collection: string;
  /** The relation field on `collection` that points at this document. */
  on: string;
  /** Default 10. */
  limit?: number;
};

export type UploadField = FieldCommon & {
  type: 'upload';
  relationTo: string;
  /** Restrict accepted MIME types, e.g. `['image/*']`. */
  mimeTypes?: readonly string[];
};

export type ArrayField = FieldCommon & {
  type: 'array';
  fields: readonly FieldConfig[];
  minRows?: number;
  maxRows?: number;
};

export type GroupField = FieldCommon & {
  type: 'group';
  fields: readonly FieldConfig[];
};

export type BlockDefinition = {
  slug: string;
  labels?: Labels;
  fields: readonly FieldConfig[];
  admin?: {
    icon?: string;
    description?: string;
  };
};

export type BlocksField = FieldCommon & {
  type: 'blocks';
  blocks: readonly BlockDefinition[];
  minRows?: number;
  maxRows?: number;
};

/** Structural fields: they only reorganize the admin form, never the database. */
export type TabsField = FieldCommon & {
  type: 'tabs';
  tabs: readonly {
    label: string;
    fields: readonly FieldConfig[];
  }[];
};

export type RowField = FieldCommon & {
  type: 'row';
  fields: readonly FieldConfig[];
};

export type CollapsibleField = FieldCommon & {
  type: 'collapsible';
  fields: readonly FieldConfig[];
};

export type FieldConfig =
  | TextField
  | TextareaField
  | EmailField
  | PasswordField
  | NumberField
  | CheckboxField
  | DateField
  | SelectField
  | RadioField
  | JsonField
  | CodeField
  | SlugField
  | RichTextField
  | MarkdownField
  | RelationField
  | UploadField
  | ArrayField
  | GroupField
  | BlocksField
  | TabsField
  | RowField
  | CollapsibleField
  | JoinField;

export type WhereConstraint =
  | { and: readonly WhereConstraint[] }
  | { or: readonly WhereConstraint[] }
  | { field: string; operator: string; value: unknown };

export type AccessArgs = {
  req: unknown;
  user: unknown;
  id?: string;
  data?: Record<string, unknown>;
  /**
   * The stored document for `read`/`update`/`delete` by id, so access can be decided per document
   * (`doc.visibility === 'private'`), the way Payload's access functions receive `doc`.
   */
  doc?: Record<string, unknown>;
  locale?: LocaleCode;
};

export type AccessFn = (
  args: AccessArgs,
) => boolean | WhereConstraint | Promise<boolean | WhereConstraint>;

export type CollectionAccess = {
  read?: AccessFn;
  create?: AccessFn;
  update?: AccessFn;
  delete?: AccessFn;
};

export type ChangeHookArgs = {
  data: Record<string, unknown>;
  previousData?: Record<string, unknown>;
  operation: 'create' | 'update';
  req: unknown;
  user: unknown;
  locale?: LocaleCode;
};

export type ReadHookArgs = {
  doc: Record<string, unknown>;
  req: unknown;
  user: unknown;
  locale?: LocaleCode;
  depth: number;
};

export type DeleteHookArgs = {
  id: string;
  doc: Record<string, unknown>;
  req: unknown;
  user: unknown;
};

export type CollectionHooks = {
  beforeValidate?: readonly ((args: ChangeHookArgs) => unknown)[];
  beforeChange?: readonly ((args: ChangeHookArgs) => unknown)[];
  afterChange?: readonly ((args: ChangeHookArgs & { doc: Record<string, unknown> }) => unknown)[];
  beforeRead?: readonly ((args: ReadHookArgs) => unknown)[];
  afterRead?: readonly ((args: ReadHookArgs) => unknown)[];
  beforeDelete?: readonly ((args: DeleteHookArgs) => unknown)[];
  afterDelete?: readonly ((args: DeleteHookArgs) => unknown)[];
};

export type VersionsConfig = {
  drafts?: boolean;
  autosave?: false | { interval: number };
  /** `null` keeps full history. A number prunes per document, always keeping the last publish. */
  retention?: number | null;
  /** Advisory document lock TTL in seconds (app-level only). */
  lockTtl?: number;
  /**
   * The longest lock a caller may ask for, in seconds (app-level only). Default 3600. A longer
   * `ttlSeconds` is refused, so nobody can hold a document for days.
   */
  maxLockTtl?: number;
};

export type CollectionAdmin = {
  /**
   * Open documents of this collection in the visual editor (page canvas + palette + inspector)
   * instead of the form. Needs a blocks field and a live preview URL.
   */
  visualEditor?: boolean;
  useAsTitle?: string;
  defaultColumns?: readonly string[];
  group?: string;
  description?: string;
  icon?: string;
  /**
   * Shows the preview on this collection's documents; `visualEditor` implies it. A `url` replaces
   * `admin.livePreview.url`, whose secret still signs the token.
   */
  livePreview?: boolean | { url?: string };
};

/**
 * Per-collection options for `storage: 'files'`. The `db` store ignores them.
 */
export type CollectionStorageConfig = {
  /**
   * Field whose value is written to the file body instead of the frontmatter. Defaults to the
   * collection's first `markdown` field.
   */
  bodyField?: string;
};

export type CollectionConfigInput = {
  fields: readonly FieldConfig[];
  /** Deletes become `_deleted_at` timestamps instead of removing the row. */
  softDelete?: boolean;
  labels?: Labels;
  admin?: CollectionAdmin;
  access?: CollectionAccess;
  hooks?: CollectionHooks;
  versions?: VersionsConfig;
  timestamps?: boolean;
  /** Where the entry's Markdown body comes from. `files` storage only. */
  storage?: CollectionStorageConfig;
};

export type CollectionConfig = CollectionConfigInput & {
  slug: string;
};

export type GlobalConfigInput = {
  fields: readonly FieldConfig[];
  labels?: Labels;
  admin?: CollectionAdmin;
  access?: Omit<CollectionAccess, 'create' | 'delete'>;
  hooks?: CollectionHooks;
  versions?: VersionsConfig;
};

export type GlobalConfig = GlobalConfigInput & {
  slug: string;
};

export type SchemaMode = 'managed' | 'migrations' | 'manual';

export type DbConfig = {
  schema?: SchemaMode;
  tablePrefix?: string;
  id?: 'uuid' | 'increment';
  /** Allow dropping CMS tables/columns that are no longer in the config. */
  prune?: boolean;
  /** Explicit renames, keyed by `collection.field` or `collection.array.field`. */
  renames?: Record<string, string>;
};

export type AdminConfig = {
  path?: string;
  auth?: 'cms' | 'authkit' | 'custom';
  title?: string;
  /**
   * ES modules the panel imports at boot, each exporting `default (api) => void`. They receive
   * `registerField`, `registerView`, `registerWidget` and `React`. Yours to trust: they run in the
   * editor's session.
   */
  extensions?: readonly string[];
  /**
   * White label: a valid CSS color that replaces the console accent (orange by default), and an
   * image that replaces the CMS mark in the sidebar.
   */
  theme?: { accent?: string; logoUrl?: string };
  /**
   * Who the sidebar footer shows as signed in. Default: the principal the REST API sees (the auth
   * adapter's user or `ctx.auth.user`), labelled by `fullName` / `name` / `email`. A throw or an
   * empty answer shows no user row.
   */
  viewer?: ViewerHook;
  /**
   * How the sidebar footer signs out: a POST action path, `{ action }`, `{ href }`, or `false` for
   * none. Default: the CMS's own logout with `auth.builtin`, else the sign-out an account console
   * (authkit) announces on the `agora.consoles` registry. Same-origin paths only.
   */
  signOut?: SignOutOption;
  /**
   * Who may open the panel — the same `authorize` contract as every Agora console: an inline
   * function, an authorizer class (built through the container), or a lazy import. It gates the
   * panel page itself and the console endpoints, and answers `true` / `{ allowed: false, reason }`
   * (`401` unauthenticated, `403` forbidden) / `{ redirectTo }` (a page navigation is redirected;
   * an API call gets a `401` carrying the target). `@adonis-agora/authkit-client`'s
   * `authkitDashboardAuthorize`, `@adonis-agora/authz`'s `authorizeByRoles` and
   * `authorizeByToken` fit here as-is; a throw is a `403`.
   *
   * Omitted: the historical default — open in development/test with an anonymous principal, and
   * in production only a signed-in principal that may read some collection or global. The
   * collections' `access` rules still govern what a signed-in principal may do once inside.
   */
  authorize?: ConsoleAuthorize;
  livePreview?: {
    /** Site URL the iframe loads, e.g. `/preview`. */
    url?: string;
    /** Shared secret used to sign short-lived preview tokens. */
    secret?: string;
    /** Token lifetime in seconds (default 300). */
    ttlSeconds?: number;
  };
};

export type LocalizationConfig = {
  locales: readonly LocaleCode[];
  defaultLocale: LocaleCode;
  fallback?: boolean;
  /** `default` = required only in the default locale; `all` = required everywhere. */
  localizedRequired?: 'default' | 'all';
};

/**
 * Pluggable: each port takes an Agora adapter, an official AdonisJS one, or your own object.
 * `media: true` only declares that uploads are not a collection here; pass an adapter to resolve them.
 */
export type IntegrationsConfig = {
  /** Who is asking. Default: `ctx.auth.user`. See `auth`. */
  auth?: CmsAuthAdapter | CmsAdapter<CmsAuthAdapter>;
  /** Background work. Default: in process. See `jobs`. */
  jobs?: CmsJobs | CmsAdapter<CmsJobs>;
  /** Resolves `upload` ids on read. See `media`. */
  media?: boolean | MediaAdapter | CmsAdapter<MediaAdapter>;
  /** Every write's timing. See `observers`. */
  observer?: CmsObserver | CmsAdapter<CmsObserver>;
};

/** Context handed to the tenant resolver. Never used inside the compiler (which stays pure). */
export type TenantContext = {
  hostname: string;
  path: string;
  request: unknown;
};

export type TenantId = string;

export type TenantOverride = {
  /** Per-tenant admin branding/navigation. Columns are never affected in `row` mode. */
  admin?: AdminConfig;
  collections?: {
    /** Slugs visible to this tenant. Default: all collections. */
    only?: readonly string[];
    labels?: Record<string, Labels>;
  };
  globals?: {
    only?: readonly string[];
  };
};

export type TenancyConfig = {
  /**
   * `row`: one schema, every table carries `_tenant_id` and queries are scoped automatically.
   * `database`: one connection per tenant, resolved at request time; configs may differ.
   */
  strategy?: 'row' | 'database';
  /** Resolves the tenant for an HTTP request. Default: leftmost subdomain of the host. */
  resolve?: (context: TenantContext) => TenantId | null | Promise<TenantId | null>;
  /** Row strategy: refuse documents without a tenant (default `true`). */
  required?: boolean;
  /** Row strategy: per-tenant admin/label overrides. Cannot add or remove columns. */
  overrides?: Record<TenantId, TenantOverride>;
  /** Database strategy: Lucid connection name for a tenant. */
  connection?: (tenantId: TenantId) => string;
};

export type ResolvedTenancy = {
  strategy: 'single' | 'row' | 'database';
  required: boolean;
  column: string | null;
  resolve: (context: TenantContext) => TenantId | null | Promise<TenantId | null>;
  overrides: Record<TenantId, TenantOverride>;
  connection: ((tenantId: TenantId) => string) | null;
};

export type RestConfig = {
  enabled?: boolean;
  /** Base path for the generated routes. Defaults to `/api/cms`. */
  prefix?: string;
  /**
   * In production, an anonymous write to a collection with no `access` rule is refused. Set this to
   * allow it anyway. Development and test always allow it, so a new app works before it has a login.
   */
  publicWrites?: boolean;
};

export type CmsWriteListener = (event: CmsEvent, cms: unknown) => unknown;

/**
 * Where a document lives.
 *
 * `db` is the default and needs Lucid: the schema compiles to tables, and content is rows.
 * `files` is the v0 CMS model — one Markdown file per entry, versioned by git, with no database
 * and no migrations. Everything above the store (access, hooks, validation, REST, the admin
 * panel) behaves identically, so a collection does not have to know which one it is on.
 */
export type StorageKind = 'db' | 'files';

export type FilesConfig = {
  /** Folder holding one directory per collection, relative to the app root. Default `content`. */
  root?: string;
  /** Extension of an entry file. Default `md`. */
  extension?: 'md' | 'mdx';
  /**
   * Field whose value is written to the file body instead of the frontmatter. Defaults to the
   * collection's first `markdown` field; set it to choose another one.
   */
  bodyField?: string;
  /** Read git history for `versions()`. Default `true`. */
  git?: boolean;
};

export type ResolvedStorage = {
  kind: StorageKind;
  /** As configured (or `content`). The provider resolves it against the app root. */
  root: string;
  extension: 'md' | 'mdx';
  bodyField: string | null;
  git: boolean;
};

export type CmsConfigInput = {
  collections?: readonly CollectionConfig[];
  rest?: RestConfig;
  globals?: readonly GlobalConfig[];
  /** Which store documents live in. Default `db`. */
  storage?: StorageKind;
  /** Options for `storage: 'files'`. */
  files?: FilesConfig;
  db?: DbConfig;
  admin?: AdminConfig;
  localization?: LocalizationConfig;
  versions?: VersionsConfig;
  /** Runs after every committed write, with the CMS. Plugins use it; a failure is only logged. */
  listeners?: readonly CmsWriteListener[];
  /** Called after every committed write. See `listenWebhooks`. */
  webhooks?: readonly WebhookConfig[];
  /**
   * How often the web process applies due scheduled changes, in ms. Off by default in 2.x; set a
   * number to poll from every web process, or run `CmsRunDueSchedules` with durable instead.
   */
  schedulerInterval?: number | false;
  /**
   * Short-lived per-connection read cache for `findByID`. On by default (5 s, 1000 documents);
   * `false` turns it off. Writes in the same process invalidate it; other processes may read a
   * cached document for up to `ttlMs`.
   */
  cache?: false | CacheConfig;
  integrations?: IntegrationsConfig;
  tenancy?: TenancyConfig;
  /** Custom field types, registered by `defineField`. */
  fieldTypes?: readonly string[];
  /**
   * File drops for `upload` fields. Without a handler the admin shows the dropzone disabled and
   * the field keeps working as a relation picker.
   */
  uploads?: UploadsConfig;
};

export type CacheConfig = {
  ttlMs?: number;
  maxEntries?: number;
};

export type ResolvedCache = {
  enabled: boolean;
  ttlMs: number;
  maxEntries: number;
};

export function resolveCache(config: CmsConfig): ResolvedCache {
  if (config.cache === false) return { enabled: false, ttlMs: 0, maxEntries: 0 };
  return {
    enabled: true,
    ttlMs: config.cache?.ttlMs ?? 5000,
    maxEntries: config.cache?.maxEntries ?? 1000,
  };
}

export type CmsConfig = CmsConfigInput;

/**
 * One dropped file, normalized by the CMS provider before it reaches the handler: the handler
 * never sees an Adonis `MultipartFile`, so it can live in plain config code or in a package.
 */
export type CmsUploadFile = {
  filename: string;
  mimeType: string;
  size: number;
  contents: Uint8Array;
};

export type CmsUploadHandler = (
  file: CmsUploadFile,
  context: { field: string; collection: string },
) => CmsUploadAsset | Promise<CmsUploadAsset>;

export type CmsUploadAsset = {
  id: string;
  filename?: string;
  url?: string;
  mime?: string;
  width?: number;
  height?: number;
};

export type UploadsConfig = {
  /** See `uploads`. */
  handler: CmsUploadHandler | CmsAdapter<CmsUploadHandler>;
  /** Max accepted size in bytes; the provider rejects larger files with 413. */
  maxSize?: number;
  /** Accepted MIME types, e.g. `['image/*']`. */
  mimeTypes?: readonly string[];
};

export type ResolvedDbConfig = {
  schema: SchemaMode;
  tablePrefix: string;
  id: 'uuid' | 'increment';
  prune: boolean;
  renames: Record<string, string>;
};

export type ResolvedVersions = {
  drafts: boolean;
  autosave: false | { interval: number };
  /** `null` keeps full history. */
  retention: number | null;
  lockTtl: number;
  /** Never below `lockTtl`, so the default lock always fits. */
  maxLockTtl: number;
};

export type ResolvedLocalization = {
  locales: readonly LocaleCode[];
  defaultLocale: LocaleCode;
  fallback: boolean;
  localizedRequired: 'default' | 'all';
};

/** Applies defaults without mutating the user config. */
export function resolveDbConfig(config: CmsConfig): ResolvedDbConfig {
  return {
    schema: config.db?.schema ?? 'managed',
    tablePrefix: config.db?.tablePrefix ?? 'cms_',
    id: config.db?.id ?? 'uuid',
    prune: config.db?.prune ?? false,
    renames: config.db?.renames ?? {},
  };
}

export function resolveStorage(config: CmsConfig): ResolvedStorage {
  return {
    kind: config.storage ?? 'db',
    root: config.files?.root ?? 'content',
    extension: config.files?.extension ?? 'md',
    bodyField: config.files?.bodyField ?? null,
    git: config.files?.git ?? true,
  };
}

export function resolveLocalization(config: CmsConfig): ResolvedLocalization {
  return {
    locales: config.localization?.locales ?? [],
    defaultLocale: config.localization?.defaultLocale ?? 'en',
    fallback: config.localization?.fallback ?? true,
    localizedRequired: config.localization?.localizedRequired ?? 'default',
  };
}

/** Collection-level `versions` wins over the app-level default. */
export function resolveVersions(
  config: CmsConfig,
  collectionVersions?: VersionsConfig,
): ResolvedVersions {
  const merged: VersionsConfig = { ...config.versions, ...collectionVersions };
  return {
    drafts: merged.drafts ?? false,
    autosave: merged.autosave ?? false,
    retention: merged.retention ?? null,
    lockTtl: config.versions?.lockTtl ?? 300,
    maxLockTtl: Math.max(config.versions?.maxLockTtl ?? 3600, config.versions?.lockTtl ?? 300),
  };
}

/** Convenience: versions config for a collection slug. */
export function versionsFor(config: CmsConfig, slug: string): ResolvedVersions {
  const collection = (config.collections ?? []).find((item) => item.slug === slug);
  return resolveVersions(config, collection?.versions);
}

/** Default resolver: `acme.example.com` → `acme`; `example.com` → `null`. */
export function hostnameTenant(context: TenantContext): TenantId | null {
  const host = context.hostname.split(':')[0] ?? '';
  const parts = host.split('.').filter(Boolean);
  if (parts.length < 3) return null;
  const candidate = parts[0] ?? '';
  if (candidate === 'www' || candidate === 'admin') return null;
  return candidate;
}

export function resolveTenancy(config: CmsConfig): ResolvedTenancy {
  const configured = config.tenancy;
  const strategy = configured?.strategy ?? 'single';

  if (strategy === 'single') {
    return {
      strategy: 'single',
      required: false,
      column: null,
      resolve: () => null,
      overrides: {},
      connection: null,
    };
  }

  if (strategy === 'row') {
    return {
      strategy: 'row',
      required: configured?.required ?? true,
      column: '_tenant_id',
      resolve: configured?.resolve ?? hostnameTenant,
      overrides: configured?.overrides ?? {},
      connection: null,
    };
  }

  return {
    strategy: 'database',
    required: false,
    column: null,
    resolve: configured?.resolve ?? hostnameTenant,
    overrides: configured?.overrides ?? {},
    connection: configured?.connection ?? null,
  };
}
