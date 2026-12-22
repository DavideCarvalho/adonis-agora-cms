import { CmsConfigError } from '../errors.js';
import type {
  CmsConfig,
  CollectionConfig,
  FieldConfig,
  GlobalConfig,
  LocaleCode,
  SelectOption,
} from './types.js';
import { resolveDbConfig, resolveLocalization } from './types.js';

const SLUG_PATTERN = /^[a-z][a-z0-9_]*$/;
const FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

const TEXTUAL_TYPES = new Set([
  'text',
  'textarea',
  'email',
  'slug',
  'code',
  'richText',
  'markdown',
]);
const BUILTIN_TYPES = new Set([
  'text',
  'textarea',
  'email',
  'password',
  'number',
  'checkbox',
  'date',
  'select',
  'radio',
  'json',
  'code',
  'slug',
  'richText',
  'markdown',
  'relation',
  'upload',
  'array',
  'group',
  'blocks',
  'tabs',
  'row',
  'collapsible',
  'join',
]);
const NON_UNIQUEABLE = new Set(['array', 'blocks', 'group', 'json', 'richText', 'tabs', 'row']);
const STRUCTURAL = new Set(['group', 'array', 'row', 'collapsible']);
/** Every document already has these; a field with the same name would collide with them. */
const SYSTEM_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'created_at', 'updated_at']);

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next[j] = Math.min(
        (row[j] as number) + 1,
        (next[j - 1] as number) + 1,
        (row[j - 1] as number) + cost,
      );
    }
    row = next;
  }
  return row[b.length] as number;
}

/** ` Did you mean "title"?` for a likely typo, or nothing. */
function didYouMean(name: string, options: Iterable<string>): string {
  let best: string | undefined;
  let distance = Math.max(2, Math.floor(name.length / 3)) + 1;
  for (const option of options) {
    const away = editDistance(name.toLowerCase(), option.toLowerCase());
    if (away < distance) {
      distance = away;
      best = option;
    }
  }
  return best ? ` Did you mean "${best}"?` : '';
}

/** Every field name in a list, through layout fields, tabs, groups and blocks. */
function allFieldNames(fields: readonly FieldConfig[]): string[] {
  return fields.flatMap((field) => {
    const own = field.name ? [field.name] : [];
    if (field.type === 'tabs') {
      return [...own, ...field.tabs.flatMap((tab) => allFieldNames(tab.fields))];
    }
    if (field.type === 'blocks') {
      return [...own, ...field.blocks.flatMap((item) => allFieldNames(item.fields))];
    }
    if ('fields' in field && field.fields) return [...own, ...allFieldNames(field.fields)];
    return own;
  });
}

/**
 * Validates a config and returns **all** problems instead of throwing on the first one.
 * Boot and `cms:diff` both call this and surface the whole list, so a broken config is fixed
 * in one pass.
 */
export function validateConfig(config: CmsConfig): CmsConfigError[] {
  const errors: CmsConfigError[] = [];
  const collections = config.collections ?? [];
  const globals = config.globals ?? [];
  const db = resolveDbConfig(config);
  const localization = resolveLocalization(config);

  const collectionSlugs = new Set<string>();
  const allSlugs = new Set<string>();

  for (const item of [...collections, ...globals]) {
    if (!SLUG_PATTERN.test(item.slug)) {
      errors.push(
        new CmsConfigError(
          `collections.${item.slug}`,
          `invalid slug "${item.slug}": must match ${SLUG_PATTERN}`,
        ),
      );
    }
    if (allSlugs.has(item.slug)) {
      errors.push(
        new CmsConfigError(`collections.${item.slug}`, 'duplicate collection/global slug'),
      );
    }
    allSlugs.add(item.slug);
  }

  for (const item of collections) {
    collectionSlugs.add(item.slug);
  }

  for (const collection of collections) {
    errors.push(
      ...validateCollection(collection, {
        collectionSlugs,
        collections,
        previewConfigured: Boolean(
          config.admin?.livePreview?.url && config.admin.livePreview.secret,
        ),
        locales: localization.locales,
        customTypes: new Set(config.fieldTypes ?? []),
        mediaEnabled: Boolean(config.integrations?.media),
      }),
    );
  }

  for (const item of globals) {
    errors.push(...validateGlobal(item, config, localization.locales));
  }

  if (localization.locales.length > 0) {
    for (const locale of localization.locales) {
      if (!LOCALE_PATTERN.test(locale)) {
        errors.push(
          new CmsConfigError(
            'localization.locales',
            `invalid locale "${locale}": expected forms like "pt" or "pt-BR"`,
          ),
        );
      }
    }
    if (!localization.locales.includes(localization.defaultLocale)) {
      errors.push(
        new CmsConfigError(
          'localization.defaultLocale',
          `"${localization.defaultLocale}" is not one of the configured locales`,
        ),
      );
    }
  }

  if (config.cache) {
    if (
      config.cache.ttlMs !== undefined &&
      (!Number.isFinite(config.cache.ttlMs) || config.cache.ttlMs <= 0)
    ) {
      errors.push(new CmsConfigError('cache.ttlMs', 'expected a positive number of milliseconds'));
    }
    if (
      config.cache.maxEntries !== undefined &&
      (!Number.isInteger(config.cache.maxEntries) || config.cache.maxEntries < 1)
    ) {
      errors.push(new CmsConfigError('cache.maxEntries', 'expected a positive integer'));
    }
  }

  // Renames are validated regardless of the schema mode: they are a diff input.
  for (const [from, to] of Object.entries(db.renames)) {
    if (!from.includes('.') || !to) {
      errors.push(
        new CmsConfigError(
          'db.renames',
          `invalid rename entry "${from}": expected "collection.field" -> "newField"`,
        ),
      );
    }
  }

  errors.push(...validateTenancy(config, collectionSlugs, allSlugs));
  errors.push(...validateStorage(config, collections, globals));

  return errors;
}

/**
 * The `files` store keeps content in the repository, so a few things that are fine in a database
 * are not fine here: a password hash is a credential committed forever, and a tenant column has
 * no file equivalent. Both are refused at boot rather than discovered in production.
 */
function validateStorage(
  config: CmsConfig,
  collections: readonly CollectionConfig[],
  globals: readonly GlobalConfig[],
): CmsConfigError[] {
  const errors: CmsConfigError[] = [];
  const kind = config.storage ?? 'db';

  if (kind !== 'db' && kind !== 'files') {
    errors.push(
      new CmsConfigError('storage', `unknown storage "${String(kind)}": expected "db" or "files"`),
    );
    return errors;
  }

  const root = config.files?.root;
  if (root !== undefined) {
    if (root.trim() === '') {
      errors.push(new CmsConfigError('files.root', 'must be a non-empty directory path'));
    } else if (root.split(/[\\/]/).includes('..')) {
      errors.push(new CmsConfigError('files.root', 'must stay inside the app: no ".."'));
    }
    // An absolute path is allowed so a built app (`build/` is recreated on each deploy)
    // can keep its content in a persistent directory or mounted volume.
  }

  const extension = config.files?.extension;
  if (extension !== undefined && extension !== 'md' && extension !== 'mdx') {
    errors.push(new CmsConfigError('files.extension', 'must be "md" or "mdx"'));
  }

  if (kind !== 'files') return errors;

  if (config.tenancy) {
    errors.push(
      new CmsConfigError(
        'tenancy',
        'row and database tenancy need tables; the files store keeps one directory per collection',
      ),
    );
  }

  for (const item of [...collections, ...globals]) {
    const label = collections.includes(item as CollectionConfig)
      ? `collections.${item.slug}`
      : `globals.${item.slug}`;
    const flat = flattenForStorage(item.fields);

    for (const field of flat) {
      if (field.type === 'password') {
        errors.push(
          new CmsConfigError(
            `${label}.${field.name}`,
            "a password field stores a hash, and in the files store that hash is committed to git: use `storage: 'db'` for credentials",
          ),
        );
      }
    }

    const bodies = [
      config.files?.bodyField,
      (item as { storage?: { bodyField?: string } }).storage?.bodyField,
    ].filter((value): value is string => typeof value === 'string' && value !== '');

    for (const bodyField of bodies) {
      const field = flat.find((candidate) => candidate.name === bodyField);
      if (!field) {
        errors.push(
          new CmsConfigError(
            `${label}.storage.bodyField`,
            `"${bodyField}" is not a field of this collection`,
          ),
        );
        continue;
      }
      if (field.type !== 'markdown' && field.type !== 'textarea' && field.type !== 'code') {
        errors.push(
          new CmsConfigError(
            `${label}.storage.bodyField`,
            `"${bodyField}" is a ${field.type} field; the Markdown body needs a markdown, textarea or code field`,
          ),
        );
      }
    }
  }

  return errors;
}

/** Every field, with `tabs`/`row`/`collapsible` expanded, so a password is found wherever it is. */
function flattenForStorage(fields: readonly FieldConfig[]): FieldConfig[] {
  const output: FieldConfig[] = [];
  for (const field of fields) {
    if (field.type === 'tabs') {
      for (const tab of field.tabs) output.push(...flattenForStorage(tab.fields));
      continue;
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      output.push(...flattenForStorage(field.fields));
      continue;
    }
    output.push(field);
  }
  return output;
}

function validateTenancy(
  config: CmsConfig,
  collectionSlugs: ReadonlySet<string>,
  allSlugs: ReadonlySet<string>,
): CmsConfigError[] {
  const errors: CmsConfigError[] = [];
  const tenancy = config.tenancy;
  if (!tenancy) return errors;

  if (tenancy.strategy === 'database') {
    if (!tenancy.connection) {
      errors.push(
        new CmsConfigError(
          'tenancy.connection',
          'database strategy requires a connection resolver',
        ),
      );
    }
    return errors;
  }

  if (tenancy.strategy !== 'row') {
    errors.push(
      new CmsConfigError(
        'tenancy.strategy',
        `invalid strategy "${String(tenancy.strategy)}": expected "row" or "database"`,
      ),
    );
    return errors;
  }

  for (const [tenant, override] of Object.entries(tenancy.overrides ?? {})) {
    for (const slug of override.collections?.only ?? []) {
      if (!collectionSlugs.has(slug)) {
        errors.push(
          new CmsConfigError(
            `tenancy.overrides.${tenant}.collections.only`,
            `"${slug}" is not a declared collection`,
          ),
        );
      }
    }
    for (const slug of override.globals?.only ?? []) {
      if (!allSlugs.has(slug)) {
        errors.push(
          new CmsConfigError(
            `tenancy.overrides.${tenant}.globals.only`,
            `"${slug}" is not a declared global`,
          ),
        );
      }
    }
  }

  return errors;
}

type CollectionContext = {
  collectionSlugs: Set<string>;
  collections: readonly CollectionConfig[];
  /** Field names of the collection or global being validated. */
  ownNames?: readonly string[];
  /** Inside an array, group or block: a password cannot live there. */
  nested?: boolean;
  previewConfigured: boolean;
  locales: readonly LocaleCode[];
  customTypes: Set<string>;
  mediaEnabled: boolean;
};

function validateCollection(
  collection: CollectionConfig,
  ctx: CollectionContext,
): CmsConfigError[] {
  const errors: CmsConfigError[] = [];
  const path = `collections.${collection.slug}`;

  if (collection.fields.length === 0) {
    errors.push(new CmsConfigError(`${path}.fields`, 'a collection needs at least one field'));
  }

  const ownNames = allFieldNames(collection.fields);
  errors.push(...validateFields(collection.fields, `${path}.fields`, { ...ctx, ownNames }));

  if (
    collection.admin?.visualEditor &&
    !collection.fields.some((field) => field.type === 'blocks')
  ) {
    errors.push(
      new CmsConfigError(`${path}.admin.visualEditor`, 'the visual editor needs a `blocks` field'),
    );
  }
  if ((collection.admin?.visualEditor || collection.admin?.livePreview) && !ctx.previewConfigured) {
    errors.push(
      new CmsConfigError(
        `${path}.admin`,
        'the preview needs `admin.livePreview` with a `url` and a `secret` at the top of the config',
      ),
    );
  }

  if (collection.admin?.useAsTitle) {
    const titleField = findField(collection.fields, collection.admin.useAsTitle);
    if (!titleField) {
      errors.push(
        new CmsConfigError(
          `${path}.admin.useAsTitle`,
          `"${collection.admin.useAsTitle}" is not a field of this collection.${didYouMean(collection.admin.useAsTitle, ownNames)}`,
        ),
      );
    } else if (!TEXTUAL_TYPES.has(titleField.type) || titleField.type === 'richText') {
      errors.push(
        new CmsConfigError(
          `${path}.admin.useAsTitle`,
          `"${collection.admin.useAsTitle}" must be a textual field`,
        ),
      );
    }
  }

  for (const column of collection.admin?.defaultColumns ?? []) {
    const normalized = column.split('.').at(-1) ?? column;
    if (!findField(collection.fields, normalized)) {
      errors.push(
        new CmsConfigError(
          `${path}.admin.defaultColumns`,
          `"${column}" is not a field of this collection.${didYouMean(column, ownNames)}`,
        ),
      );
    }
  }

  return errors;
}

function validateGlobal(
  item: GlobalConfig,
  config: CmsConfig,
  locales: readonly LocaleCode[],
): CmsConfigError[] {
  const errors: CmsConfigError[] = [];
  const path = `globals.${item.slug}`;
  const ctx: CollectionContext = {
    collectionSlugs: new Set((config.collections ?? []).map((c) => c.slug)),
    collections: config.collections ?? [],
    ownNames: allFieldNames(item.fields),
    previewConfigured: false,
    locales,
    customTypes: new Set(config.fieldTypes ?? []),
    mediaEnabled: Boolean(config.integrations?.media),
  };

  if (item.fields.length === 0) {
    errors.push(new CmsConfigError(`${path}.fields`, 'a global needs at least one field'));
  }

  if (item.versions?.drafts) {
    errors.push(new CmsConfigError(`${path}.versions.drafts`, 'globals do not support drafts'));
  }

  errors.push(...validateFields(item.fields, `${path}.fields`, ctx));
  return errors;
}

/** Options that were accepted and did nothing. Saying so beats a setting that silently has no effect. */
function unsupportedOptions(field: FieldConfig): [string, string][] {
  const raw = field as unknown as Record<string, unknown>;
  const admin = (field.admin ?? {}) as Record<string, unknown>;
  const found: [string, string][] = [];
  if (raw.hooks) found.push(['hooks', 'use the hooks of the collection']);
  if (raw.withTime !== undefined) found.push(['withTime', 'a date field always stores the time']);
  if (raw.language !== undefined) found.push(['language', 'the code editor has no highlighting']);
  if (raw.hashWith !== undefined)
    found.push(['hashWith', 'passwords are always hashed with scrypt']);
  if (admin.position !== undefined) found.push(['admin.position', 'the form has a single column']);
  return found;
}

function validateFields(
  fields: readonly FieldConfig[],
  path: string,
  ctx: CollectionContext,
): CmsConfigError[] {
  const errors: CmsConfigError[] = [];
  const seen = new Set<string>();

  fields.forEach((field, index) => {
    const fieldPath = `${path}[${index}]`;
    const label = field.name || `<unnamed:${index}>`;

    if (!field.name) {
      errors.push(new CmsConfigError(fieldPath, 'field is missing a name'));
    } else if (field.name.startsWith('_')) {
      errors.push(
        new CmsConfigError(`${fieldPath}.name`, `"${field.name}" is reserved (leading underscore)`),
      );
    } else if (!FIELD_NAME_PATTERN.test(field.name)) {
      errors.push(
        new CmsConfigError(
          `${fieldPath}.name`,
          `invalid field name "${field.name}": must match ${FIELD_NAME_PATTERN}`,
        ),
      );
    }

    if (field.name && SYSTEM_FIELDS.has(field.name)) {
      errors.push(
        new CmsConfigError(
          `${fieldPath}.name`,
          `"${field.name}" is reserved: every document already has id, createdAt and updatedAt`,
        ),
      );
    }

    for (const [option, hint] of unsupportedOptions(field)) {
      errors.push(
        new CmsConfigError(`${fieldPath}.${option}`, `"${option}" is not supported: ${hint}`),
      );
    }

    if (field.type === 'password' && ctx.nested) {
      errors.push(
        new CmsConfigError(
          fieldPath,
          'a password field has to be at the top level of the document',
        ),
      );
    }
    if (field.type === 'password' && field.localized) {
      errors.push(new CmsConfigError(`${fieldPath}.localized`, 'a password cannot be localized'));
    }

    if (field.type === 'slug' && field.from && !ctx.ownNames?.includes(field.from)) {
      errors.push(
        new CmsConfigError(
          `${fieldPath}.from`,
          `"${field.from}" is not a field of this collection.${didYouMean(field.from, ctx.ownNames ?? [])}`,
        ),
      );
    }

    const visibleWhen = field.admin?.visibleWhen?.field;
    if (visibleWhen && !ctx.ownNames?.includes(visibleWhen)) {
      errors.push(
        new CmsConfigError(
          `${fieldPath}.admin.visibleWhen.field`,
          `"${visibleWhen}" is not a field of this collection.${didYouMean(visibleWhen, ctx.ownNames ?? [])}`,
        ),
      );
    }

    if (field.type === 'join') {
      const target = ctx.collections.find((item) => item.slug === field.collection);
      if (!target) {
        errors.push(
          new CmsConfigError(
            `${fieldPath}.collection`,
            `join target "${field.collection}" is not a declared collection.${didYouMean(field.collection, ctx.collectionSlugs)}`,
          ),
        );
      } else {
        const names = allFieldNames(target.fields);
        if (!names.includes(field.on)) {
          errors.push(
            new CmsConfigError(
              `${fieldPath}.on`,
              `"${field.on}" is not a field of "${field.collection}".${didYouMean(field.on, names)}`,
            ),
          );
        }
      }
    }

    if (seen.has(label)) {
      errors.push(new CmsConfigError(`${fieldPath}.name`, `duplicate field name "${label}"`));
    }
    seen.add(label);

    const customColumn = (field as { __column?: unknown }).__column;
    if (!BUILTIN_TYPES.has(field.type) && !customColumn) {
      errors.push(
        new CmsConfigError(
          `${fieldPath}.type`,
          `unknown field type "${field.type}" (use defineField or register it via config.fieldTypes)`,
        ),
      );
    }

    if (field.localized && ctx.locales.length === 0) {
      errors.push(
        new CmsConfigError(
          `${fieldPath}.localized`,
          'field is localized but no locales are configured',
        ),
      );
    }

    if (field.unique && NON_UNIQUEABLE.has(field.type)) {
      errors.push(
        new CmsConfigError(`${fieldPath}.unique`, `"${field.type}" fields cannot be unique`),
      );
    }

    if (field.type === 'select' || field.type === 'radio') {
      errors.push(...validateOptions(field.options, `${fieldPath}.options`));
    }

    if (field.type === 'relation') {
      const targets = typeof field.relationTo === 'string' ? [field.relationTo] : field.relationTo;
      if (targets.length === 0) {
        errors.push(new CmsConfigError(`${fieldPath}.relationTo`, 'relationTo cannot be empty'));
      }
      for (const target of targets) {
        if (!ctx.collectionSlugs.has(target)) {
          errors.push(
            new CmsConfigError(
              `${fieldPath}.relationTo`,
              `relation target "${target}" is not a declared collection.${didYouMean(target, ctx.collectionSlugs)}`,
            ),
          );
        }
      }
    }

    if (field.type === 'upload' && !ctx.collectionSlugs.has(field.relationTo)) {
      // Uploads live in the media library, outside the CMS collections. The integration flag is
      // what makes that explicit.
      if (!ctx.mediaEnabled) {
        errors.push(
          new CmsConfigError(
            `${fieldPath}.relationTo`,
            `upload target "${field.relationTo}" is not a collection.${didYouMean(field.relationTo, ctx.collectionSlugs)} Or install @adonis-agora/media and set integrations.media: true`,
          ),
        );
      }
    }

    errors.push(...validateNested(field, fieldPath, ctx));
  });

  return errors;
}

function validateNested(
  field: FieldConfig,
  fieldPath: string,
  ctx: CollectionContext,
): CmsConfigError[] {
  if (STRUCTURAL.has(field.type) && 'fields' in field) {
    const errors: CmsConfigError[] = [];
    if (field.fields.length === 0) {
      errors.push(
        new CmsConfigError(`${fieldPath}.fields`, `"${field.type}" needs at least one field`),
      );
    }
    const nested = ctx.nested || (field.type !== 'row' && field.type !== 'collapsible');
    errors.push(...validateFields(field.fields, `${fieldPath}.fields`, { ...ctx, nested }));
    return errors;
  }

  if (field.type === 'blocks') {
    const errors: CmsConfigError[] = [];
    const seen = new Set<string>();

    if (field.blocks.length === 0) {
      errors.push(new CmsConfigError(`${fieldPath}.blocks`, 'blocks needs at least one block'));
    }

    field.blocks.forEach((blockDefinition, index) => {
      const blockPath = `${fieldPath}.blocks[${index}]`;
      if (!SLUG_PATTERN.test(blockDefinition.slug)) {
        errors.push(
          new CmsConfigError(`${blockPath}.slug`, `invalid block slug "${blockDefinition.slug}"`),
        );
      }
      if (seen.has(blockDefinition.slug)) {
        errors.push(
          new CmsConfigError(`${blockPath}.slug`, `duplicate block slug "${blockDefinition.slug}"`),
        );
      }
      seen.add(blockDefinition.slug);
      errors.push(
        ...validateFields(blockDefinition.fields, `${blockPath}.fields`, { ...ctx, nested: true }),
      );
    });

    return errors;
  }

  if (field.type === 'tabs') {
    const errors: CmsConfigError[] = [];
    if (field.tabs.length === 0) {
      errors.push(new CmsConfigError(`${fieldPath}.tabs`, 'tabs needs at least one tab'));
    }
    field.tabs.forEach((tab, index) => {
      errors.push(...validateFields(tab.fields, `${fieldPath}.tabs[${index}].fields`, ctx));
    });
    return errors;
  }

  return [];
}

function validateOptions(options: readonly SelectOption[], path: string): CmsConfigError[] {
  const errors: CmsConfigError[] = [];
  if (!options || options.length === 0) {
    errors.push(new CmsConfigError(path, 'at least one option is required'));
    return errors;
  }
  const values = new Set<string>();
  options.forEach((option, index) => {
    if (!option.value) {
      errors.push(new CmsConfigError(`${path}[${index}].value`, 'option value cannot be empty'));
    }
    if (values.has(option.value)) {
      errors.push(
        new CmsConfigError(`${path}[${index}].value`, `duplicate option value "${option.value}"`),
      );
    }
    values.add(option.value);
  });
  return errors;
}

/** Throws when the config is invalid. Used at boot and by every command. */
export function assertValidConfig(config: CmsConfig): void {
  const errors = validateConfig(config);
  if (errors.length === 0) return;

  const error = new CmsConfigError(
    'config',
    `invalid CMS configuration:\n${errors.map((e) => `  - ${e.message}`).join('\n')}`,
  );
  error.context.errors = errors.map((e) => e.message);
  throw error;
}

function findField(fields: readonly FieldConfig[], name: string): FieldConfig | undefined {
  for (const field of fields) {
    if (field.name === name) return field;
    if ('fields' in field && Array.isArray(field.fields)) {
      const nested = findField(field.fields, name);
      if (nested) return nested;
    }
    if (field.type === 'blocks') {
      for (const blockDefinition of field.blocks) {
        const nested = findField(blockDefinition.fields, name);
        if (nested) return nested;
      }
    }
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        const nested = findField(tab.fields, name);
        if (nested) return nested;
      }
    }
  }
  return undefined;
}
