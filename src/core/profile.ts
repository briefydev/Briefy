/** The developer's dial for new tasks; plan starts nothing. */
export type Profile = 'manual' | 'auto-edits' | 'full-auto' | 'plan';
/** **The dial as work with no sandbox reads it.** Only the user at this machine decides that it goes on unasked: a position
 *  set anywhere else is `manual` for it, and `plan`, which lets nothing change, stays. */
export const ownDial = (dial: Profile, { here }: { readonly here: boolean }): Profile => (here || dial === 'plan' ? dial : 'manual');
/** The dial as one worker reads it: that way where it has no sandbox, as it stands where it has one. */
export const dialOf = (dial: Profile, { open, here }: { readonly open?: true | undefined; readonly here: boolean }): Profile => (open === true ? ownDial(dial, { here }) : dial);
/** What a prompt says where the dial would have settled it. */
export const NOT_DIALLED_HERE = 'asked because the dial was not last set at this machine: set it once for this project with /mode in Briefy’s own terminal here (the CLI’s own check may still ask)';
/** Said as a task is filed that would ask for that reason, before the user walks away from it. */
export const ASKS_FIRST = 'it may ask you first, on cards answered at this machine: /mode full-auto, typed once in this project in Briefy’s own terminal here, lets your own tasks run unattended';
/** Whether the position `now` of a folder is the one the user last set at this machine, by what the config keeps: a folder
 *  nobody moved has none in `dials`. */
export const dialledHere = ({ dials, dialsHere }: Readonly<Record<'dials' | 'dialsHere', Readonly<Record<string, string>>>>, folder: string, now: Profile): boolean => dialsHere[folder] === now && (dials[folder] ?? now) === now;
/** The same marks on the action bar and the worker's own status line. */
export const DIAL_MARK: Readonly<Record<Profile, string>> = { manual: '⏸', 'auto-edits': '▸', 'full-auto': '▸▸', plan: '◇' };
