// One zod → JSON Schema function (R7): every vendor tool definition and MCP read this.
import { z } from 'zod';

export type JsonSchema = Record<string, unknown>;

/** Vendors reject `$schema` inside tool parameters; zod emits it, so it is dropped here once. */
export const toJsonSchema = (schema: z.ZodType): JsonSchema => {
  const json: unknown = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' });
  if (typeof json !== 'object' || json === null) return {};
  return Object.fromEntries(Object.entries(json).filter(([key]) => key !== '$schema'));
};

/** What this build was sent and could not read, by where it came from: a list's items left out, an event with no reader. */
const unreadBy = new Map<string, number>();
const unreadHeard = new Set<(total: number) => void>();
/** How many things this build was sent and cannot show. */
export const unreadTotal = (): number => [...unreadBy.values()].reduce((sum, n) => sum + n, 0);
/** Hears the total each time it moves. */
export const onUnread = (hear: (total: number) => void): (() => void) => {
  unreadHeard.add(hear);
  return () => unreadHeard.delete(hear);
};
/** What one source could not read, as of its latest read: a list read again replaces its count, never adds to it. */
export const unreadFrom = (source: string, n: number): void => {
  const before = unreadTotal();
  if (n === 0) unreadBy.delete(source);
  else unreadBy.set(source, n);
  const total = unreadTotal();
  if (total !== before) for (const hear of unreadHeard) hear(total);
};

let lists = 0;
/** A list read item by item: an item this build cannot read (a newer daemon's) is left out and counted (`unreadTotal`),
 *  never the whole list. Made once per list, so each read of that list replaces its count. */
export const eachOf = <T extends z.ZodType>(item: T): z.ZodPipe<z.ZodArray<z.ZodUnknown>, z.ZodTransform<z.output<T>[], unknown[]>> => {
  lists += 1;
  const source = `list:${String(lists)}`;
  return z.array(z.unknown()).transform((items) => {
    const read = items.flatMap((i) => {
      const one = item.safeParse(i);
      return one.success ? [one.data] : [];
    });
    unreadFrom(source, items.length - read.length);
    return read;
  });
};

/** A plain object, narrowed without a cast — what a config file or a vendor's JSON has to be before it is read. */
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** OpenAI's strict mode wants every object closed and every property required; an optional property becomes
 *  nullable instead, so the model can still leave it out by sending null. Applied recursively. */
export const strictJsonSchema = (schema: JsonSchema): JsonSchema => {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!isObject(node)) return node;
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, k === 'properties' ? v : walk(v)]));
    if (isObject(node['properties'])) {
      const required = new Set(Array.isArray(node['required']) ? node['required'].map(String) : []);
      out['properties'] = Object.fromEntries(Object.entries(node['properties']).map(([key, prop]) => [key, required.has(key) ? walk(prop) : { anyOf: [walk(prop), { type: 'null' }] }]));
      out['required'] = Object.keys(node['properties']);
      out['additionalProperties'] = false;
    }
    return out;
  };
  const result = walk(schema);
  return isObject(result) ? result : {};
};

/** **A JSON Schema written as the type of the value it takes, short**: `{verb: "kill"|"pause", id?: string}`. What a
 *  call needs and nothing more: no description, no default, no bound. Read off the schema a tool is served with, so the
 *  words cannot drift from it — the chat on a Codex thread sees its MCP tools by name alone until it reads one inside
 *  `exec` (CLI 0.166.0, 2026-11-16, `codex-thread.ts toolsSaid`). */
export const typeSaid = (node: unknown): string => {
  if (!isObject(node)) return 'unknown';
  if (Array.isArray(node['enum'])) return node['enum'].map((v) => JSON.stringify(v)).join('|');
  if (Array.isArray(node['anyOf'])) return node['anyOf'].map(typeSaid).join('|');
  if (node['type'] === 'array') return `${grouped(node['items'])}[]`;
  if (node['type'] === 'object' || isObject(node['properties'])) return fieldsSaid(node);
  if (node['type'] === 'integer') return 'number';
  return typeof node['type'] === 'string' ? node['type'] : 'unknown';
};
/** An array's item in brackets where it is a choice, so `("a"|"b")[]` is not read as `"a"|"b"[]`. */
const grouped = (node: unknown): string => {
  const choices = isObject(node) ? (Array.isArray(node['enum']) ? node['enum'] : node['anyOf']) : undefined;
  return Array.isArray(choices) && choices.length > 1 ? `(${typeSaid(node)})` : typeSaid(node);
};
/** An object's fields, each one the schema does not require marked `?`, as `strictJsonSchema` reads them. */
const fieldsSaid = (node: Record<string, unknown>): string => {
  const required = new Set(Array.isArray(node['required']) ? node['required'].map(String) : []);
  const fields = isObject(node['properties']) ? Object.entries(node['properties']) : [];
  return `{${fields.map(([key, field]) => `${key}${required.has(key) ? '' : '?'}: ${typeSaid(field)}`).join(', ')}}`;
};

/** One line of the log as the record it holds, or null: a blank line, the tail's first line cut mid-record, a line
 *  that is never an object. Only a line that opens and closes the way an object does is parsed at all (row 41): a
 *  parse that throws costs a stack and a catch, and a tail of 262,144 blank lines held the loop for seconds. Trimmed
 *  by more than JSON's own blanks, so the test can only let a line through that the parse then refuses — never keep
 *  one out that it would have read. Every reader of a CLI's own log reads its lines through here: a room's resume
 *  (`codex-room.ts`), the first CLI's session log (`session-log.ts`), and the codex app-server's lines (`codex-app.ts`). */
export const recordOf = (line: string): unknown => {
  const bare = line.trim();
  if (!bare.startsWith('{') || !bare.endsWith('}')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const UNKNOWN = 'unknown:';
/** A word a newer build sent that this one has no name for, kept as it came behind a prefix no word of ours has. */
export type Unknown = `unknown:${string}`;
export const isUnknown = (word: string): word is Unknown => word.startsWith(UNKNOWN);
/** The word as it was sent. */
export const rawOf = (word: Unknown): string => word.slice(UNKNOWN.length);
const unknown = (raw: string): Unknown => (isUnknown(raw) ? raw : `${UNKNOWN}${raw}`);

/** **A word one side tells the other** (a reply's, an event's): one of `values`, or — from a build that knows more
 *  words — an `Unknown` holding what was sent. A closed enum failed the whole reply or event on one new word, so an
 *  older client lost its status, and a card of a new kind never appeared. Every enum read off the wire or the store is
 *  this one; `wire-schemas.test.ts` fails on any other. */
export const wireEnum = <const T extends readonly [string, ...string[]]>(values: T): z.ZodUnion<readonly [z.ZodEnum<{ [K in T[number]]: K }>, z.ZodPipe<z.ZodString, z.ZodTransform<Unknown, string>>]> =>
  z.union([z.enum(values), z.string().transform(unknown)]);

/** **A word this side must know to act on it**: what a request asks for, or what the daemon itself decides by. One it
 *  does not know is refused, never guessed at. */
export const exactEnum = <const T extends readonly [string, ...string[]]>(values: T): z.ZodEnum<{ [K in T[number]]: K }> => {
  const made = z.enum(values);
  exact.add(made);
  return made;
};
const exact = new WeakSet<z.ZodType>();
/** Whether an enum was made exact on purpose (`exactEnum`), not left closed by oversight. */
export const isExact = (schema: z.ZodType): boolean => exact.has(schema);

/** A word as a person reads it: an unknown one as it was sent. */
export const wordOf = (word: string): string => (isUnknown(word) ? rawOf(word) : word);

/** What a table holds for a word, or `other` for a word it has no entry for. */
export const forWord = <V>(table: Readonly<Record<string, V>>, word: string, other: V): V => (Object.hasOwn(table, word) ? table[word] ?? other : other);
