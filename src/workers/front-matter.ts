// The head of a skill, command or agent as the CLI reads it, and its top keys read as YAML by the parser Bun carries:
// node has none, and a dependency for it is one the program does not need. `eslint.config.js` lists the
// files allowed to reach for it.

import { isObject } from '../core/schema.js';

const MARK = '---';

/** Where a head lies in its text: from past the opening `---` line to the closing `---`; null where it has none. */
const cutAt = (body: string): { readonly from: number; readonly end: number } | null => {
  if (!body.startsWith(MARK)) return null;
  const blank = /^\s*/u.exec(body.slice(MARK.length))?.[0] ?? '', opened = blank.lastIndexOf('\n');
  if (opened < 0) return null;
  const from = MARK.length + opened + 1, end = body.indexOf(MARK, from);
  return end < 0 ? null : { from, end };
};
const unmarked = (text: string): string => (text.startsWith('\uFEFF') ? text.slice(1) : text);

/** **The head of a file's text, as the CLI cuts it** (2.1.325 and 2.1.355, `/^---\s*\n([\s\S]*?)---\s*\n?/` once a
 *  leading byte-order mark is dropped): from past the last line break of the blank run after the opening `---` to the
 *  first `---` after it, anywhere in a line. '' where it has none. Cut by hand, as that pattern backtracks. */
export const headOf = (text: string): string => {
  const body = unmarked(text), cut = cutAt(body);
  return cut === null ? '' : body.slice(cut.from, cut.end);
};

/** A file's text with nothing in its head. The empty head stays, so no later `---` of the text is read as one. */
export const withoutHead = (text: string): string => {
  const body = unmarked(text), cut = cutAt(body);
  return cut === null ? text : `${MARK}\n${MARK}\n${body.slice(cut.end + MARK.length).replace(/^[^\S\n]*\n/u, '')}`;
};

type Read = { readonly ok: true; readonly value: unknown } | { readonly ok: false };
const yamlOf = (text: string): Read => {
  try {
    return { ok: true, value: Bun.YAML.parse(text) };
  } catch {
    return { ok: false };
  }
};

/** A value the CLI quotes before its second read: one holding what YAML reads as more than plain text. */
const LOSSY = /[{}[\]*&#!|>%@`]|: /u;
/** A top-level `key: value` line, as the CLI matches it for quoting. */
const KEY_LINE = /^([a-zA-Z_-]+):\s+(\S.*)$/u;

const quoted = (value: string): boolean => (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
const flowList = (value: string): boolean => {
  if (!value.startsWith('[') || !value.endsWith(']')) return false;
  const read = yamlOf(value);
  return read.ok && Array.isArray(read.value);
};

/** **A head as the CLI reads it again where it does not parse** (2.1.325): each top-level `key: value` whose value holds
 *  what YAML reads as more than text, unless quoted already or a flow list that parses, quoted whole; leading tabs as two
 *  spaces each. So `argument-hint: [pr-number] [priority]` and `description: Fix issue: run tests` load in the CLI. */
const requoted = (head: string): string =>
  head
    .split('\n')
    .map((line) => {
      const [, key, value] = KEY_LINE.exec(line) ?? [];
      if (key === undefined || value === undefined || quoted(value) || flowList(value) || !LOSSY.test(value)) return line;
      return `${key}: "${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
    })
    .join('\n')
    .replace(/^\t+/gmu, (tabs) => '  '.repeat(tabs.length));

/** A head's top fields as the CLI reads them, its retry (`requoted`) where the head does not parse as written, a merge
 *  key merged in; none for an empty head; null where neither parses as one mapping: a list, a single value or several
 *  documents, and an alias bomb among them. */
export const headFields = (head: string): Readonly<Record<string, unknown>> | null => {
  const asWritten = yamlOf(head);
  const read = asWritten.ok ? asWritten : yamlOf(requoted(head));
  if (!read.ok) return null;
  if (read.value === null || read.value === undefined) return {};
  return isObject(read.value) ? read.value : null;
};
