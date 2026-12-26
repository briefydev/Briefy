// A Goose tab with no sandbox runs on the user's own Goose folders, as Goose does in their terminal. Briefy's hook is in a
// plugin of the tab's checkout, and Goose records each plugin it finds in the user's config.
import { isDeepStrictEqual } from 'node:util';
import { isObject } from '../core/schema.js';
import { headFields } from './front-matter.js';

const RECORD = 'plugins';
const indentOf = (line: string): number => line.search(/\S/u);
/** The lines of a YAML mapping without the entry whose key holds `key`. A long key has its value after a `:` of its own line. */
const cut = (lines: readonly string[], key: string): readonly string[] => {
  const at = lines.findIndex((line) => line.includes(key)), indent = indentOf(lines[at] ?? '');
  const next = lines.findIndex((line, n) => n > at && indentOf(line) <= indent && !line.trimStart().startsWith(':'));
  return [...lines.slice(0, at), ...(next < 0 ? [] : lines.slice(next))];
};

/** The user's Goose config with Briefy's `plugin` out of Goose's record, and all else as Goose left it: the very text from
 *  `before` the tab where nothing else changed. Null where the entry cannot be taken out alone. */
export const withoutPlugin = (config: string, { before, plugin }: { readonly before: string; readonly plugin: string }): string | null => {
  const read = headFields(config), record = read?.[RECORD];
  if (!isObject(record) || !(plugin in record)) return config;
  const others = Object.entries(record).filter(([path]) => path !== plugin);
  const wanted = Object.fromEntries(Object.entries(read ?? {}).flatMap(([key, value]) => (key !== RECORD ? [[key, value]] : others.length === 0 ? [] : [[key, Object.fromEntries(others)]])));
  const lines = cut(config.split('\n'), plugin);
  return [before, lines.join('\n'), lines.filter((line) => line !== `${RECORD}:`).join('\n')].find((text) => isDeepStrictEqual(headFields(text), wanted)) ?? null;
};
