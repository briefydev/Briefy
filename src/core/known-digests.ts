// **The secrets Briefy knows, as the holder of a session with no sandbox is told of them**: the names of their variables, and
// for each value its length, and a digest and a sum under a key made for that holder. The holder can tell that a call holds a
// value, and does not have it.
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { FOLLOWED_CHARS, formsOf, stringsIn, type Known } from './secrets.js';

const shape = z.object({
  key: z.string(),
  names: z.array(z.string()).readonly(),
  values: z.array(z.object({ said: z.string(), length: z.number().int().min(FOLLOWED_CHARS), digest: z.string(), sum: z.int32() }).readonly()).readonly(),
}).readonly();
export type KnownDigests = z.infer<typeof shape>;

const digestIn = (text: string, key: string): string => createHmac('sha256', key).update(text).digest('base64');
/** What the sums under a key are of: odd, so that every character counts to the end. */
const baseOf = (key: string): number => createHmac('sha256', key).update('the base of the sums').digest().readInt32LE() | 1;
/** A sum that goes from one stretch of a text to the next in a step, whatever the length, where a digest reads each whole. */
const sumOf = (text: string, base: number): number => {
  let sum = 0;
  for (let at = 0; at < text.length; at += 1) sum = (Math.imul(sum, base) + text.charCodeAt(at)) | 0;
  return sum;
};
/** A value too short to look for in a text goes by the name of its variable alone. */
export const digestsOf = (known: readonly Known[], names: readonly string[], key: string): KnownDigests => {
  const base = baseOf(key);
  return {
    key, names,
    values: known.flatMap(({ said, value }) => formsOf(value).filter((form) => form.length >= FOLLOWED_CHARS).map((form) => ({ said, length: form.length, digest: digestIn(form, key), sum: sumOf(form, base) }))),
  };
};

/** The values of one length, by their sums. */
type Sums = { readonly length: number; readonly sums: ReadonlySet<number> };
type Held = { readonly key: string; readonly base: number; readonly names: readonly string[]; readonly by: readonly Sums[]; readonly said: ReadonlyMap<string, string> };
let held: Held | null = null;
/** Takes a whole list in the place of the last one, and answers whether it is one. */
export const holdDigests = (value: unknown): boolean => {
  const read = shape.safeParse(value);
  if (!read.success) return false;
  const { key, names, values } = read.data;
  const by = [...new Set(values.map(({ length }) => length))].map((length) => ({ length, sums: new Set(values.filter((value) => value.length === length).map(({ sum }) => sum)) }));
  held = { key, base: baseOf(key), names, by, said: new Map(values.map(({ digest, said }) => [digest, said])) };
  return true;
};
export const dropDigests = (): void => { held = null; };
export const digestedNames = (): readonly string[] => held?.names ?? [];

/** The most stretches of one call that are looked at, which the holder does in one go: about 9 ms on a server of GitHub's, for
 *  a command of 50,000 characters against 40 lengths. */
export const MOST_STRETCHES = 2_000_000;
/** Every stretch of a text that has this length and one of these sums. */
const fittingIn = (text: string, { length, sums }: Sums, base: number): readonly string[] => {
  const fitting: string[] = [];
  if (text.length < length) return fitting;
  let first = 1, sum = sumOf(text.slice(0, length), base);
  for (let n = 1; n < length; n += 1) first = Math.imul(first, base);
  for (let end = length; ; end += 1) {
    if (sums.has(sum)) fitting.push(text.slice(end - length, end));
    if (end === text.length) return fitting;
    sum = (Math.imul(sum - Math.imul(text.charCodeAt(end - length), first), base) + text.charCodeAt(end)) | 0;
  }
};
/** What names the first value found in a text. Two stretches can have one sum, so only the digest names one. */
const saidOf = (text: string, { key, base, by, said }: Held): string | undefined => {
  for (const sums of by) for (const stretch of fittingIn(text, sums, base)) {
    const found = said.get(digestIn(stretch, key));
    if (found !== undefined) return found;
  }
  return undefined;
};
/** The texts of a call, each once: one that another holds is looked at there. */
const textsOf = (value: unknown): readonly string[] => {
  const all = [...new Set(stringsIn(value))];
  return all.filter((text) => !all.some((other) => other !== text && other.includes(text)));
};
const countOf = (texts: readonly string[], by: readonly Sums[]): number =>
  texts.reduce((all, text) => all + by.reduce((sum, { length }) => sum + Math.max(0, text.length - length + 1), 0), 0);
/** Whether a list is held and `digestedIn` reads this value to its end. */
export const digestsRead = (value: unknown): boolean => held !== null && countOf(textsOf(value), held.by) <= MOST_STRETCHES;
/** What names the value of that list that a string of `value` holds, at any depth, as `knownIn` finds one it has. A call of more
 *  stretches than are looked at is not read. */
export const digestedIn = (value: unknown): string | undefined => {
  if (held === null) return undefined;
  const texts = textsOf(value);
  if (countOf(texts, held.by) > MOST_STRETCHES) return undefined;
  for (const text of texts) {
    const found = saidOf(text, held);
    if (found !== undefined) return found;
  }
  return undefined;
};
