// One entry put in a list of a JSON file that is somebody else's, and taken out again, with every other byte as it was.
// The file is never written from what was parsed: that would lose its spacing and its order.
import { attempt } from './result.js';
import { isObject } from './schema.js';

type Span = { readonly start: number; readonly end: number };
type Node = Span & { readonly members: ReadonlyMap<string, Node>; readonly items: readonly Node[]; /** Its members, with their names, or its items. */ readonly parts: readonly Span[] };

const BLANK = /\s*/y, STRING = /"(?:[^"\\]|\\.)*"/y, PLAIN = /[^\s,\]}]+/y;
const past = (what: RegExp, text: string, at: number): number => {
  what.lastIndex = at;
  return what.test(text) ? what.lastIndex : at;
};
const leaf = (start: number, end: number): Node => ({ start, end, members: new Map(), items: [], parts: [] });
/** The value at `from` and where its parts lie, in a text that JSON takes. */
const nodeAt = (text: string, from: number): Node => {
  const start = past(BLANK, text, from), open = text[start];
  if (open === '"') return leaf(start, past(STRING, text, start));
  return open === '{' || open === '[' ? holderAt(text, start) : leaf(start, past(PLAIN, text, start));
};
const holderAt = (text: string, start: number): Node => {
  const named = text[start] === '{', members = new Map<string, Node>(), items: Node[] = [], parts: Span[] = [], close = named ? '}' : ']';
  let at = past(BLANK, text, start + 1);
  while (text[at] !== close) {
    const name = named ? past(STRING, text, at) : at, value = nodeAt(text, named ? past(BLANK, text, name) + 1 : at);
    if (named) members.set(String(JSON.parse(text.slice(at, name))), value);
    else items.push(value);
    parts.push({ start: at, end: value.end });
    at = past(BLANK, text, value.end);
    if (text[at] === ',') at = past(BLANK, text, at + 1);
  }
  return { start, end: at + 1, members, items, parts };
};

/** The list, by the names that lead to it. */
export type ListPath = readonly [string, ...string[]];
const rootOf = (text: string): Node | null => {
  const json = attempt((): unknown => JSON.parse(text));
  return json.ok && isObject(json.value) ? nodeAt(text, 0) : null;
};
/** `path` made around the entry, as a member of the object it goes in. The spaces are in no other list of this one entry, so
 *  what was made for it is known again. */
const memberOf = ([name, ...rest]: readonly string[], entry: string): string =>
  `${JSON.stringify(name)}:${rest.length === 0 ? `[ ${entry} ]` : `{${memberOf(rest, entry)}}`}`;
const spliced = (text: string, { start, end }: Span, by = ''): string => `${text.slice(0, start)}${by}${text.slice(end)}`;
/** `piece` after the last part of a list or an object, or as its first. */
const added = (text: string, { start, parts }: Node, piece: string): string => {
  const at = parts.at(-1)?.end ?? start + 1;
  return spliced(text, { start: at, end: at }, parts.length === 0 ? piece : `,${piece}`);
};
const itemsOf = (text: string, { items }: Node): readonly unknown[] => items.map(({ start, end }): unknown => JSON.parse(text.slice(start, end)));

/** `text` with the entry, JSON in one line, last in the list at `path`: the same text where an item is `ours`, null where the
 *  file has another shape. */
export const entryPut = (text: string, path: ListPath, { entry, ours }: { readonly entry: string; readonly ours: (item: unknown) => boolean }): string | null => {
  let node = rootOf(text);
  if (node === null) return null;
  for (const [depth, name] of path.entries()) {
    if (text[node.start] !== '{') return null;
    const next = node.members.get(name);
    if (next === undefined) return added(text, node, memberOf(path.slice(depth), entry));
    node = next;
  }
  if (text[node.start] !== '[') return null;
  return itemsOf(text, node).some(ours) ? text : added(text, node, entry);
};

/** One part taken out with a comma: the one before it, or the one after where it is the first. */
const without = (text: string, { parts }: Node, at: number, part: Span): string => {
  const before = parts[at - 1];
  return spliced(text, before === undefined ? { start: part.start, end: parts[at + 1]?.start ?? part.end } : { start: before.end, end: part.end });
};
/** `text` without each item that is `ours`, and without what `entryPut` made around it: the same text where there is none,
 *  null where the text cannot be read. */
export const entryCut = (text: string, path: ListPath, ours: (item: unknown) => boolean): string | null => {
  const root = rootOf(text);
  if (root === null) return null;
  let list: Node | undefined = root;
  for (const name of path) list = list?.members.get(name);
  const at = list === undefined ? -1 : itemsOf(text, list).findIndex(ours), item = list?.items[at];
  if (list === undefined || item === undefined) return text;
  const entry = text.slice(item.start, item.end);
  const made = path.flatMap((_name, depth) => { const piece = memberOf(path.slice(depth), entry); return [`,${piece}`, piece]; }).find((piece) => text.includes(piece));
  return entryCut(made === undefined ? without(text, list, at, item) : text.replace(made, () => ''), path, ours);
};
