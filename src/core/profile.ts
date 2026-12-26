import { EVERY, ownWorkOpens } from './setting.js';

/** The developer's dial for new tasks; plan starts nothing. */
export type Profile = 'manual' | 'auto-edits' | 'full-auto' | 'plan';
/** **The dial as work with no sandbox reads it.** A position another client moved is `manual` for it, so that nobody else
 *  decides that it goes on unasked, and `plan`, which lets nothing change, stays. */
export const ownDial = (dial: Profile, { here }: { readonly here: boolean }): Profile => (here || dial === 'plan' ? dial : 'manual');
/** The dial as one worker reads it: that way where it has no sandbox, as it stands where it has one. */
export const dialOf = (dial: Profile, { open, here }: { readonly open?: true | undefined; readonly here: boolean }): Profile => (open === true ? ownDial(dial, { here }) : dial);
/** What a prompt says where the dial would have settled it. */
export const NOT_DIALLED_HERE = 'asked because the mode was last changed from somewhere else, or the one set here could not be read: set it again for this project with /mode in Briefy’s own terminal here (the CLI’s own check may still ask)';
/** Said as a task is filed that would ask for that reason, before the user walks away from it. */
export const ASKS_FIRST = 'it may ask you first, on cards answered at this machine: the mode was last changed from somewhere else, or could not be read. /mode full-auto, typed in this project in Briefy’s own terminal here, lets your own tasks run unattended';
/** The position just set, and where work with no sandbox reads another one, which. */
export const modeSet = (dial: Profile, { here, repo }: { readonly here: boolean; readonly repo: string }): string =>
  `Mode: ${dial}${ownDial(dial, { here }) === dial || !ownWorkOpens(repo) ? '' : ` · work that runs as you, with no sandbox, still asks as on ${ownDial(dial, { here })}, until the mode is set in Briefy’s own terminal on this machine`}`;
/** Whether the position `now` of a folder counts for the user's own work, by what the config keeps: the one they last set at
 *  this machine, or, where nothing says who set it, the one that stands. A mark for every folder is of settings that could not be read. */
export const dialledHere = ({ dials, dialsHere }: Readonly<Record<'dials' | 'dialsHere', Readonly<Record<string, string>>>>, folder: string, now: Profile): boolean =>
  (dialsHere[folder] ?? dialsHere[EVERY] ?? now) === now && (dials[folder] ?? now) === now;
/** The same marks on the action bar and the worker's own status line. */
export const DIAL_MARK: Readonly<Record<Profile, string>> = { manual: '⏸', 'auto-edits': '▸', 'full-auto': '▸▸', plan: '◇' };
