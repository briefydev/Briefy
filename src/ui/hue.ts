// A hue per worker (T18 row 8; the Rust CLI's `thread_color.rs`: "stateless thread identity colors… depend on
// the full thread ID"). A worker's id hashes onto one of six hues, so the same worker wears the same hue on
// every surface and every client without anybody keeping a table — and a crew never has two neighbours in one:
// the hash is the base, and a worker whose hue would repeat its predecessor's steps to the next.
//
// Identity, not state: the four state hues say what a worker is doing; these say which worker it is.
import type { Ink } from './paint/model.js';

/** The six, in the order a step walks them. */
export const HUES: readonly Ink[] = ['hue0', 'hue1', 'hue2', 'hue3', 'hue4', 'hue5'];

/** FNV-1a over the id's code units: stable, cheap, and a different id lands somewhere else. */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const hashOf = (id: string): number => {
  let h = FNV_OFFSET;
  for (const ch of id) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, FNV_PRIME) >>> 0;
  }
  return h;
};

/** Which of the six an id lands on, by its hash alone: the base a crew's walk starts from. */
const hueOf = (id: string): Ink => HUES[hashOf(id) % HUES.length] ?? 'hue0';

/** The hues of a crew, keyed by id, in the crew's order — never two adjacent the same: a worker whose hash lands
 *  on its predecessor's hue takes the next one round. */
export const huesOf = (ids: readonly string[]): Readonly<Record<string, Ink>> => {
  const out: Record<string, Ink> = {};
  let last: Ink | null = null;
  for (const id of ids) {
    const own = hueOf(id);
    const hue: Ink = own === last ? (HUES[(HUES.indexOf(own) + 1) % HUES.length] ?? 'hue0') : own;
    out[id] = hue;
    last = hue;
  }
  return out;
};
