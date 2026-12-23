// What a brief had no room for, kept whole where its worker can read it: remembered rules and facts past their caps, the
// other tasks, the hand-over from the last leg. A brief named how many lines it cut and not where they are, and a rule
// memory itself left out was not said at all.
import { jailWritten } from './jail-written.js';
import type { Section } from './render.js';
import { join } from 'node:path';

const FILE = 'brief-left-out.md';

/** Lines left out, under the name of the part they were cut from. */
export type LeftOut = readonly (readonly [part: string, lines: readonly string[]])[];

/** The brief's word on what was cut from it, last in its context: how many lines of which part, and the file in the
 *  worker's own temporary folder that holds them. None where nothing was cut. */
export const leftOutSaid = async (scratch: string | undefined, left: LeftOut): Promise<readonly Section[]> => {
  const cut = left.filter(([, lines]) => lines.length > 0);
  if (cut.length === 0) return [];
  const whole = cut.map(([part, lines]) => `## ${part}\n${lines.join('\n')}\n`).join('\n');
  const kept = scratch !== undefined && (await jailWritten(scratch).write(FILE, whole)).ok ? ` All of it is in ${join(scratch, FILE)}: read it before you decide something it may settle.` : ' It could not be kept in a file.';
  return [{ name: 'left out', text: `Cut for size, left out of this brief: ${cut.map(([part, lines]) => `${part} (${String(lines.length)})`).join(', ')}.${kept}` }];
};
