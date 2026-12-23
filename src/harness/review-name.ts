// What a review row is called on the board: the task it reviews, or what a job of no task of Briefy's reads.
import { parseBriefLine, type Mode } from '../core/intent.js';
import type { EventBus } from '../core/events.js';
import { workLabel } from '../core/goal.js';
import { shortened } from '../core/phrase.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { filedAs } from '../memory/work-origin.js';
import { shownId, titleOf } from '../ui/work-title.js';
import { splitSpec } from './spec.js';
import type { ReviewerJob } from './review-session.js';

/** How much of the reviewed task's line a review row's name carries: the board clips the rest of the row anyway. */
const ABOUT_CHARS = 40;
/** A review's name: what it is, then what it is about, shortened; nothing to say about it leaves no dangling ` · `. */
const reviewNamed = (what: string, about: string): string => {
  const said = shortened(about.replace(/\s+/gu, ' ').trim(), ABOUT_CHARS);
  return said === '' ? what : `${what} · ${said}`;
};
/** The canonical title, quoted for a reply or a card; older callers supply only the work's line. */
export const workNamed = (id: string, line: string, at?: Parameters<typeof titleOf>[1]): string => {
  const brief = splitSpec(line).line;
  const titles = at ?? {
    tasks: { [id]: { brief, name: '', reviewOf: null, goal: '', mode: '' } },
    goals: { [id]: brief },
  };
  return `“${shownId(workLabel(id), (key) => titleOf(key, titles))}”`;
};
/** A job reviewing no task of Briefy's, named for what it reads (a PR, a thread) so its row never draws the prompt. */
export const namedJob = (job: ReviewerJob | undefined, what: string, about: string): ReviewerJob | undefined => (job === undefined ? undefined : { ...job, name: reviewNamed(what, about) });
/** What a review row is called (the owner's screenshot, 2026-10-28 22:14: 15 queued rows all read "You are reviewing a
 *  change, not…"): the task it reviews, by that task's own name or the first words of its line. */
export const reviewNameOf = (of: Pick<TaskRow, 'id' | 'name' | 'brief'>, fix?: string): string => {
  const what = fix === undefined ? `Review #${of.id}` : `Re-check #${fix} for #${of.id}`;
  return of.name !== '' ? `${what} · ${of.name}` : reviewNamed(what, parseBriefLine(splitSpec(of.brief).line).task);
};
/** A filed review row goes by `reviewNameOf` the task it is for; one of no task of Briefy's goes by the name its job
 *  gave (a PR review's, #2931), or the row it replays after a restart had, or by none: '' is the name it has none. */
const filedName = (mode: Mode, o: { readonly of?: TaskRow; readonly fix?: TaskRow; readonly name?: string; readonly replay?: Pick<TaskRow, 'name'> }): string => {
  if (mode !== 'review') return '';
  return o.of === undefined ? (o.name ?? o.replay?.name ?? '').trim() : reviewNameOf(o.of, o.fix?.id);
};

type Filing = { readonly store: Store; readonly bus: EventBus };
/** Writes a filed row's name on it, and says which it wrote. */
export const nameFiled = (d: Filing, id: string, mode: Mode, o: Parameters<typeof filedName>[1]): string => {
  const name = filedName(mode, o);
  if (name !== '') d.store.updateTask(id, { name });
  return name;
};
/** The filed row's name and link, said at its filing as `board.list` says them: the board never draws its prompt. */
export const announceFiled = (d: Filing, id: string, row: { readonly line: string; readonly name: string; readonly start?: { readonly from?: string; readonly against?: string } }): void => {
  const filed = taskIn(d.store, id), reviewOf = filed?.reviewOf ?? null;
  d.bus.emit({ type: 'task.created', taskId: id, brief: row.line, compiled: null, ...filedAs(filed), ...(row.start === undefined ? {} : { start: row.start }), ...(reviewOf === null ? {} : { reviewOf }) });
  if (row.name !== '') d.bus.emit({ type: 'task.renamed', taskId: id, name: row.name });
};
