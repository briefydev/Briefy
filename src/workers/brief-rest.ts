// What a brief had no room for, kept whole where its worker can read it: remembered rules and facts past their caps, the
// other tasks, the hand-over from the last leg. A brief named how many lines it cut and not where they are, and a rule
// memory itself left out was not said at all.
import { jailWritten } from './jail-written.js';
import type { Section } from './render.js';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import type { Mode } from '../core/intent.js';
import { join } from 'node:path';

const FILE = 'brief-left-out.md';

/** Lines left out, under the name of the part they were cut from. */
export type LeftOut = readonly (readonly [part: string, lines: readonly string[]])[];

/** The parts a review is not held to: memory's card, feedback and profile, and the other tasks (`harness/brief.ts`). Any
 *  other part cut from a reviewer's brief is one it must name as unread. */
const CONTEXT: ReadonlySet<string> = new Set(['card', 'feedback', 'profile', 'project card', 'siblings']);

/** Whose brief it is: a short reviewer job reads only the evidence it is handed, so it is never pointed at a file. */
type Reader = { readonly mode: Mode; readonly line: string };
const shortReviewer = ({ mode, line }: Reader): boolean => mode === 'review' && line.includes(`\n\n${SHORT_REVIEW} `);

const counted = (cut: LeftOut): string => cut.map(([part, lines]) => `${part} (${String(lines.length)})`).join(', ');

const keptIn = async (scratch: string | undefined, cut: LeftOut): Promise<string> => {
  const whole = cut.map(([part, lines]) => `## ${part}\n${lines.join('\n')}\n`).join('\n');
  return scratch !== undefined && (await jailWritten(scratch).write(FILE, whole)).ok ? ` All of it is in ${join(scratch, FILE)}: read it before you decide something it may settle.` : ' It could not be kept in a file.';
};

/** The brief's word on what was cut from it, last in its context: how many lines of which part, and the file in the
 *  worker's own temporary folder that holds them. A reviewer is told which cut parts are context, not the change; a short
 *  reviewer gets the names alone. None where nothing was cut. */
export const leftOutSaid = async (scratch: string | undefined, left: LeftOut, reader: Reader): Promise<readonly Section[]> => {
  const cut = left.filter(([, lines]) => lines.length > 0);
  if (cut.length === 0) return [];
  const short = shortReviewer(reader), context = reader.mode === 'review' ? cut.filter(([part]) => CONTEXT.has(part)) : [], held = cut.filter((c) => !context.includes(c));
  const said = [
    ...(held.length === 0 ? [] : [`Cut for size, left out of this brief: ${counted(held)}.`]),
    ...(context.length === 0 ? [] : [`Context cut for size, not part of the change under review: ${counted(context)}.`]),
  ].join(' ');
  const kept = !short ? await keptIn(scratch, cut) : held.length === 0 ? '' : ' You were not shown it: name each part in unread.';
  return [{ name: 'left out', text: `${said}${kept}` }];
};
