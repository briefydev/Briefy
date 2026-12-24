// **What the front knows at this turn** (tasks 2026-09-17 row 1, **know**). The prefix is compiled once a session
// and never changes — that is what keeps it cached — so it could never say what is running *now*, and the model
// guessed: which model it was, what the dial said, whether #76 had reported back. This is the state, rebuilt at
// every turn and put in front of the line the user typed: what is in play, the cards waiting on a person, what changed
// since the conversation began, and the news since the last turn. It rides the **message**, not the prefix, so the
// prefix bytes stay identical across turns and every provider — a stateful vendor session included — sees it.
import type { TabContext } from '../browser/protocol.js';
import { FRONT } from '../core/budgets.js'; import type { Launch } from '../providers/types.js';
import type { NewsAbout } from '../core/events.js';
import { FRONT_ONLY } from '../core/words.js';
import { taskRows, type TaskRow } from '../memory/store.js';
import { liveText, stateSaid, type Runs } from '../tools/board.js';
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

/** This folder's cards up right now, one line each: what nobody is answering is a fact the front must be able to say. That none
 *  is, only while a task is in play (S62: an older line of its thread said one still waited). Other repositories' are counted. */
const cards = (o: Pick<FrontOptions, 'asker' | 'store'>): readonly string[] => {
  const pending = o.asker.here(), others = o.asker.pending().length - pending.length;
  const elsewhere = others === 0 ? [] : [`cards waiting on the user in other repositories: ${String(others)}`];
  if (pending.length === 0) return [...(liveText(o.store) === '' ? [] : ['cards waiting on the user: none']), ...elsewhere];
  return [`cards waiting on the user: ${String(pending.length)}`, ...pending.map((q) => `  ${q.taskId === undefined ? '' : `#${q.taskId}: `}${clip(q.text.split('\n')[0] ?? '', CARD_CHARS)}`), ...elsewhere];
};

/** How much of a selection the state carries: a paragraph, not a page — the page itself is the browser tool's to read. */
const SELECTION_CHARS = 400;

/** "This tab" (T10), as lines of the state: the page the side panel's user is on, the words they marked, the
 *  element they pointed at as the mirror names it — so "what does this say" is answered about *this*, and a
 *  goal on it names the page without the user typing its URL. Nothing when no tab was named. */
export const tabText = (c: TabContext | null | undefined): readonly string[] => {
  if (c === null || c === undefined) return [];
  return [
    `this tab: ${c.url}${c.title === '' ? '' : ` — “${c.title}”`}`,
    ...(c.selection === '' ? [] : [`selected on it: “${clip(c.selection, SELECTION_CHARS)}”`]),
    ...(c.ref === null ? [] : [`the element pointed at: ${c.ref.role} “${c.ref.name}” [${c.ref.ref}]`]),
  ];
};

/** The daemon's newest news, as it landed: an event turn runs off the thread (T67 row 2), so this is how the next
 *  line knows what "merge it" is about. */
const newsText = (news: readonly string[], { store, tasks = {} }: Pick<Facts, 'store' | 'tasks'>): readonly string[] => {
  if (news.length === 0) return [];
  const rows = new Map(taskRows(store).map((r) => [r.id, r]));
  return ['news, newest last:', ...news.flatMap((n) => n.split('\n')).map((n) => `  ${n}${rowNow(n, { rows, runs: tasks })}`)];
};

/** **What each task a news line names is now** (task row 194): a news line is never corrected, so the front said
 *  "queued, not started" of a task that had run, and "failed" of one resumed and running. Every id the line names
 *  gets its row's state as the board words it, always — never matched against the line's words — and an id with
 *  no row is left as the line said it. */
const rowNow = (line: string, { rows, runs }: { readonly rows: ReadonlyMap<string, TaskRow>; readonly runs: Runs }): string => {
  const ids = [...new Set([...line.matchAll(/#(\d+)/gu)].map((m) => m[1] ?? ''))];
  const known = ids.flatMap((id) => {
    const row = rows.get(id);
    return row === undefined ? [] : [{ id, word: stateSaid(row, runs) }];
  });
  if (known.length === 0) return '';
  return ` · row now: ${ids.length === 1 ? known.map((k) => k.word).join('') : known.map((k) => `#${k.id} ${k.word}`).join(', ')}`;
};

/** What the state reads of the front, and nothing more: the rows, the cards, and the
 *  prefix with the folder it was built for. */
type Facts = Pick<FrontOptions, 'store' | 'asker'> & Partial<Pick<FrontOptions, 'segments' | 'cwd' | 'repo' | 'elsewhere'>> & { readonly tasks?: Runs; readonly checkout?: string };

/** **Where the checkout stands, read at this turn** (S6): the chat said "main stays at 62e74508 … origin doesn't have it
 *  yet" while both were at 1072f8d3, off a git line from earlier in its thread. Nothing where no repo was read. */
const checkoutText = (o: Facts): readonly string[] => (o.checkout === undefined || o.checkout === '' ? [] : [`your checkout, read at this turn: ${o.checkout}`]);

/** **The day and the time where the developer is** (task row 95). The vendor's own CLI tells its model the date; Briefy's
 *  chat was told neither, and planned "today" off notes dated by the day, a reply window it could not place, and a
 *  search run hours before the window opened. One line a turn, in the message: the prefix stays the same bytes. */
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
const boardNow = ({ store, tasks }: Pick<Facts, 'store' | 'tasks'>): readonly string[] => {
  const live = liveText(store, tasks);
  return live === '' ? [] : ['in play:', live];
};

/** **What changed, and what waits: no more** (2026-12-16). Some 2,200 characters rode on every line the user typed, "hi"
 *  included, and stayed in the agent's thread: the fleet, the limits, the spend, finished tasks, a file listing. */
export const stateText = (o: Facts, context?: TabContext | null, news: readonly string[] = []): string =>
  [HEAD, ...tabText(context), ...boardNow(o), ...cards(o), ...rulesText(o), ...notesText(o), ...(o.repo === undefined || o.repo === '' ? foldersText(o) : []), ...checkoutText(o), nowText(), ...newsText(news, o)].join('\n');

/** **The news the next typed turn reads**: the newest `FRONT.newsLines`, each with whether it was routine and with the
 *  front's own line under it, which takes no place of its own. Over the bound a routine line goes first, oldest first; a
 *  line that wants judgment goes only when nothing routine is left to drop. */
export type Digest = readonly { readonly line: string; readonly routine: boolean; /** What it is about, where its event said. */ readonly about?: readonly NewsAbout[] | undefined }[];
export const digested = (was: Digest, said: { readonly lines: readonly string[]; readonly routine: boolean; readonly about?: readonly NewsAbout[] | undefined }): Digest => {
  const items = said.lines.reduce<readonly string[]>((out, line) => (line.startsWith(FRONT_ONLY) && out.length > 0 ? [...out.slice(0, -1), `${out.at(-1) ?? ''}\n${line}`] : [...out, line]), []);
  let kept: Digest = [...was, ...items.map((line) => ({ line, routine: said.routine, ...(said.about === undefined ? {} : { about: said.about }) }))];
  while (kept.length > FRONT.newsLines) {
    const drop = Math.max(0, kept.findIndex((n) => n.routine));
    kept = kept.filter((_, k) => k !== drop);
  }
  return kept;
};
/** **The news lately landed, and what each of the chat's sessions was told of it**: once, and again to a new one or after
 *  a turn that failed. `of`: only what is about that work alone; a line that names no work is not. */
export const createNews = (threadOf: (launch?: Launch) => object): { readonly lands: (said: Parameters<typeof digested>[1]) => void; readonly unheard: (launch?: Launch, of?: (id: string) => boolean) => Digest; readonly hears: (launch: Launch | undefined, told: Digest, by?: { readonly bare?: string }) => void; readonly told: (launch: Launch) => boolean } => {
  let news: Digest = [];
  const heard = new WeakMap<object, Digest>();
  return {
    lands: (said) => { news = digested(news, said); },
    unheard: (launch, of) => news.filter((line) => heard.get(threadOf(launch))?.includes(line) !== true && (of === undefined || (line.about?.length !== 0 && line.about?.every((a) => of(a.taskId ?? a.goalId ?? '')) === true))),
    hears: (launch, told, by) => { if (by?.bare === undefined) heard.set(threadOf(launch), [...(heard.get(threadOf(launch)) ?? []), ...told].filter((line) => news.includes(line))); },
    told: (launch) => heard.has(threadOf(launch)),
  };
};

export const stateNow = async (o: Facts, context?: TabContext | null, news: readonly string[] = []): Promise<string> =>
  stateText({ ...o, checkout: await checkoutLine(o.repo ?? '') }, context, news);

/** The message the model is sent: the state, a blank line, then the line as typed. Only the model ever sees the
 *  first half — the transcript keeps the line, and the history the next turn is built on keeps the line. */
export const withState = (state: string, input: string): string => `${state}\n\n${input}`;
