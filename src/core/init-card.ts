// The git card's name, spelled once for both ends of the wire (R7). The daemon raises the offer to make a folder
// a repo under `init:<folder>` (`harness/offer-init.ts`). Its answer comes back inside the call that raised it, in the
// same turn, so no client reads the id to keep or give back a line (piece 10 of the cards step).
const INIT_CARD = 'init:';

/** The card's id for a folder, as `repoKey` spells the folder. */
export const initCardId = (folder: string): string => `${INIT_CARD}${folder}`;

/** **The size card's name** (the owner, 2026-11-30): files dropped into a project Briefy made are copied in with no card,
 *  and only a copy-in over 2 GB asks once, `copy:<folder>` — also the copy's lock key (`harness/project-files.ts`). */
const COPY_CARD = 'copy:';
export const copyCardId = (folder: string): string => `${COPY_CARD}${folder}`;
/** The size card's yes; `not now` is its no. */
export const COPY_THEM = 'copy them';
