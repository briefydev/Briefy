// The status line (P2), **facts only** (UI slice 6a, design 286): the dial you are on, what the selected task is doing
// and for how long, the clock, how much of the window has gone, who served the turn, and what it has spent. The keys
// are not on it: they are in the one `?` overlay, read off the key table (`keys.ts BINDINGS`), for the surface you are
// on. The row used to say `(shift+tab to cycle)`, `enter to open the card`, `d for the diff · m to merge`,
// `? for shortcuts` — prose about keys, standing on every frame, that the owner's design took off it.
//
// This module is the **one owner** of those words and numbers (R7). `screens/cockpit-bar.ts` only draws what
// this returns and decides what to shed when the row is short; nothing else recomputes a number that is here.
//
// What stays on the right of it is news, not a key strip and never a chord: a card that waits for you elsewhere, a room
// whose CLI is not signed in, a `!` line or a rule as it is typed. **One key is the exception** (the owner, 2026-11-28,
// amending slice 6a): while a CLI you drive, or a worker's terminal you attached to, holds the keys, the hint says the
// key that gives them back — the one `keys.json` binds to leave, never a spelling of its own. A new user in a CLI had
// nothing on screen that said how to get out. Every other key stays the `?` overlay's.
import { asYouWord } from '../providers/two-sessions.js';
import { adapterSaid, ON_KEY, ON_KEY_BAR, onKey } from '../core/on-key.js';
import { lastWorkerOf, taskSpend, type Tree, type WorkerNode } from './tree.js';
import { modelOf } from './worker-model.js';
import { DIAL_MARK, type Profile } from '../harness/modes.js';
import { ownDial } from '../core/profile.js';
import type { Extra } from './live.js';
import { kOf, moneyOf, spanWords, usd } from './paint/units.js';
import { movingSpan } from './paint/moving.js';
import type { Cell } from './paint/model.js';
import { CLOSED_ROW, PARKED_ROW, resumeLift, RESUMING_ROW, roomHead, SIGNED_OUT_ROW, taskWord } from '../core/words.js';
import { QUEUED } from '../core/limits.js';
import type { FrontListResult } from '../core/rpc.js';
import { forWord } from '../core/schema.js';
import { momentOf, type LiveInput } from './screens/live.js';
import type { Screen } from './state.js';
import { offlineCandidate } from '../providers/offline.js';
import { tightest, WHOLE, type Meter } from '../core/meter.js';
import { contextPercent, fillOf, levelOf, limitName, resetWords, sharePercent, workerFill, type Fill, type Level } from './usage.js';
import { allowanceFor, chatHeard, hasPlan, withHeard, limitsDue, nativeConnection, workerPayment, type Payment } from './usage-readings.js';
import { ctrlOf, KEY } from './keys.js';
import { LEAVE } from './keymap-config.js';
import { pillWords, type UpdateShown } from '../core/update-check.js';

/** The front a machine with no model falls back to (`providers/offline.ts`): named by its own words on the bar. */
const OFFLINE = offlineCandidate();
/** The same fallback in the dry run, which runs on it by design: there `no model` read as a fault (task row 108). */
const DRY_RUN = 'dry run';

/** The hints that are also *words* — the pointer runs them, so the bar hands each a span (E35's rule). `leave`: what the
 *  leave chord does (task row 64, `leave-toggle.ts`) — opens the card that asks, signs the room in; `attach`: the bar's
 *  attach word, which `pointing.ts` still runs, though no hint here names it any more (slice 6a). */
export type HintItem = 'attach' | 'leave';

export type StatusLine = {
  /** The dial you are on: `▸ auto-edits` — the key that cycles it is the `?` overlay's. Absent while you hold a terminal's
   *  keys: its CLI keeps its own modes, so a Briefy dial there said a thing that was not so (2026-10-01). */
  readonly dial?: { readonly mark: string; readonly word: string; /** The key that turns it, said after its word (the design, 2026-10-22): `shift+tab`. */ readonly key?: string };
  /** The selected worker's state, how long it has been in it, and what it is burning or held by — or, with nothing
   *  selected, where you are: the repo you are attached to (`head`) and its branch, a word of its own so the bar
   *  can ink it (the owner, 2026-09-24: "branch name should be green"). */
  readonly subject: { readonly head: string; readonly branch: string; readonly duration: string; readonly next: string; /** That duration as a running clock, drawn again between frames while the worker runs (`paint/moving.ts`); absent where it stands still. */ readonly clock?: Cell };
  /** The context gauge: the share of the window that is gone, and the two counts it is made of — each only where
   *  the vendor said it (the owner, 2026-09-24: "check if all data are real"). No window: `share` is null and the
   *  bar shows the count alone. No count either: `used` is empty and the bar shows no gauge at all. */
  readonly ctx: Fill;
  /** Who served the last turn — the model the vendor named, else the adapter that ran it. */
  readonly model: string;
  /** On your API key (task row 109): the word said after the model, given up before the model itself — '' on a plan. */
  readonly billed?: string;
  /** The fullest window of the plan this runs on, `5-hour 62%`, with its reset once it is three quarters used, in the ink
   *  of how near: absent on a key or a local model, and where no share was reported. */
  readonly limit?: { readonly text: string; readonly level: Level };
  /** The chat's: what was billed in the last 24 hours against its ceiling, `24h $2.52/$20`. Absent until it is known. */
  readonly day?: { readonly text: string; readonly level: Level };
  /** Whether a click on the gauge opens the card of what the agent has left (task row 115): there is something on it. */
  readonly usage?: boolean;
  /** Dollars where the vendor reported them, and empty where it did not: the tokens are already on this row,
   *  and one number written twice is worse than one number written once (§12). */
  readonly spend: string;
  /** At most one hint, and never a key — news that waits for you (`waits`), which the bar gives up last, not first; `last`:
   *  the line being typed, which it gives up last too. `short`: the same in fewer words, for a bar too narrow for `text` —
   *  one such hint is never given up whole (`cockpit-bar.ts kept`). */
  readonly hint: { readonly item: HintItem | null; readonly text: string; readonly short?: string; /** What it says in turn, with the rest of the bar back, where the text does not fit. */ readonly fewer?: readonly string[]; readonly waits?: true; readonly last?: true; /** The card it names. */ readonly card?: string; /** Shell mode's, in its ink (row 85). */ readonly shell?: true };
  /** The crew at a glance (the design, 2026-10-22): how many work and how many wait on you — the sidebar's own counts
   *  (`sidebar-crew.ts crewCounts`), set by the frame that counted them. Absent, or both nought, the bar says none. */
  readonly crew?: { readonly working: number; readonly asking: number };
  /** Where this copy's update stands (`core/update-check.ts`): the pill at the row's right end, which runs `/update`. */
  readonly update?: UpdateShown;
};

export type StatusInput = {
  /** Where this copy's update stands (`ui/live.ts Extra.update`): the pill, null or absent for none. */
  readonly update?: UpdateShown | null;
  readonly profile: Profile;
  /** The last 24 hours' billed money and its ceiling, where the daemon has said it. */
  readonly day?: Extra['day'];
  /** The dial reads full-auto and it is not switched on here (`shadow.ts`): it merges nothing itself. */
  readonly shadowed?: boolean;
  /** The position was last moved from another client, so a turn that ran as you reads `ownDial`'s. */
  readonly elsewhere?: true | undefined;
  readonly live: LiveInput;
  readonly screen: Screen;
  readonly fronts: FrontListResult | null;
  /** The attached repo's branch, for the nothing-selected line. Empty until the daemon has answered with it. */
  readonly branch: string;
  /** The worker the focused pane is on — the one `ctrl+a a` would attach to — or null. */
  readonly subject: string | null;
  /** The keys are that worker's right now, so the hint is the way back out. */
  readonly attached: boolean;
  /** Its terminal holds them (`breakpoint.ts holdingKeys`), not only your lines: no dial on the bar. */
  readonly held?: boolean;
  /** Who asks, where a card waits for you and is not drawn here (`card-home.ts cardAsks`): `#N`. Over a terminal
   *  whose keys you hold it is said only at a breakpoint (`breakpoint.ts`). Absent is none to say. */
  readonly asks?: string | undefined;
  /** That card's id. */
  readonly asksCard?: string | undefined;
  /** The daemon's socket is gone and the client is opening it again (T36): the row says that before anything. */
  readonly gone: boolean;
  /** Gone because you stopped it (`engine/stopped.ts`): the row says that — reconnecting would be untrue. */
  readonly stopped?: boolean;
  /** The daemon still runs and has answered nothing for a while (`client.ts onBusy`): the row says so, never gone. */
  readonly daemonBusy?: boolean;
  /** The room you hold shows its CLI's own login screen (sign in on the fly, `tree.ts signedOutRoom`): the bar says so;
   *  the sign-in every room uses is the `?` overlay's key. */
  readonly signedOut?: boolean;
  /** The letter the leave chord is bound to (`keys.json`, `ui.leave`); absent, the default (`keymap-config.ts LEAVE`). */
  readonly leave?: string | undefined;
  /** A `!` line is typed in the composer (`card-model.ts typingShell`, task row 85): the hint says it runs as you. */
  readonly shell?: boolean;
  /** This session is in the dry run (`ui.tour`, task row 54): its front is the machine's fallback, named `dry run`. */
  readonly tour?: boolean;
};

/** What the bar says while the socket is gone (T36 row 2): in the place of the state, because there is no state
 *  to read — the screen is the last one the daemon drew, and every word about a worker on it is that old. */
export const GONE = 'Lost the background service · reconnecting';
/** A stop you asked for (`briefy stop`): the fact, as the row says facts; the key is on its card (`engine/stopped.ts`). */
const WAS_STOPPED = 'Briefy was stopped — it starts again only when you say so on its card';
/** …and while the daemon still runs but answers nothing: alive, so the screen waits on it for a while (`CLIENT.busyMs`). */
export const BUSY = 'Briefy is busy — waiting for it to answer';

/** A worker's state in the bar's words. `waiting` is a worker that has asked you something, and the bar says so
 *  as a sentence rather than as a state name. **`rotated` is gone from this table** (P5): the tree wears it on
 *  the worker that was left behind, so `rotated: 'working'` said a retired session was live. The bar names the
 *  task's *last* worker (`lastWorkerOf`), which is never the retired one, so nothing on this row moves — the
 *  entry was wrong rather than load-bearing, and a word that is wrong is not kept for being unreachable. */
const WORD: Readonly<Record<string, string>> = {
  working: 'working',
  stopping: 'stopping',
  running: 'working',
  waiting: 'waiting on you',
  // A room's own readings (rooms task row 4): its row stays `running` while your CLI is open, whatever it is doing.
  'your turn': 'your turn',
  'needs you': 'needs you',
  // Its CLI ended, by your hand or a death it did not come back from (2026-10-01): no clock, one key back in.
  closed: CLOSED_ROW,
  // P15: one row, the same card, and no process behind it — the answer still reaches it, on the same session.
  parked: PARKED_ROW,
  resuming: RESUMING_ROW,
  queued: 'queued',
  // The drive's row 3: a restart's pause reached the bar as its worker's `done`, and the one command that
  // carries the task on was on no surface at all.
  paused: 'paused',
  done: 'done',
  merged: 'merged',
  failed: 'failed',
  stopped: 'stopped',
};

/** The states whose row is still moving, and so still has an elapsed worth reading. A worker that was told to
 *  stop is still burning until it reaches its checkpoint, so it keeps its clock. */
const RUNNING: ReadonlySet<string> = new Set(['working', 'stopping', 'running', 'resuming']);

/** The states past which a stop is **over** and the outcome is what the row says, not the ask. This falls back to
 *  the *task's* state where there is no worker yet, so it carries `merged`, which no worker state has — the
 *  sidebar's own `STOPPED` is over worker states alone and is deliberately the shorter list. */
const SETTLED: ReadonlySet<string> = new Set(['done', 'failed', 'stopped', 'merged', 'paused']);

/** The worker's state as the bar says it. **A card pending for its task makes it `waiting`** whatever the tree
 *  says — the tree still reads `working` while the worker sits on a question, and `live.waiting` is the one
 *  reading of "which rows are blocked on you" that the sidebar draws from too (R7). */
/** A room's own head words (`core/words.ts roomHead`), as the bar says them. */
const ROOM_WORDS: Readonly<Record<string, string>> = { idle: 'your turn', 'needs you': 'needs you', [CLOSED_ROW]: CLOSED_ROW, [RESUMING_ROW]: RESUMING_ROW, [SIGNED_OUT_ROW]: SIGNED_OUT_ROW };

/** A room's word, where the selected task is a room: its own head word off its row — at rest is your turn, a question
 *  of its own needs you, a CLI that ended is closed — never the row's `running`, which said `working` over a CLI at
 *  its prompt (seen live 2026-09-30) and over one that was gone (2026-10-01). Working keeps the worker's word. */
const roomWordOf = (t: Tree['tasks'][string] | undefined): string | null =>
  t?.room !== true || t.state !== 'running' ? null : (ROOM_WORDS[roomHead(t.lastAction)] ?? (t.tab === 'starting' || t.tab === 'installing' ? 'starting' : null));

/** The task's own word outranks its worker's for these: what happened to the task after its worker finished. */
const TASK_WORD: ReadonlySet<string> = new Set(['paused', 'stopped', 'closed', 'merged']);

const wordOf = (i: StatusInput, w: WorkerNode | null): string => {
  if (i.subject === null) return '';
  const task = taskWord(i.live.tree.tasks[i.subject]);
  // **A pause outranks its worker** (the drive's row 3). The worker a restart found is `done` with the task —
  // it died with the daemon — and the task is not done: it waits for a `/resume` nobody was ever told about.
  // The task's own word is the only true one here, and a stop asked for before the pause is over with it,
  // which is why `paused` is in `SETTLED` — a client open when the daemon died still holds the ask.
  // …and so does a kill you made (T66 row 2): the worker is `failed`, the row says `stopped`. …and a merge (task row
  // 54): the worker is `done` for ever, and the bar went on offering `m to merge` over a branch already merged.
  const state = TASK_WORD.has(task) ? task : (w?.state ?? task);
  // A stop you asked for outranks the card it was sitting on — the same reading the sidebar draws, off the same
  // set (R7). `/kill` only asks, so this is the word for the interval the row used to spend saying `working`.
  if (i.live.stopping.has(i.subject) && !SETTLED.has(state)) return 'stopping';
  if (i.live.waiting.has(i.subject)) return heldWord(w, 'waiting');
  return roomWordOf(i.live.tree.tasks[i.subject]) ?? heldWord(w, state);
};

/** A parked worker waits on the same card with no process behind it, and says so; one on its way back says that
 *  (P15). Anything else keeps the word it had. */
const heldWord = (w: WorkerNode | null, otherwise: string): string => {
  if (w === null || w.held === '') return otherwise;
  return otherwise === 'waiting' || w.held === 'resuming' ? w.held : otherwise;
};

/** What a running worker is burning: its own turn tokens, not its context — the context is on the right, and
 *  the two are different numbers. */
const burnedOf = (w: WorkerNode | null): string => {
  const burned = w === null ? 0 : w.tokens.input + w.tokens.output;
  // A turn's tokens are booked when it ends: until then the row said `0k tokens` beside a context of 22k (2026-11-27).
  return burned <= 0 ? '' : `${kOf(burned)} tokens`;
};


/** What a queued task is held by, after the word the head already says (P14): a two-core box's second task read
 *  `#2 queued` and nothing else, so a machine holding one worker looked like Briefy doing nothing. The reason is the
 *  row's own, as the daemon wrote it (`core/limits.ts queuedLine`) — a quota wait or a warming line whole. */
const heldBy = (lastAction: string): string => (lastAction.startsWith(QUEUED) ? lastAction.slice(QUEUED.length) : lastAction);

/** What a running row is burning — none said for a room: its CLI counts its own tokens where Briefy cannot see them,
 *  and `0k tokens` there was noise. */
const runningNext = (i: StatusInput, w: WorkerNode | null): string => (i.subject !== null && i.live.tree.tasks[i.subject]?.room === true ? '' : burnedOf(w));

/** The fact after the state: what a running row burns, what a queued one is held by, the line that lifts a paused one —
 *  and nothing after any other. The key a finished or asking row offers next was said here (`enter to open the card`,
 *  `d for the diff · m to merge`); it is the `?` overlay's now (slice 6a, design 286), and the state word is the fact.
 *  A pause's `/resume 12` is no key: it is half of the pause itself, the line every other surface says with it (E137),
 *  and task 325 took it off the bar with the keys — and it is the line that does carry it on (`words.ts resumeLift`). */
const nextOf = (i: StatusInput, w: WorkerNode | null, state: string): string => {
  if (RUNNING.has(state)) return runningNext(i, w);
  if (i.subject === null) return '';
  if (state === 'paused') return resumeLift(i.subject);
  return state === 'queued' ? heldBy(i.live.tree.tasks[i.subject]?.lastAction ?? '') : '';
};

const subjectOf = (i: StatusInput, w: WorkerNode | null): StatusLine['subject'] => {
  if (i.gone) return { head: i.stopped === true ? WAS_STOPPED : GONE, branch: '', duration: '', next: '' };
  if (i.daemonBusy === true) return { head: BUSY, branch: '', duration: '', next: '' };
  // Where you are, with nothing selected: the repo this session is attached to and the branch it is on — which is
  // what the reference's own status line leads with.
  if (i.subject === null) return { head: i.live.repo, branch: i.branch, duration: '', next: '' };
  const state = wordOf(i, w);
  const task = i.live.tree.tasks[i.subject];
  const running = RUNNING.has(state);
  return {
    head: `#${i.subject} ${WORD[state] ?? state}`.trimEnd(),
    branch: '',
    duration: running ? spanWords(task, i.live.now) : '',
    next: nextOf(i, w, state),
    // The bar's ink is the bar's to give (`cockpit-bar.ts`); the clock is the span's, running between frames.
    ...(running ? { clock: movingSpan('t3', task, momentOf(i.live)) } : {}),
  };
};

/** Who is answering you: the front's own mark, and the model the vendor said served its last turn — else the short
 *  name it was picked by, else its id's own name. */
const frontName = (i: Pick<StatusInput, 'screen' | 'fronts' | 'tour'>): string => {
  const chosen = i.fronts?.fronts.find((f) => f.id === i.screen.candidate);
  const name = i.screen.served ?? (chosen === undefined || chosen.short === '' ? null : chosen.short);
  if (name === null) return idName(i);
  return `${chosen === undefined || chosen.mark === '' ? '' : `${chosen.mark} `}${name}`;
};

/** On your API key the bar says so (task row 109): the same model on your plan would read the same otherwise. The front's
 *  candidate rides one when the list says so; a worker, when its adapter is Briefy's own over a key. */
const billedOf = (i: StatusInput, w: WorkerNode | null): string => {
  const keyed = w === null ? i.fronts?.fronts.find((f) => f.id === i.screen.candidate)?.quota === 'api' : onKey(w.adapter);
  return keyed ? ON_KEY_BAR : '';
};

/** A front nothing named, by its id: the id's tail — but the machine's own fallback, which is in no list, by its own
 *  words, `no model`, never `no-model` (task row 107), and `dry run` in the dry run, which runs on it by design. */
const idName = (i: Pick<StatusInput, 'screen' | 'tour'>): string => {
  const id = i.screen.candidate;
  if (id !== OFFLINE.id) return id.split(':').at(-1) ?? id;
  return i.tour === true ? DRY_RUN : OFFLINE.short;
};

/** The right side: the selected worker's window, or the front's own with nothing selected. A worker's count is 0
 *  until its first request says otherwise, and a path that never says one stays 0 — read as not said. */
const gaugeOf = (i: StatusInput, w: WorkerNode | null): Pick<StatusLine, 'ctx' | 'model' | 'billed' | 'spend' | 'day' | 'limit' | 'usage'> => {
  // The window is the selected worker's; the money is the **task's** (row 6). The bar read `#4 working · $0.24`
  // over a task that had spent `$1.03`, because it took the price off the same node it takes the gauge off.
  const spend = i.subject === null ? '' : moneyOf(taskSpend(i.live.tree, i.subject));
  const ctx = w === null ? fillOf(i.screen.held ?? 0, i.screen.window ?? 0) : workerFill(w);
  return { ctx, model: w === null ? frontName(i) : workerModel(w), billed: billedOf(i, w), spend, ...dayOf(i), ...usageOf(ctx, w, i) };
};

/** What the card of what the agent has left has to say (task row 115): the plan's word for the bar, and whether there is
 *  a card at all — for any worker, whatever its CLI says (one that says nothing has its card say so), and for the chat
 *  where its gauge has something to read. */
const usageOf = (ctx: StatusLine['ctx'], w: WorkerNode | null, i: StatusInput): Pick<StatusLine, 'limit' | 'usage'> => {
  const meter = allowanceOf(i, w);
  const limit = meter === undefined || !hasPlan(w === null ? chatPayment(i) : workerPayment(w)) ? null : limitOf(meter, i.live.now);
  const frontKnown = i.fronts?.fronts.some((f) => f.id === i.screen.candidate) === true;
  return { ...(limit === null ? {} : { limit }), usage: w !== null || ctx.used !== '' || meter !== undefined || frontKnown };
};

const chatPayment = (i: StatusInput): Payment => i.fronts?.fronts.find((f) => f.id === i.screen.candidate)?.quota ?? 'unknown';

const DAY = '24h ';
const WHOLE_DOLLARS = /\.00$/u;
/** A task's bar says the task's own money instead. */
const dayOf = (i: StatusInput): Pick<StatusLine, 'day'> => {
  const spent = i.day?.spentUsd ?? null;
  if (i.subject !== null || i.day === undefined || i.day === null || spent === null) return {};
  return { day: { text: `${DAY}${usd(spent)}/${usd(i.day.ceilingUsd).replace(WHOLE_DOLLARS, '')}`, level: levelOf((spent / i.day.ceilingUsd) * WHOLE) } };
};

const allowanceOf = (i: StatusInput, w: WorkerNode | null): Meter | undefined => {
  const adapter = i.fronts?.fronts.find((f) => f.id === i.screen.candidate)?.allowanceAdapter;
  const native = (i.subject === null || w !== null) && nativeConnection(w, i.screen.candidate);
  return withHeard(allowanceFor(i.live.tree, w, adapter, native ? i.fronts?.nativeUsage : undefined), i.subject === null ? chatHeard(i.fronts, i.screen.candidate) : []);
};

/** The window nearest its end, and when it resets once it is three quarters gone (`usage.ts levelOf`). */
const limitOf = (m: Meter, now: number): NonNullable<StatusLine['limit']> | null => {
  limitsDue(m, now);
  const l = tightest(m, now);
  if (l === null) return null;
  const level = levelOf(l.used), name = l.name ?? limitName(l.minutes);
  const share = l.used >= WHOLE ? `${name} reached` : `${name.replace(' limit', '')} ${sharePercent(l.used)}`;
  return { text: level === 'ok' ? share : `${share} · ${resetWords(l.resets, now)}`, level };
};

const NO_HINT: StatusLine['hint'] = { item: null, text: '' };

/** At most one hint, and a key only for the way out of a terminal you hold (slice 6a, amended by the owner 2026-11-28):
 *  `? for shortcuts`, `ctrl+a a to attach` and the key that answers a card were said on every frame, and are the `?`
 *  overlay's. First of all, a card that waits for you and is not drawn here: `#N asks` (`card-home.ts`) — then a room you
 *  hold whose CLI shows its login screen: `not signed in` — then, while a terminal holds the keys, the key that gives them
 *  back (`leaveHint`). A click on any of them runs what the leave chord runs (R7). */
const hintOf = (i: StatusInput): StatusLine['hint'] => {
  const asks = i.asks ?? '';
  if (asks !== '') return { item: 'leave', text: `${asks} asks`, waits: true, ...(i.asksCard === undefined ? {} : { card: i.asksCard }) };
  if (i.attached) return i.signedOut === true ? { item: 'leave', text: SIGNED_OUT_ROW, waits: true } : i.held === true ? leaveHint(i) : NO_HINT;
  return typedHint(i) ?? NO_HINT;
};

/** **The way back from a terminal you hold**, in the bound key's own spelling: in a CLI you drive it opens Briefy's line
 *  over it, on a worker's terminal it hands the keys back (`leave-toggle.ts`). Kept to the last as the bar narrows
 *  (`cockpit-bar.ts WAITING_LADDER`): given up first, it was on no bar of the usual layout — about 80 cells beside the
 *  sidebar and the board, filled by the gauge and a long model name (the third walk). Its short form is the key alone. */
const leaveHint = (i: StatusInput): StatusLine['hint'] => {
  const key = ctrlOf(i.leave ?? LEAVE), back = `${key} to Briefy`;
  const [text, ...fewer] = [...tabSaid(i).map((note) => `${note} · ${back}`), back];
  return { item: 'leave', text, short: key, last: true, ...(fewer.length === 0 ? {} : { fewer }) };
};

/** What the tab whose keys you hold waits for or lacks, in words and in fewer; none for a note this build does not know. */
const tabSaid = (i: StatusInput): readonly string[] => {
  if (i.subject === null) return [];
  const tab = i.live.tree.tasks[i.subject]?.tab;
  if (tab === undefined) return [];
  const id = lastWorkerOf(i.live.tree, i.subject)?.adapter, cli = i.fronts?.workers?.find((w) => w.id === id)?.name ?? 'The CLI';
  return forWord<readonly string[]>({
    starting: [`${cli} is starting`, 'starting'],
    installing: [`${cli} installs first, can take minutes`, 'installs first, can take minutes', 'installing'],
    'hook-off': ['Briefy’s hook is off', 'hook off'],
  }, tab, []);
};

/** What the line being typed is, said while it is typed: a `!` line runs as you. */
const typedHint = (i: StatusInput): StatusLine['hint'] | null => (i.shell === true ? SHELL_HINT : null);

/** **Shell mode, in words** (task row 85; the owner: "! for shell mode … in our own way"): what a `!` line does — it
 *  runs on this machine, as you, and no model is in it. Not a key to press, so nothing to click; kept to the last as
 *  the bar narrows, because over a pink composer it is the sentence that says why. */
const SHELL_HINT: StatusLine['hint'] = { item: null, text: '! shell · runs on this machine, as you', short: '! shell', last: true, shell: true };

/** A worker's model as the bar says it: its effort beside it where one is known — `gpt-5.6-terra medium`, as the CLI's
 *  own status line says it — and its adapter where no model is known yet. */
const workerModel = (w: WorkerNode): string => (w.model === '' ? adapterSaid(w.adapter) : [modelOf(w), w.effort ?? ''].filter((t) => t !== '').join(' '));

/** **The dial as it acts** (`shadow.ts inForce`): full-auto on the dial and not switched on merges nothing itself, so its
 *  mark is the one that says you merge and its word says why (2026-10-28: the bar read `▸▸ full-auto` for hours while every
 *  finished goal waited for a /merge). */
export const SHADOW_WORD = 'full-auto · not on';
const dialOf = (i: StatusInput): NonNullable<StatusLine['dial']> => {
  const own = i.screen.launch === 'yours', read = own ? ownDial(i.profile, { here: i.elsewhere !== true }) : i.profile;
  if (read === 'full-auto' && i.shadowed === true) return { mark: DIAL_MARK['auto-edits'], word: SHADOW_WORD, key: KEY.cycle };
  return { mark: DIAL_MARK[read], word: own ? asYouWord(read, { asks: nativeConnection(null, i.screen.candidate) || i.screen.candidate.startsWith('acp:') }) : read, key: KEY.cycle };
};

export const statusOf = (i: StatusInput): StatusLine => {
  const worker = i.subject === null ? null : lastWorkerOf(i.live.tree, i.subject);
  return {
    ...(i.held === true ? {} : { dial: dialOf(i) }),
    subject: subjectOf(i, worker),
    ...gaugeOf(i, worker),
    hint: hintOf(i),
    ...(i.update === undefined || i.update === null ? {} : { update: i.update }),
  };
};

/** The gauge in words, only as far as the vendor said it. */
const contextSaid = (ctx: StatusLine['ctx']): string => (ctx.share !== null ? `context ${contextPercent(ctx.share)} full, window ${ctx.window}` : ctx.used === '' ? '' : `context ${ctx.used}`);

/** The same line as one sentence, for the reader (E62). It draws no bar — it has no columns to shed into — so
 *  it says every part, from the same parts, and cannot come to disagree with the row sighted people read. */
export const statusSaid = (s: StatusLine): string =>
  [s.dial === undefined ? '' : `${s.dial.word} mode`, [[s.subject.head, s.subject.branch].filter((t) => t !== '').join(' · '), s.subject.duration, s.subject.next].filter((t) => t !== '').join(' '), s.limit?.text ?? '', s.day === undefined ? '' : `${s.day.text.slice(DAY.length)} in 24 hours`, contextSaid(s.ctx), s.billed === undefined || s.billed === '' ? s.model : `${s.model} on your ${ON_KEY}`, s.spend, s.update === undefined ? '' : pillWords(s.update)]
    .filter((t) => t !== '')
    .join(', ');

