// How a kept line is named and acknowledged. A kept rule is text the workers and the chat are told; Briefy does not
// read its words for meaning.
import { localDate } from '../core/time.js';
import type { z } from 'zod';
import type { keptWhen } from './kinds.js';
import type { Memory } from './store-memories.js';

/** A memory row's id, said apart from a task's `#17` and a goal's `g4`. Lowercase: `merge-way.ts CITED` reads `M17`
 *  as a cited design id. */
export const memoryRef = (id: number): string => `m${String(id)}`;

/** The memory id a person typed: `m17` only, so a bare `17` meant for task #17 names no memory row. */
export const memoryIdOf = (typed: string): number | null => {
  const digits = /^m(\d+)$/iu.exec(typed.trim())?.[1];
  const id = digits === undefined ? 0 : Number(digits);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** A row a write took the place of. `was`: the rest of the row, enough to put it back as it was. */
export type Replaced = { readonly id: number; readonly text: string; readonly at: number; readonly was?: (Omit<Memory, 'id' | 'at' | 'text' | 'confirmed' | 'before' | 'declaredIn'> & { readonly kept?: z.infer<typeof keptWhen> | undefined }) | undefined };

/** The older words and their day are said, because a fact the owner forgot writing is the one they will fight. */
const replacesLine = (rows: readonly Replaced[]): string => `replaced ${rows.map((r) => `${memoryRef(r.id)} “${r.text}” from ${localDate(r.at)}`).join(' and ')}`;

/** What a write did: `kept mN`, or `replaced mM “…” from <day> with mN`, so an ack never hides a loss. */
export const keptAs = (id: number, replaced: readonly Replaced[]): string => (replaced.length === 0 ? `kept ${memoryRef(id)}` : `${replacesLine(replaced)} with ${memoryRef(id)}`);

/** A fact as written, for the doors that hear of it on the bus. */
export const writtenLine = (e: { readonly id: number; readonly text: string; readonly replaced: readonly Replaced[]; readonly back?: boolean }): string =>
  `${e.back === true ? `put back ${memoryRef(e.id)}` : keptAs(e.id, e.replaced)}: ${e.text}`;

/** Where a row holds: `everywhere`, or `for <repo>`; `where` is '' for a row that holds everywhere. */
export const heldWhere = (where: string): string => (where === '' ? 'everywhere' : `for ${where}`);
