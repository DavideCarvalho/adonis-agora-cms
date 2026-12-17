/**
 * The on-disk entry format: YAML frontmatter and a Markdown body.
 *
 * ```md
 * ---
 * title: Hello, world
 * _status: published
 * date: '2026-01-15'
 * ---
 *
 * The first post.
 * ```
 *
 * The parser is deliberately forgiving in one direction only: a file without frontmatter is a
 * document with an empty frontmatter and a body, which is what a hand-written Markdown file looks
 * like. Anything a YAML parser rejects is an error the author can see, not silently dropped.
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { CmsValidationError } from '../../errors.js';

export type EntryFile = {
  data: Record<string, unknown>;
  body: string;
};

const DELIMITER = '---';

/** Splits a file into frontmatter data and body. */
export function splitFrontmatter(text: string, path = 'entry'): EntryFile {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = source.split('\n');

  if ((lines[0] ?? '').trim() !== DELIMITER) {
    return { data: {}, body: trimFinalNewline(source) };
  }

  const end = lines.findIndex((line, index) => index > 0 && line.trim() === DELIMITER);
  if (end === -1) {
    throw new CmsValidationError({
      __file__: `${path}: frontmatter opens with "${DELIMITER}" and never closes`,
    });
  }

  const yamlText = lines.slice(1, end).join('\n');
  const bodyLines = lines.slice(end + 1);
  // The blank line after the closing delimiter separates it from the body; it is not content.
  if ((bodyLines[0] ?? '').trim() === '') bodyLines.shift();

  let data: Record<string, unknown> = {};
  if (yamlText.trim() !== '') {
    let parsed: unknown;
    try {
      parsed = parseYaml(yamlText);
    } catch (error) {
      throw new CmsValidationError({
        __file__: `${path}: invalid frontmatter — ${(error as Error).message}`,
      });
    }

    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    } else if (parsed !== null) {
      throw new CmsValidationError({ __file__: `${path}: frontmatter must be a mapping` });
    }
  }

  return { data, body: trimFinalNewline(bodyLines.join('\n')) };
}

/** A file ends with a newline; the value it holds does not. */
function trimFinalNewline(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

/** Renders an entry back to a file. Keys keep the order they were written in. */
export function joinFrontmatter(entry: EntryFile): string {
  const data = pruneUndefined(entry.data) as Record<string, unknown>;
  const body = entry.body.replace(/\s+$/, '');

  if (Object.keys(data).length === 0) {
    return body === '' ? '' : `${body}\n`;
  }

  // `lineWidth: 0` stops the dumper from wrapping long strings, which would rewrite prose on
  // every save and make the diff unreadable.
  const yaml = stringifyYaml(data, { lineWidth: 0 });
  // `---` alone on its line, so a value can start with a dash without ambiguous parsing.
  const separator = yaml.startsWith(DELIMITER) ? '\n' : '';
  return `${DELIMITER}\n${separator}${yaml}${DELIMITER}\n\n${body}${body === '' ? '' : '\n'}`;
}

/** Drops `undefined` so YAML never writes a `null` where a field was simply not set. */
function pruneUndefined(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(pruneUndefined).filter((item) => item !== undefined);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const pruned = pruneUndefined(item);
      if (pruned !== undefined) output[key] = pruned;
    }
    return output;
  }
  return value;
}
