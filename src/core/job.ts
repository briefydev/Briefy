// A browser goal as its row and its card show it: where it is, how long it has gone on, and its steps in a person's
// words. The daemon sends the whole of it each time, so a reader that comes late has all of it.
import { z } from 'zod';
import { wireEnum } from './schema.js';

/** `did` the verb and `what` it was done to, apart so a card can set them apart; `note` why it failed, or what else is
 *  known of it. `unknown`: it may have been sent, and nothing says what came of it. */
const jobStep = z.object({ id: z.string(), state: wireEnum(['running', 'done', 'failed', 'unknown']), did: z.string(), what: z.string(), note: z.string().optional() });

/** `site` is where it is now, and `sites` every one it has been on. `tab` is set where the user's own browser holds it
 *  through the extension. `ms` is how long it had gone on as this was sent, and `now` what it is at between its steps,
 *  `user` where that is an answer of theirs. `earlier` counts the first steps, where they are left out. */
export const job = z.object({
  site: z.string(), sites: z.array(z.string()), tab: z.number().optional(), ms: z.number(), steps: z.array(jobStep), earlier: z.number().optional(),
  now: z.object({ text: z.string(), user: z.literal(true).optional() }).optional(), end: wireEnum(['done', 'not done', 'stopped']).optional(),
});
export type Job = z.infer<typeof job>;
export type JobStep = z.infer<typeof jobStep>;

/** What a goal is at, as one line of its call's row: the step under way, or what it does between two. */
export const jobLine = (j: Job): string => {
  const step = j.steps.at(-1), said = j.now?.text ?? (step === undefined ? '' : `${step.did} ${step.what}`.trim());
  return `${said.charAt(0).toLowerCase()}${said.slice(1)}`;
};
