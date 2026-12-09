// **What the front knows at this turn** (tasks 2026-09-17 row 1, **know**). The prefix is compiled once a session
// and never changes — that is what keeps it cached — so it could never say what is running *now*, and the model
// guessed: which model it was, what the dial said, whether #76 had reported back. This is the state, rebuilt at
// every turn and put in front of the line the user typed: the front, the dial, the fleet, the board, the cards
// waiting on a person, and what landed since the last turn. It rides the **message**, not the prefix, so the
// prefix bytes stay identical across turns and every provider — a stateful vendor session included — sees it.
import type { TabContext } from '../browser/protocol.js';
import { FRONT } from '../core/budgets.js';
import { ceilingsLine } from '../core/limits.js';
import { taskWord } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { boardText } from '../tools/board.js';
import type { Front, FrontOptions } from './front.js';
import { costText, fleetText, modelText, modeText } from './front-self.js';
import { clip } from './landing.js';
import { notesChanged, rulesChanged } from './prefix-segments.js';
import { foldersText } from './front-folders.js';
import { checkoutLine } from './checkout-now.js';
import { listFiles } from '../core/files.js';
import { tryCatch } from '../core/result.js';

const CARD_CHARS = 120;
/** **A label, and no instruction** (2026-11-29): this rides in front of the line the user typed, on every message. It
 *  held 47 words on how to read the state; a model answers what its message asks, so what the state is and how to
 *  answer from it is said once, in the standing instructions (`prefix-segments.ts RUNNING`). */
const HEAD = 'Your state at this turn, true now:';
/** What a wake line looks like when the daemon speaks: the model reads it as news, never as an instruction. */
export const EVENT_PREFIX = 'event: ';

/** Every card up right now, one line each: what nobody is answering is a fact the front must be able to say. And that
 *  none is (S62): `/tell 194` said "waiting on your answer to its card" just after it was answered, off an older line. */
const cards = (o: Pick<FrontOptions, 'asker'>): readonly string[] => {
  const pending = o.asker.pending();
  if (pending.length === 0) return ['cards waiting on you: none'];
  return [`cards waiting on you: ${String(pending.length)}`, ...pending.map((q) => `  ${q.taskId === undefined ? '' : `#${q.taskId}: `}${clip(q.text.split('\n')[0] ?? '', CARD_CHARS)}`)];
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

/** The state, as text: what the line the user typed is answered against, and the news that landed lately. */
/** The daemon's newest news, as it landed: an event turn runs off the thread (T67 row 2), so this is how the next
 *  line knows what "merge it" is about. */
const newsText = (news: readonly string[], store: Pick<Store, 'tasks'>): readonly string[] => {
  if (news.length === 0) return [];
  const rows = new Map(taskRows(store).map((r) => [r.id, r]));
  return ['news, newest last:', ...news.map((n) => `  ${n}${rowNow(n, rows)}`)];
};

/** **What each task a news line names is now** (task row 194): a news line is never corrected, so the front said
 *  "queued, not started" of a task that had run, and "failed" of one resumed and running. Every id the line names
 *  gets its row's state as the board words it, always — never matched against the line's words — and an id with
 *  no row is left as the line said it. */
const rowNow = (line: string, rows: ReadonlyMap<string, TaskRow>): string => {
  const ids = [...new Set([...line.matchAll(/#(\d+)/gu)].map((m) => m[1] ?? ''))];
  const known = ids.flatMap((id) => {
    const row = rows.get(id);
    return row === undefined ? [] : [{ id, word: taskWord(row) }];
  });
  if (known.length === 0) return '';
  return ` · row now: ${ids.length === 1 ? known.map((k) => k.word).join('') : known.map((k) => `#${k.id} ${k.word}`).join(', ')}`;
};

/** What the state reads of the front, and nothing more: the rows, the task controls, the fleet, the cards, and the
 *  prefix with the folder it was built for. */
type Facts = Pick<FrontOptions, 'store' | 'tasks' | 'fleet' | 'asker'> & Partial<Pick<FrontOptions, 'segments' | 'cwd' | 'repo' | 'elsewhere'>> & { readonly checkout?: string };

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
  return changed.length === 0 ? [] : [`the project's notes changed since this conversation began: ${changed.join(', ')}. Read them again with read_file before you answer from them.`];
};

/** The rules kept or let go since the prefix was built (`prefix-segments.ts rulesChanged`): in force, or gone, from now. */
const rulesText = (o: Facts): readonly string[] => {
  const { kept, gone } = o.segments === undefined ? { kept: [], gone: [] } : rulesChanged(o.segments, o.store, o.repo ?? '');
  return [...(kept.length === 0 ? [] : [`rules kept since this conversation began — they are in force now, as the ones above are:\n${kept.join('\n')}`]), ...(gone.length === 0 ? [] : [`rules let go since this conversation began — they no longer hold:\n${gone.join('\n')}`])];
};

/** The spend and the ceilings ride with the rest (2026-10-01): the prefix tells the model to answer about cost from
 *  the state, and a question about money the filter leaves to the model — "what has this cost", "what's my budget"
 *  — had nothing here to read. What changes every turn — the spend, the clock, the news — goes last, so two turns
 *  share every byte up to it and a cache keeps them (task #445's probe, `aside-input.ts`). */
export const stateText = (o: Facts, front: Front, context?: TabContext | null, news: readonly string[] = []): string =>
  [HEAD, modelText(o, front), modeText(o), fleetText(o).split('\n')[0] ?? '', ceilingsLine(o.fleet().view), ...tabText(context), 'board:', boardText(o.store, { all: false }), ...cards(o), ...rulesText(o), ...notesText(o), ...foldersText(o), ...checkoutText(o), `spent so far: ${costText(o)}`, nowText(), ...newsText(news, o.store)].join('\n');

/** The state with the checkout read just now (S6): what a model turn is sent, never a git line from earlier turns. */
/** **The news the next typed turn reads** (front-door E3): the newest `FRONT.newsLines`, each with whether it was routine.
 *  It kept the newest lines whatever they said, so a burst of routine news — 129 lines in a day on 2026-10-27 — pushed
 *  a failure or a hold out before any turn read it. Over the bound a routine line goes first, oldest first; a line that
 *  wants judgment goes only when nothing routine is left to drop. */
export type Digest = readonly { readonly line: string; readonly routine: boolean }[];
export const digested = (was: Digest, said: { readonly lines: readonly string[]; readonly routine: boolean }): Digest => {
  let kept: Digest = [...was, ...said.lines.map((line) => ({ line, routine: said.routine }))];
  while (kept.length > FRONT.newsLines) {
    const drop = Math.max(0, kept.findIndex((n) => n.routine));
    kept = kept.filter((_, k) => k !== drop);
  }
  return kept;
};

/** `o.scratch`: the line naming the turn's own temp folder (`turn-scratch.ts scratchSaid`), last, as it changes every turn. */
export const stateNow = async (o: Facts & { readonly scratch?: string }, front: Front, context?: TabContext | null, news: readonly string[] = []): Promise<string> => {
  const state = [stateText({ ...o, checkout: await checkoutLine(o.repo ?? '') }, front, context, news), ...(await holdsText(o.cwd))].join('\n');
  return o.scratch === undefined ? state : `${state}\n${o.scratch}`;
};

/** Files named at a turn: the shallow ones first, as the lister walks (`core/files.ts listFiles`). */
const HOLDS = 60;
/** **What the folder holds, at the turn** (2026-12-03): in run 8 of the 17-job matrix the chat opened 13 of 15 jobs with
 *  a listing in a request of its own; a harness that hands the agent its surroundings up front saves those turns
 *  (`reports/Harness techniques that beat the CLI.md`). Names only, generated trees skipped, read at every turn. */
const holdsText = async (cwd: string | undefined): Promise<readonly string[]> => {
  if (cwd === undefined || cwd === '') return [];
  const files = await tryCatch(() => listFiles(cwd, cwd, HOLDS + 1));
  if (!files.ok || files.value.length === 0) return [];
  const more = files.value.length > HOLDS ? ' … and more (list_files for the rest)' : '';
  return [`this folder holds, read at this turn: ${files.value.slice(0, HOLDS).join(', ')}${more}`];
};

/** The message the model is sent: the state, a blank line, then the line as typed. Only the model ever sees the
 *  first half — the transcript keeps the line, and the history the next turn is built on keeps the line. */
export const withState = (state: string, input: string): string => `${state}\n\n${input}`;
