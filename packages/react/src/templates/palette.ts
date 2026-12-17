import type { AdminDocument, AdminField } from '../types.js';

/**
 * The palette is the list of blocks you can add. A block whose only field is a
 * relation points at another document — a saved component, for instance — so it
 * becomes one entry per document, already pointing at it. Adding "Cartão de
 * destaque" then inserts the block with the reference filled in, instead of making
 * the editor pick it from inside the row.
 */

export type PaletteBlock = {
  slug: string;
  labels?: unknown;
  fields: readonly AdminField[];
};

export type PaletteEntry = {
  /** Stable key: the block slug, plus the document when it is a reference block. */
  key: string;
  /** Block type written into the document. */
  slug: string;
  label: string;
  /** Values baked into the new row (a reference block arrives pointing at a document). */
  block?: Record<string, unknown>;
};

/** `{ field, collection }` when the block is nothing but a pointer at a document. */
export function referenceTarget(
  definition: PaletteBlock,
): { field: string; collection: string } | null {
  if (definition.fields.length !== 1) return null;

  const [campo] = definition.fields;
  if (campo?.type !== 'relation' || campo.hasMany) return null;

  const alvo = Array.isArray(campo.relationTo) ? campo.relationTo[0] : campo.relationTo;
  return alvo ? { field: campo.name, collection: alvo } : null;
}

/** The related document's `useAsTitle`, then the usual title-ish fields, then the id. */
export function documentLabel(doc: AdminDocument, titleField?: string): string {
  const configured = titleField ? doc[titleField] : undefined;
  const candidate =
    configured ??
    doc.title ??
    doc.rotulo ??
    doc.titulo ??
    doc.name ??
    doc.nome ??
    doc.label ??
    doc.slug;

  return typeof candidate === 'string' && candidate.length > 0 ? candidate : String(doc.id);
}

/**
 * `documents(index)` returns the documents of a reference block's collection, or
 * `null` while they are loading — a loading block gets no entry at all, so the
 * palette never shows a name that is about to be replaced.
 */
export function paletteEntries(
  definitions: readonly PaletteBlock[],
  documents: (index: number) => readonly AdminDocument[] | null,
  titleField: (collection: string) => string | undefined,
  labelOf: (definition: PaletteBlock) => string,
): PaletteEntry[] {
  const entries: PaletteEntry[] = [];

  definitions.forEach((definition, index) => {
    const target = referenceTarget(definition);
    if (!target) {
      entries.push({ key: definition.slug, slug: definition.slug, label: labelOf(definition) });
      return;
    }

    const docs = documents(index);
    if (!docs) return;

    // Nothing saved yet: keep the block itself, so the picker inside the row is reachable.
    if (docs.length === 0) {
      entries.push({ key: definition.slug, slug: definition.slug, label: labelOf(definition) });
      return;
    }

    const title = titleField(target.collection);
    for (const doc of docs) {
      entries.push({
        key: `${definition.slug}:${String(doc.id)}`,
        slug: definition.slug,
        label: documentLabel(doc, title),
        block: { [target.field]: doc.id },
      });
    }
  });

  return entries;
}
