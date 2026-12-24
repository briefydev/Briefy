// **What the front knows at this turn**: what is in play, the cards waiting on a person, what changed since the
// conversation began and the news since the last turn. It rides the message, so the prefix stays the same cached bytes.
import type { TabContext } from '../browser/protocol.js';
import { FRONT } from '../core/budgets.js';
import { taskWord } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { Provider } from '../providers/types.js';
import { liveText } from '../tools/board.js';
import type { FrontOptions } from './front.js';
import { clip } from './landing.js';
import { notesChanged, rulesChanged } from './prefix-segments.js';
import { foldersText } from './front-folders.js';
import { checkoutLine } from './checkout-now.js';

const CARD_CHARS = 120;
/** A label, and no instruction: this rides in front of the line the user typed, on every message. */
const HEAD = 'True now:';
/** What a wake line looks like when the daemon speaks: the model reads it as news, never as an instruction. */
export const EVENT_PREFIX = 'event: ';

/** Every card up right now, one line each. That none is, only while a task is in play. */
const cards = (o: Pick<FrontOptions, 'asker' | 'store'>): readonly string[] => {
  const pending = o.asker.pending();
  if (pending.length === 0) return liveText(o.store) === '' ? [] : ['cards waiting on the user: none'];
  return [`cards waiting on the user: ${String(pending.length)}`, ...pending.map((q) => `  ${q.taskId === undefined ? '' : `#${q.taskId}: `}${clip(q.text.split('\n')[0] ?? '', CARD_CHARS)}`)];
};

/** How much of a selection the state carries: a paragraph, not a page — the page itself is the browser tool's to read. */
const SELECTION_CHARS = 400;

/** "This tab": the page the side panel's user is on, the words they marked and the element they pointed at. Nothing where
 *  no tab was named. */
export const tabText = (c: TabContext | null | undefined): readonly string[] => {
  if (c === null || c === undefined) return [];
  return [
    `this tab: ${c.url}${c.title === '' ? '' : ` — “${c.title}”`}`,
    ...(c.selection === '' ? [] : [`selected on it: “${clip(c.selection, SELECTION_CHARS)}”`]),
    ...(c.ref === null ? [] : [`the element pointed at: ${c.ref.role} “${c.ref.name}” [${c.ref.ref}]`]),
  ];
};

/** The daemon's newest news, as it landed: an event turn runs off the thread, so this is how the next line hears of it. */
const newsText = (news: readonly string[], store: Pick<Store, 'tasks'>): readonly string[] => {
  if (news.length === 0) return [];
  const rows = new Map(taskRows(store).map((r) => [r.id, r]));
  return ['news, newest last:', ...news.map((n) => `  ${n}${rowNow(n, rows)}`)];
};

/** **What each task a news line names is now**: a news line is never corrected, so every id it names gets its row's state as
 *  the board words it. An id with no row is left as the line said it. */
const rowNow = (line: string, rows: ReadonlyMap<string, TaskRow>): string => {
  const ids = [...new Set([...line.matchAll(/#(\d+)/gu)].map((m) => m[1] ?? ''))];
  const known = ids.flatMap((id) => {
    const row = rows.get(id);
    return row === undefined ? [] : [{ id, word: taskWord(row) }];
  });
  if (known.length === 0) return '';
  return ` · row now: ${ids.length === 1 ? known.map((k) => k.word).join('') : known.map((k) => `#${k.id} ${k.word}`).join(', ')}`;
};

/** What the state reads of the front: the rows, the cards, and the prefix with the folder it was built for. */
type Facts = Pick<FrontOptions, 'store' | 'asker'> & Partial<Pick<FrontOptions, 'segments' | 'cwd' | 'repo' | 'elsewhere'>> & { readonly checkout?: string };

/** Where the checkout stands, read at this turn: a git line from earlier in the thread is stale. Nothing where no repo was read. */
const checkoutText = (o: Facts): readonly string[] => (o.checkout === undefined || o.checkout === '' ? [] : [`your checkout, read at this turn: ${o.checkout}`]);

/** **The day and the time where the developer is**: one line a turn, in the message, so the prefix stays the same bytes. */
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

/** The tasks and goals in play. Finished ones, the spend, the limits and the dial are the board tool's to say. */
const boardNow = (store: Store): readonly string[] => {
  const live = liveText(store);
  return live === '' ? [] : ['in play:', live];
};

/** **What changed, and what waits: no more**: it rides on every line typed, and stays in the thread. */
export const stateText = (o: Facts, context?: TabContext | null, news: readonly string[] = []): string =>
  [HEAD, ...tabText(context), ...boardNow(o.store), ...cards(o), ...rulesText(o), ...notesText(o), ...(o.repo === undefined || o.repo === '' ? foldersText(o) : []), ...checkoutText(o), nowText(), ...newsText(news, o.store)].join('\n');

/** **The news the chat has yet to read**: the newest `FRONT.newsLines`. Over the bound a routine line goes first, oldest first,
 *  so a burst of routine news never pushes a failure or a hold out. */
export type Digest = readonly { readonly line: string; readonly routine: boolean; readonly by?: Act | undefined }[];
/** One call of the chat's own: the work its command names, whether it has answered, and the thread that answer went to. */
export type Act = { readonly names: Set<string>; over: boolean; told?: Provider };
/** `by`: for each line, the chat's own call it says the doing of, where it is one's (`front-told.ts`). */
export const digested = (was: Digest, said: { readonly lines: readonly string[]; readonly routine: boolean; readonly by?: readonly (Act | undefined)[] | undefined }): Digest => {
  let kept: Digest = [...was, ...said.lines.map((line, k) => ({ line, routine: said.routine, by: said.by?.[k] }))];
  while (kept.length > FRONT.newsLines) {
    const drop = Math.max(0, kept.findIndex((n) => n.routine));
    kept = kept.filter((_, k) => k !== drop);
  }
  return kept;
};

export const stateNow = async (o: Facts, context?: TabContext | null, news: readonly string[] = []): Promise<string> =>
  stateText({ ...o, checkout: await checkoutLine(o.repo ?? '') }, context, news);

/** The message the model is sent. Only the model sees the state: the transcript and the history keep the line. */
export const withState = (state: string, input: string): string => `${state}\n\n${input}`;
