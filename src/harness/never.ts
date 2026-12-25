// Who is asked here. At full-auto nobody is, in shadow as much as live, and every asker a task can reach reads this one
// answer, so no two of them can disagree about whether a card may go up.
import type { Asker } from './ask.js';
import type { Profile } from './modes.js';

/** Nobody is asked: the dial at full-auto, as asked for. */
export const nobodyAskedFor = (dial: Profile): boolean => dial === 'full-auto';

/** The dial moved: where nobody is asked now, every card up that full-auto would not have raised comes down
 *  (`ask.ts unask`), and whoever raised it answers as full-auto would have. Moving back down takes nothing back. */
export const dialMovedTo = ({ dial, asker, here }: { readonly dial: Profile; readonly asker: Pick<Asker, 'unask'>; readonly here?: boolean }): number => (nobodyAskedFor(dial) ? asker.unask({ here: here === true }) : 0);

/** Whether the dial settles what this worker asks. One that runs open asks the user themselves until they set the dial at
 *  this machine: another client's move, or a restart that cannot read who made it, leaves its prompts up. */
export const dialSettles = (o: { readonly dialledHere?: (() => boolean) | undefined }, by: { readonly open?: boolean | undefined }): boolean => by.open !== true || o.dialledHere?.() === true;
