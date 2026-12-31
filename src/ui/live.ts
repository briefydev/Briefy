// Where a live event goes (R16): the screen, the tree and the worker timelines all reduce the same stream, and two
// fields of local state ride along with it. One place, so the component only wires the socket to this.
import type { CommandChoice } from '../core/command-options.js';
import { basename } from 'node:path';
import type { Stamped, WaitingLine } from '../core/events.js';
import type { Fault } from '../core/fault.js';
import type { FolderWire, FrontListResult, PreviewResult, PrWire, RepoSummaryWire, ScreenView, SettingsView, StatusResult, ChatUsageResult } from '../core/rpc.js';
import { noticeOf } from './derive.js';
import type { Notifier, TurnMark } from './notify.js';
import type { ReviewHunk } from './review.js';
import type { SentLine } from './live-line.js';
import type { Peek } from './screens/task-card.js';
import type { Recent } from './complete.js';
import type { UpdateShown } from '../core/update-check.js';
import { leftAfter, type Waiting } from './waiting.js';

/** Client-side state that is not a reducer: what is queued, when the turn began, the pool, the repo's files. */
/** One changed file as git counts it (`task.hunks` `files`). */
export type DiffFile = { readonly file: string; readonly added: number; readonly removed: number };

/** The selected task's change: every file git changed (`files`, never cut), the hunks the client holds, and
 *  which files those hunks are whole for (`loaded`). A file on the list and not loaded is fetched when it is
 *  opened (2026-09-24, #83); `seq` counts the whole-list answers, so a file asked under an older one is asked
 *  again. Without `files` (an older daemon) the hunks are the whole change, as before. */
export type DiffView = { readonly taskId: string; readonly hunks: readonly ReviewHunk[]; readonly files?: readonly DiffFile[]; /** Its lock files, out of `files` and every count, said in one line (`changes.ts lockSaid`). */ readonly quiet?: readonly DiffFile[]; /** What its checkout holds and no commit has, said in one line (`changes.ts leftSaid`). */ readonly uncommitted?: readonly string[]; readonly loaded?: readonly string[]; /** Lazy read failures belong to their file, not the whole change or review. */ readonly fileErrors?: Readonly<Record<string, string>>; readonly seq?: number; readonly review?: Pick<import('./review.js').Review, 'findings' | 'reviewer' | 'checkout'>; /** Why git's answer never came (task row 62, the R20 review): a task with no branch, a branch gone. A pane that read nothing says so, instead of reading for ever. */ readonly unread?: string };

export type Extra = {
  /** The last 24 hours' billed money and its ceiling, read while the usage card is open; null where the daemon does not say it. */
  readonly day?: NonNullable<StatusResult['day']> | null;
  /** What this chat has used by model, read while its page is open; null where it could not be read. */
  readonly chat?: ChatUsageResult | null;
  /** Where this copy's update stands, as the daemon last said it (`core/update-check.ts`): the status line's pill. Kept
   *  across folders — one machine runs one Briefy. */
  readonly update?: UpdateShown | null;
  /** The lines you typed while an answer runs, oldest first (`waiting.ts`). */
  readonly queue: readonly Waiting[];
  /** The lines another sender's `briefy say`, agent or phone has waiting for the conversation's turn (front-door E2):
   *  drawn in the follow-ups box beside your own, with who sent each (`front.waiting`). */
  readonly waiting: readonly WaitingLine[];
  /** The lines this window sent whose turn has not started, oldest first (`engine/file-task.ts tellsSent`): the status row says
   *  they are being worked on from the moment they leave. */
  readonly sent: readonly SentLine[];
  /** The card answers the socket took down before the daemon said it took them (`card-close.ts keepsRefusedCards`):
   *  sent again once it is back, as the queue is, never typed again. */
  readonly held: readonly HeldAnswer[];
  /** A line to the chat the socket took down, unconfirmed: each with the folder it was sent in (`engine/lost-line.ts`). */
  readonly lost: readonly { readonly text: string; readonly folder: string }[];
  readonly turnStartedAt: number | null;
  readonly pool: Readonly<Record<string, string>>;
  readonly files: readonly string[];
  /** What the chat's CLI lists as its own slash commands, for the `/` menu. */
  readonly commands: readonly CommandChoice[];
  /** The 13.8 screens' fetched state: the file under the cursor, every repo, a task's stored events. */
  readonly preview: PreviewResult | null;
  /** Why the file under the cursor has no preview: the sentence `repo.read` answered, kept against the path it is
   *  about. Throwing it away left a denied file, a named pipe and a missing one all drawing the same empty
   *  `nothing under the cursor` (bugs.md, 2026-09-05). Cleared by the next read that succeeds. */
  readonly previewFailed: { readonly path: string; readonly says: string } | null;
  readonly repos: readonly RepoSummaryWire[];
  /** This repo's pull requests, as the PR watch keeps them: what the board beside the Briefy tab lists (2026-09-24).
   *  Read again whenever a task of this repo moves — a PR's news arrives as its task's alert. */
  readonly prs: readonly PrWire[];
  /** What `+ add a folder` offers (31.2a): fetched while you are typing `/repo add`, and not before. */
  readonly folders: readonly FolderWire[];
  readonly replay: { readonly taskId: string; readonly events: readonly Stamped[] } | null;
  /** The fronts and the role rows the picker draws: seeded at connect, read again after every pick (16.5). */
  readonly fronts: FrontListResult | null;
  /** The attached worker's real terminal (M17 17.2): fetched when S8 opens, and again on each of its screen events. */
  /** Every worker screen the cockpit has a pane for, by task id. A **map**, not one screen: the cockpit splits
   *  (§3 `^A v`, `^A -`), and two panes on two workers each need the grid the daemon holds for their own. */
  readonly screens: Readonly<Record<string, ScreenView>>;
  /** How many screen events each worker's terminal has sent, by worker id — what a pane's fetch keys on. **Per
   *  terminal** (rooms task row 15, the reference's R6 and F13): one count for all of them fetched this pane on any
   *  room's tick, where it could read a frame its own program was still drawing. */
  readonly screenTicks: Readonly<Record<string, number>>;
  /** What the selected task has actually written, as git tells it (31.8): the pane you own draws this, never
   *  the worker's account of itself. Fetched on the selection and on the row's state, so a growing diff grows. */
  readonly diff: DiffView | null;
  /** Each cockpit tab's held right-region read; switching its inner tabs never throws this away. */
  readonly boardReads?: Readonly<Record<string, DiffView | null>>;
  /** A finished task's first changed lines, by task id, for its card in the conversation (task row 62): read once
   *  each, while the card waits on a merge (`engine/peek-fetch.ts`). */
  readonly peeks: Readonly<Record<string, Peek>>;
  /** What just happened, oldest first: every line the client said that is still inside its own `UI.toastMs`.
   *  A **list**, not one: two things can happen a second apart, and the second used to replace the first before
   *  it had been read. Each carries the moment it was said, so they expire one at a time (§B7). */
  readonly outcomes: readonly Outcome[];
  /** What you have run and named, by use (T19 row 3, `complete.ts`): what `/` and `@` rank first. */
  readonly recent: Recent;
  /** Every setting this client does not hold itself, as `settings.get` last answered for this folder: read on connect,
   *  when the dialog opens, and on every `settings.changed` (`engine/settings-fetch.ts`). Null until it answers. */
  readonly settings: SettingsView | null;
  /** The daemon's socket is gone and the client is opening it again (T36, `engine/reconnect.ts`): the bar says
   *  so, and a line typed meanwhile queues instead of leaving on a socket nothing answers. */
  readonly gone: boolean;
  /** Gone because you stopped it (`engine/stopped.ts`): the bar says that, and nothing starts until you say. */
  readonly stopped: boolean;
  /** The daemon still runs and has answered nothing for a while (`client.ts onBusy`): the bar says "Briefy is busy",
   *  and the client waits on it rather than calling it gone. */
  readonly daemonBusy: boolean;
};

/** One line the client said, and when: a toast's own clock is the moment it was said. */
type Outcome = { readonly text: string; readonly at: number; readonly undo: string; /** The card it names, which says it itself while it is up: answered, the line goes with it. */ readonly card?: string; /** Hints are dim and unmarked; other notes carry the news's colour. */ readonly note?: 'fail' | 'ok' | 'info' | 'hint'; /** The same news in fewer words, from its maker, for a row with no room for all of it. */ readonly short?: string; /** A failure's fault, as its maker said it (`core/fault.ts`). */ readonly fault?: Fault };

/** One line said by the client: its words, what `^Z` would take back, and the dot's colour (`engine/say.ts`). The
 *  places that meet a failure of their own say it with `FAILED`, so it is drawn as one (task row 117). */
export type Tell = (text: string, undo?: string, o?: { readonly note?: NonNullable<Outcome['note']>; readonly fault?: Fault | undefined; /** The card these words name. */ readonly card?: string | undefined; /** Them in fewer (`Outcome`). */ readonly short?: string | undefined }) => void;
export const FAILED = { note: 'fail' } as const;

/** One answer held: the `question.answer` params it went with, and what the corner says once it lands. */
type HeldAnswer = { readonly params: unknown; readonly said?: string };

export const emptyExtra: Extra = { queue: [], waiting: [], sent: [], held: [], lost: [], turnStartedAt: null, pool: {}, files: [], commands: [], preview: null, previewFailed: null, repos: [], prs: [], folders: [], replay: null, fronts: null, screens: {}, screenTicks: {}, diff: null, peeks: {}, outcomes: [], recent: {}, gone: false, stopped: false, daemonBusy: false, settings: null };

export type LiveInput = {
  /** The three reducers, in the order the frame reads them. */
  readonly reduce: { readonly screen: (e: Stamped) => void; readonly tree: (e: Stamped) => void; readonly watched: (e: Stamped) => void };
  readonly setExtra: (f: (x: Extra) => Extra) => void;
  /** Whether the terminal has focus right now; a notice is for when it does not. */
  readonly focused: { current: boolean };
  /** Every event that arrived while you were not looking, for the one line you get when you come back. */
  readonly away: (e: Stamped) => void;
  readonly bell: Notifier;
  /** Screen-reader mode: the bell rings on a reply, a card and a slow tool whether or not you are looking. */
  readonly reader: boolean;
};

/** A tool that took longer than this rings the bell in screen-reader mode: the silence was not nothing. */
const SLOW_TOOL_MS = 5000;

const needsEar = (e: Stamped): boolean => e.type === 'turn.done' || e.type === 'question.asked' || e.type === 'permission.request' || (e.type === 'tool.result' && e.ms > SLOW_TOOL_MS);

/** The OSC 133 mark a turn boundary is, or null for every other event. */
const markOf = (e: Stamped): TurnMark | null => (e.type === 'turn.started' ? 'output' : e.type === 'turn.done' || e.type === 'turn.error' ? 'end' : null);

/** The events that change what waits: a line of yours the answer took, the daemon's list of the lines waiting its turn. */
const WAITS: ReadonlySet<string> = new Set(['turn.steered', 'front.waiting']);
/** What waits once one is heard. A queued line the answer in flight took (task row 81) is no longer waiting: it stands in
 *  the conversation now. And the daemon's list of the lines waiting its turn is the newest one (front-door E2). */
const waitingAfter = (x: Extra, e: Stamped): Extra => {
  if (e.type === 'turn.steered') return { ...x, queue: leftAfter(x.queue, e) };
  return e.type === 'front.waiting' ? { ...x, waiting: e.lines } : x;
};

/** The lines sent whose turn is still to start, once `e` starts one: the oldest of its words, never another sender's. */
const begun = (sent: Extra['sent'], e: Extract<Stamped, { type: 'turn.started' }>): Extra['sent'] => {
  const at = e.from === undefined ? sent.findIndex((l) => l.text === e.input) : -1;
  return at < 0 ? sent : sent.filter((_l, n) => n !== at);
};

export const createLive =
  (i: LiveInput): ((e: Stamped) => void) =>
  (e) => {
    i.reduce.screen(e);
    i.reduce.tree(e);
    i.reduce.watched(e);
    if (e.type === 'turn.started') i.setExtra((x) => ({ ...x, turnStartedAt: e.at, sent: begun(x.sent, e) }));
    const mark = markOf(e);
    if (mark !== null) i.bell.turn(mark);
    if (mark === 'end') i.bell.turn('prompt');
    if (i.reader && needsEar(e)) i.bell.bell();
    if (e.type === 'pool.state') i.setExtra((x) => ({ ...x, pool: { ...x.pool, [e.adapter]: e.state } }));
    if (e.type === 'worker.screen') i.setExtra((x) => ({ ...x, screenTicks: { ...x.screenTicks, [e.workerId]: (x.screenTicks[e.workerId] ?? 0) + 1 } }));
    if (WAITS.has(e.type)) i.setExtra((x) => waitingAfter(x, e));
    if (!i.focused.current) {
      noticeOf(e, i.bell);
      i.away(e);
    }
  };

/** The folder briefy was started in, as a sidebar row. The name is the folder's, which is what the daemon calls
 *  it too; the branch and the counts arrive with the fetch a moment later and replace this row where it stands.
 *
 *  `git: 'unknown'` is the client saying **it has not been told yet**, and the row's second line stays empty
 *  until it is. An empty branch would draw `no git` of every repo briefy is started in, for the moment before
 *  `repos.list` answers. It is the one value of this field the wire never carries: only a client can be uninformed. */
const hereRow = (folder: string): Extra['repos'][number] => ({ repo: folder, name: basename(folder), attached: true, tasks: 0, counts: {}, branch: '', parent: '', git: 'unknown' });

/** …**before the daemon has answered with the list** (§4.4). `repo.attach` has already registered it, but the
 *  list of repos is a fetch, and the first frame used to draw a `repos` heading over nothing at all. */
export const hereRepo = (repo: string): Extra['repos'] => (repo === '' ? [] : [hereRow(repo)]);
