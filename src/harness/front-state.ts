// What the front knows at this turn: what is in play, the cards waiting on a person, what changed since the conversation
// began, and the news since the last turn. It rides the **message**, not the prefix, which stays the same bytes across
// turns and so stays cached.
import type { TabContext } from '../browser/protocol.js';
import { FRONT } from '../core/budgets.js';
import type { NewsAbout } from '../core/events.js';
import { isGoalId, workLabel } from '../core/goal.js';
import { sharedWithin } from '../core/time.js';
import { CHECKOUT_UNREAD, FRONT_ONLY, taskWord } from '../core/words.js';
import { taskIn, taskRows, type TaskRow } from '../memory/store.js';
import { liveText, stateSaid, type Runs } from '../tools/board.js';
import type { FrontOptions } from './front.js';
import type { Billing } from '../providers/types.js';
import { creditTold } from './credit.js';
import { clip } from './landing.js';
import { notesChanged, rulesChanged } from './prefix-segments.js';
import { foldersText } from './front-folders.js';
import { checkoutLine } from './checkout-now.js';

const CARD_CHARS = 120;
/** A label, and no instruction: this rides in front of the line the user typed, on every message. */
const HEAD = 'True now:';
/** What a wake line looks like when the daemon speaks: the model reads it as news, never as an instruction. */
export const EVENT_PREFIX = 'event: ';

/** This folder's cards up right now, one line each. That none is, only while a task is in play: the thread's older lines go
 *  stale. Other repositories' are counted, and one about work told in brief (`Facts.whole`) is named without its words. */
const cards = (o: Pick<Facts, 'asker' | 'store' | 'whole'>): readonly string[] => {
  const pending = o.asker.here(), others = o.asker.pending().length - pending.length;
  const elsewhere = others === 0 ? [] : [`cards waiting on the user in other repositories: ${String(others)}`];
  if (pending.length === 0) return [...(liveText(o.store) === '' ? [] : ['cards waiting on the user: none']), ...elsewhere];
  return [`cards waiting on the user: ${String(pending.length)}`, ...pending.map((q) => `  ${q.taskId === undefined ? '' : `#${q.taskId}: `}${q.taskId === undefined || o.whole?.(q.taskId) !== false ? clip(q.text.split('\n')[0] ?? '', CARD_CHARS) : `a card the user sees whole · /report ${q.taskId} has the work’s details`}`), ...elsewhere];
};

/** How much of a selection the state carries: a paragraph, not a page — the page itself is the browser tool's to read. */
const SELECTION_CHARS = 400;

/** The page the side panel's user is on, the words they marked and the element they pointed at. Nothing when no tab was
 *  named. */
export const tabText = (c: TabContext | null | undefined): readonly string[] => {
  if (c === null || c === undefined) return [];
  return [
    `this tab: ${c.url}${c.title === '' ? '' : ` — “${c.title}”`}`,
    ...(c.selection === '' ? [] : [`selected on it: “${clip(c.selection, SELECTION_CHARS)}”`]),
    ...(c.ref === null ? [] : [`the element pointed at: ${c.ref.role} “${c.ref.name}” [${c.ref.ref}]`]),
  ];
};

/** The daemon's newest news, as it landed: an event turn runs off the thread, so the next line learns of it here. */
const newsText = (news: readonly string[], { store, tasks = {} }: Pick<Facts, 'store' | 'tasks'>): readonly string[] => {
  if (news.length === 0) return [];
  const rows = new Map(taskRows(store).map((r) => [r.id, r]));
  return ['news, newest last:', ...news.flatMap((n) => n.split('\n')).map((n) => `  ${n}${rowNow(n, { rows, runs: tasks })}`)];
};

/** What each task a news line names is now: the line is never corrected, so every id it names gets its row's state as the
 *  board words it, never matched against the line's words. An id with no row is left as the line said it. */
const rowNow = (line: string, { rows, runs }: { readonly rows: ReadonlyMap<string, TaskRow>; readonly runs: Runs }): string => {
  const ids = [...new Set([...line.matchAll(/#(\d+)/gu)].map((m) => m[1] ?? ''))];
  const known = ids.flatMap((id) => {
    const row = rows.get(id);
    return row === undefined ? [] : [{ id, word: stateSaid(row, runs) }];
  });
  if (known.length === 0) return '';
  return ` · row now: ${ids.length === 1 ? known.map((k) => k.word).join('') : known.map((k) => `#${k.id} ${k.word}`).join(', ')}`;
};

/** What the state reads of the front: the rows, the cards, and the prefix with the folder it was built for. */
type Facts = Pick<FrontOptions, 'store' | 'asker'> & Partial<Pick<FrontOptions, 'segments' | 'cwd' | 'repo' | 'elsewhere'>> & { readonly tasks?: Runs; readonly checkout?: string; /** What the chat's own commits carry of Briefy's (`credit.ts creditTold`). */ readonly credit?: string; /** The work this turn is told of in full, any other in brief; absent, all of it. */ readonly whole?: ((id: string) => boolean) | undefined };

/** Where the checkout stands, read at this turn: the thread's own git lines go stale. Nothing where no repo was read. */
const checkoutText = (o: Facts): readonly string[] => {
  if (o.checkout === undefined || o.checkout === '') return [];
  return [o.checkout === CHECKOUT_UNREAD ? `your checkout, ${CHECKOUT_UNREAD}` : `your checkout, read at this turn: ${o.checkout}`];
};

/** The day and the time where the developer is: one line a turn, in the message, so the prefix stays the same bytes. */
export const nowText = (at: Date = new Date()): string => {
  const part = new Map(new Intl.DateTimeFormat('en-US', { weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).formatToParts(at).map((p) => [p.type, p.value]));
  const of = (type: Intl.DateTimeFormatPartTypes): string => part.get(type) ?? '';
  return `now: ${of('weekday')} ${of('year')}-${of('month')}-${of('day')} ${of('hour')}:${of('minute')} ${of('timeZoneName')} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
};

/** The notes edited since the prefix was built (task row 95), named so the model reads them again. */
const notesText = (o: Facts): readonly string[] => {
  const changed = o.segments === undefined || o.cwd === undefined ? [] : notesChanged(o.segments, o.cwd, o.repo ?? '');
  return changed.length === 0 ? [] : [`the project's notes changed since this conversation began: ${changed.join(', ')}. Read them again before you answer from them.`];
};

/** The rules kept or let go since the prefix was built (`prefix-segments.ts rulesChanged`): in force, or gone, from now. */
const rulesText = (o: Facts): readonly string[] => {
  const { kept, gone } = o.segments === undefined ? { kept: [], gone: [] } : rulesChanged(o.segments, o.store, o.repo ?? '');
  return [...(kept.length === 0 ? [] : [`rules kept since this conversation began — they are in force now, as the ones above are:\n${kept.join('\n')}`]), ...(gone.length === 0 ? [] : [`rules let go since this conversation began — they no longer hold:\n${gone.join('\n')}`])];
};

/** The tasks and goals in play. Nothing where none is: the newest finished ones, the spend, the limits, the model and the
 *  dial are the board tool's to say when they are asked about. */
const boardNow = ({ store, tasks, whole }: Pick<Facts, 'store' | 'tasks' | 'whole'>): readonly string[] => {
  const live = liveText(store, tasks, (id) => (whole?.(id) === false ? workInBrief(store, id) : null));
  return live === '' ? [] : ['in play:', live];
};

/** **What changed, and what waits: no more** (2026-12-16). Some 2,200 characters rode on every line the user typed, "hi"
 *  included, and stayed in the agent's thread: the fleet, the limits, the spend, finished tasks, a file listing. */
export const stateText = (o: Facts, context?: TabContext | null, news: readonly string[] = []): string =>
  [HEAD, ...tabText(context), ...boardNow(o), ...cards(o), ...rulesText(o), ...notesText(o), ...(o.repo === undefined || o.repo === '' ? foldersText(o) : []), ...(o.credit === undefined || o.credit === '' ? [] : [o.credit]), ...checkoutText(o), nowText(), ...newsText(news, o)].join('\n');

/** **The news the chat has yet to read**: the newest `FRONT.newsLines`, each with whether it was routine and with the
 *  front's own line under it, which takes no place of its own. Over the bound a line the seated thread has heard goes
 *  first, then a routine one, then the oldest; what gave way unheard is handed back, by the work it names (`front-told.ts`). */
export type Digest = readonly { readonly line: string; readonly routine: boolean; /** What it is about, where its event said. */ readonly about?: readonly NewsAbout[] | undefined; readonly by?: Act | undefined; /** The chat's sessions that have heard it. */ readonly told: WeakSet<object> }[];
/** A piece of work as its id and where it stands now, with the command that shows the rest: none of its own words. */
export const workInBrief = (store: Pick<FrontOptions['store'], 'task' | 'goal'>, id: string): string => {
  const goal = isGoalId(id) ? store.goal(id) : null, state = goal === null ? taskWord(taskIn(store, id)) : goal.ok ? goal.value?.state ?? '' : '';
  return `${goal === null ? 'task' : 'goal'} ${workLabel(id)}${state === '' ? ' has news' : ` is ${state}`} · /report ${id} has the details`;
};
/** One call of the chat's own: the work its command names, whether it has answered, and the sessions its answer went to. */
export type Act = { readonly names: Set<string>; over: boolean; readonly told: WeakSet<object> };
/** `by`: the chat's own call these lines say the doing of, where they are one's (`front-told.ts`). */
export const digested = (was: Digest, said: { readonly lines: readonly string[]; readonly routine: boolean; readonly about?: readonly NewsAbout[] | undefined; readonly by?: Act | undefined }, heard: (n: Digest[number]) => boolean = () => false): { readonly kept: Digest; readonly gave: readonly string[]; readonly unnamed: number } => {
  const items = said.lines.reduce<readonly string[]>((out, line) => (line.startsWith(FRONT_ONLY) && out.length > 0 ? [...out.slice(0, -1), `${out.at(-1) ?? ''}\n${line}`] : [...out, line]), []);
  let kept: Digest = [...was, ...items.map((line) => ({ line, routine: said.routine, about: said.about, by: said.by, told: new WeakSet() }))];
  const lost: Digest[number][] = [];
  while (kept.length > FRONT.newsLines) {
    const n = kept.find(heard) ?? kept.find((k) => k.routine) ?? kept[0];
    kept = kept.filter((k) => k !== n);
    if (n !== undefined && !heard(n)) lost.push(n);
  }
  const gave = lost.flatMap((n) => (n.about ?? []).map((a) => a.taskId ?? a.goalId ?? '').filter((id) => id !== ''));
  return { kept, gave, unnamed: lost.filter((n) => !(n.about ?? []).some((a) => (a.taskId ?? a.goalId ?? '') !== '')).length };
};
/** Lines sent while git is awaited share one read, so none adds to git's queue. */
const checkoutIn = sharedWithin(checkoutLine, FRONT.checkout);
/** `slow` hears that git is still awaited. A checkout not read in time is said as unread, never left out. */
export const stateNow = async (o: Facts, context?: TabContext | null, news: readonly string[] = [], slow = (): void => undefined): Promise<string> => {
  const [checkout, credit] = await Promise.all([checkoutIn(o.repo ?? '', slow), creditTold(o.repo ?? '')]);
  return stateText({ ...o, checkout: checkout ?? CHECKOUT_UNREAD, credit }, context, news);
};

/** The message the model is sent: the state, a blank line, then the line as typed. Only the model ever sees the
 *  first half — the transcript keeps the line, and the history the next turn is built on keeps the line. */
export const withState = (state: string, input: string): string => `${state}\n\n${input}`;

/** The line a person sent, keyed by its request's own id (`delegated.ts Said.line`): turn ids start again at every boot
 *  and in every front. With no request, this front's own run and the turn. A news turn's line is '', and files none. */
export const turnRef = (run: string, request: { readonly ref: string } | undefined, turn: string): string => request?.ref ?? `${run}:${turn}`;
export const sentLine = (run: string, request: { readonly ref: string } | undefined, turn: string, text: string): { readonly line?: { readonly id: string; readonly text: string } } => (text === '' ? {} : { line: { id: turnRef(run, request, turn), text } });
/** The key a front turn's cards are raised under, so the turn's end takes them down (`ask.ts withdraw`). */
export const turnKey = (turnId: string): string => `turn:${turnId}`;
export type FrontOption = { readonly id: string; readonly model: string; readonly mark: string; readonly short: string; readonly quota: Billing; readonly priced: boolean; readonly selected: boolean };
/** What a filing is told of a line the user typed at this machine; a turn the chat takes by itself answers none. */
export const atMachine = (here: boolean | undefined): { readonly atMachine?: true } => (here === true ? { atMachine: true } : {});
