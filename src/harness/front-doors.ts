// The front's doors as one turn or one command is given them: which work they show, and whose words pass through them.
import { err } from '../core/result.js';
import { forOwner } from '../memory/curator.js';
import { onlyWork } from '../memory/store-repo.js';
import type { AsPerson, Heard } from '../memory/work-origin.js';
import { BY_CHAT, BY_YOU, type ToolContext, type UndoBy } from '../tools/types.js'; import type { ResumeCard } from '../tools/resume-card.js';
import { pinHeard } from './assign.js';
import type { FrontOptions } from './front-options.js';

const elsewhere = (what: string): string => `no ${what} in the work this turn is about`;
type Card = ReturnType<FrontOptions['asker']['here']>[number]; const shownOf = (of: (id: string) => boolean) => (q: Card): Card => (of(q.taskId ?? '') ? q : { questionId: q.questionId, text: 'a card about other work', options: [] });
/** The same doors on the work `of` says yes to: other work is not read, joined or shown, and its cards are only counted. */
export const aboutOnly = (via: FrontOptions, of: ((id: string) => boolean) | undefined): FrontOptions => (of === undefined ? via : {
  ...via, store: onlyWork(via.store, of),
  tasks: { ...via.tasks, join: (goalId, ...rest) => (of(goalId) ? via.tasks.join(goalId, ...rest) : err(elsewhere(goalId))), review: (id, again) => (of(id.replace(/^#/u, '')) ? via.tasks.review(id, again) : Promise.resolve(err(elsewhere(`task ${id}`)))) },
  asker: { ...via.asker, pending: () => via.asker.pending().map(shownOf(of)), here: () => via.asker.here().map(shownOf(of)) },
});

/** **Only the person switches full-auto on**: a line typed at their own composer, with no sender mark. The chat's own act,
 *  an agent's `say` and a script's line only move the dial, and hear first what that changed, so it never reads as a refusal. */
const ONLY_YOU = 'the dial now points at full-auto; it is not on until you press ↵ on full-auto in the dial, or type /mode full-auto at Briefy';
const onlyYou = ({ person, here }: { readonly person: boolean; readonly here: boolean }, tasks: FrontOptions['tasks']): Pick<FrontOptions['tasks'], 'confirmFullAuto'> => (person ? { confirmFullAuto: () => tasks.confirmFullAuto({ here }) } : { confirmFullAuto: () => Promise.resolve(err(ONLY_YOU)) });
/** Whether what this line sets, the dial or their own work's sandbox, is set by the user at this machine. */
const setHere = (o: { readonly asPerson: AsPerson | undefined; readonly ownerResume: boolean; readonly typed: boolean }): boolean => o.asPerson !== undefined && o.ownerResume && o.typed;
/** A slash command's doors: what it says to a task, and the CLI or model it moves or pins one to, goes through `heard`, and on a turn of the person's (`asPerson`) what it files is theirs, and what it keeps
 *  where they `asked`: not on a turn the chat took by itself. */
export const commandDoors = (via: FrontOptions, o: { readonly heard: Heard; readonly asPerson: AsPerson | undefined; readonly ownerResume: boolean; readonly typed: boolean; readonly asked: boolean; /** Where a refused resume asks the user: the chat's own turn. */ readonly card?: ResumeCard | undefined }): FrontOptions => ({
  ...via, heard: o.heard, setHere: setHere(o), ...(o.asPerson === undefined ? {} : { asPerson: o.asPerson, ...(o.asked ? { context: { ...via.context, here: true } } : {}), curator: forOwner(via.curator, via.store, { typed: o.asked }) }),
  tasks: { ...via.tasks, tell: (id, text, by) => o.heard(id, () => via.tasks.tell(id, text, by)), pin: pinHeard(o.heard, via.tasks), switch: async (id, to) => o.heard(id, () => via.tasks.switch(id, to)), ...onlyYou({ person: o.ownerResume && o.typed, here: setHere(o) }, via.tasks), setProfile: (p) => { via.tasks.setProfile(p, { here: setHere(o) }); }, pause: (id, why) => via.tasks.pause(id, why ?? (o.asked ? BY_YOU : BY_CHAT), o.asked ? 'user' : 'briefy'), resume: (id, settled, by) => {
    const authority = o.ownerResume ? true : o.asked ? 'hold' : undefined, refused = o.card === undefined ? null : (via.tasks.refusedResume?.(id, authority) ?? null), card = o.card, goOn = (): ReturnType<ResumeCard> => (refused === null || card === undefined ? via.tasks.resume(id, settled, by, authority) : card(refused, (revision) => via.tasks.resume(id, settled, by, revision), { text: settled ?? '', by }));
    return settled === undefined || settled === '' ? goOn() : Promise.resolve(o.heard(id, goOn));
  } },
});
/** The chat's undo, told where it is the person's own session that asks, and which work is theirs: a memory of theirs comes back as theirs. */
export const undoFor = (undo: FrontOptions['undo'], by: () => UndoBy): Pick<ToolContext, 'undo'> => (undo === undefined ? {} : { undo: (ask) => undo(ask, by()) });
