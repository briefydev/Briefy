// A worker's own screens from the daemon's stream (§4a S7, S8): every tool call the worker made, timestamped,
// its prose as notes, the declared check's verdicts as checks — reduced from the bus, never scraped from a
// pane. The structured stream is the default because it is the only one that carries stable ids and costs.
//
// It used to build S8's view model too — the attached screen. **Attached is not a screen** any more (§3): the
// work pane already is the worker's terminal, and taking its keys changes who the bytes go to and nothing else.
import { adapterSaid } from '../../core/on-key.js';
import type { Stamped, TestRun } from '../../core/events.js';
import { TIMELINE_EVENTS } from '../../core/rpc.js';
import { WORKER } from '../../core/budgets.js';
import { isReport } from '../../workers/describe.js';
import type { CommandAction } from '../../providers/command-actions.js';
import { joinSaid } from '../../core/sentences.js';
import { taskWord, TIMED_OUT } from '../../core/words.js';
import type { Edit, LineAt } from './edit-diff.js';
import { called } from './worker-calls.js';
import { streamed, without, type WorkerCalling, type WorkerOutput } from './worker-streamed.js';
import { planningAfter, readyAfter, readyOf, type PlanningGoals, type ReadyGoal, type ReadyGoals } from './planning-goals.js';
import type { Ink } from '../paint/model.js';
import { contextShare, lastWorkerOf, taskSpend, type Tree, type WorkerNode } from '../tree.js';
import type { Fact } from './chat.js';
import type { Stream } from './worker.js';
import { startsOf, type Starts } from './start-watch.js';
import { levelsOf, nameOf } from './live.js';
import { clock, clockRunning, kOf, spanOf, spendOf } from '../paint/units.js';
import type { Picture } from '../images.js';
import type { ImageProtocol } from '../paint/image.js';
import type { Report } from '../../workers/report.js';
import { deliveryNote, reportChunk, reportSeen, withDelivery } from './worker-report.js';
import { rethought, thoughtAfter, type Thoughts } from './worker-thinking.js';
import { callsOf, legOf, type Ended } from './worker-rows.js';
import { planned, type PlanItem, type Plans } from '../../core/worker-plan.js';
import { verificationAfter, type Verifications } from '../verification.js';
import { madeHeld, type MadeHeld } from '../../core/made.js';

/** One thing the worker did, as the timeline shows it. `id` is the call's own tool-use id where the adapter
 *  carries one, so what came back can find it later; `gave` is that answer's one line (P1). */
export type Seen = { readonly report?: Report; readonly at: number; readonly verb: string; readonly subject: string; /** How long it took, where the row is a stretch of thought (`worker-thinking.ts`). */ readonly thought?: number; readonly command?: string; /** Each part of a Codex command as the CLI read it (`worker-calls.ts`): the row says those parts. */ readonly actions?: readonly CommandAction[]; readonly fact: Fact; readonly ink?: Ink; readonly id?: string; readonly gave?: { readonly tail: string; readonly ok: boolean; /** When it came back, and its last lines (T18 row 2): the duration on the row, the block under a command. */ readonly at: number; readonly lines: readonly string[]; /** The test run its whole output was (design 286 slice 9). */ readonly tests?: TestRun; /** Where an edit's first changed line is (the CLI's own patch): its hunk's line numbers. */ readonly start?: LineAt }; /** The change, where the call was an edit (Phase 2, #1). */ readonly edit?: Edit; /** The sub-agent's own call this one was made inside (T18 row 2): drawn nested under it. */ readonly parent?: string; /** Its input said `run_in_background` (design 286 slice 10), or its launch answer said the CLI sent it there (S136): the row wears `⇣`, and its first answer is its launch. */ readonly background?: true; /** When that launch came back: the call runs on until its second answer, its end. */ readonly launched?: number; /** A leg's checkpoint (S265): what it did last and the step it hands on, for the pane's hand-over line, and its steps as the plan the next leg starts from. */ readonly handover?: { readonly done: string; readonly next: string; readonly items?: readonly PlanItem[] }; /** It gave back a picture (T18 row 9): its own row, never folded into a run of looking. */ readonly pictured?: true; /** Vendor output Briefy does not model, and how many came of its kind in a row. */ readonly plain?: { readonly kind: string; readonly times: number } };

/** What the client keeps per task beyond the tree: the timeline, the constraints in force, and how many tripped. */
export type Watched = {
  /** The verifier's recorded checks, retained on live events and attach replay for the Checks pane. */
  readonly verification?: Verifications;
  /** Each task's record of what it made (`core/made.ts madeHeld`): what its board row and the take's offer say. */
  readonly made?: MadeHeld;
  /** Events reads sent for this attachment, until their complete answer lands. */
  readonly checksPending?: Readonly<Record<string, true>>;
  readonly reportChunks?: Readonly<Record<string, { readonly taskId: string; readonly at: number; readonly text: string }>>;
  readonly calls: Readonly<Record<string, readonly Seen[]>>;
  readonly constraints: Readonly<Record<string, readonly string[]>>;
  readonly tripped: Readonly<Record<string, number>>;
  /** The tasks that have been told to stop (P5). `/kill` only **asks**: `stopNow` interrupts a live worker and
   *  the worker stops at its next checkpoint, so between the ask and the outcome there is a row that is neither
   *  working nor stopped. This is the client's one record of which rows those are, and the sidebar and the bar
   *  both read it rather than each keeping their own (R7). It is **not** dropped when the outcome arrives: a row
   *  that stopped because it was asked to leaves the crew, and it can only know that because the ask is still
   *  remembered here. It *is* dropped when a new worker takes the task on — `/resume` after a `/kill` — because
   *  nobody has asked that one to stop. The supervisor's own kill is the same fact and lands in the same set. */
  readonly stopping: ReadonlySet<string>;
  /** How many rows `kept` has dropped off the top of each timeline, ever: what a headless worker's pane is
   *  anchored against once its timeline is at the cap. The row count stops moving there — a call arrives at
   *  the bottom and one leaves the top — so a pane scrolled back drifted two rows a call and the anchor added
   *  nothing (measured 2026-09-16: held `167 lines`, ten calls later `177 lines`). The same fact a terminal
   *  keeps as `retired` (§8), and `paneRowsOf` reads the two the same way. */
  readonly retired: Readonly<Record<string, number>>;
  /** The pictures calls gave back (T18 row 9), by task and then by call: the last few per task, so a worker
   *  that reads screenshot after screenshot never holds more than `PICTURES_KEPT` PNGs on this client. */
  readonly images: Readonly<Record<string, Readonly<Record<string, Picture>>>>;
  /** The tasks whose timeline was read back from the store (`withHistory`), each with the last `seq` that read
   *  held: an event at or under it is on the timeline already, so one still in the frame's batch when the read
   *  landed is not drawn twice. Absent for a task this client has only watched live. */
  readonly through?: Readonly<Record<string, number>>;
  /** What each task's check last said, green or red (`checked`): a run is a row only where it turns that. */
  readonly checked?: Readonly<Record<string, boolean>>;
  /** Each task's start, step by step (S205, `start-watch.ts`): what its pane draws before the worker's first call. */
  readonly starts?: Starts;
  /** The words each task's worker is writing and has not said yet (`worker.delta`), until a `worker.text` says them:
   *  drawn under the timeline and never part of it, so its rows are still laid out once per sentence. */
  readonly writing?: Readonly<Record<string, { readonly at: number; readonly text: string }>>;
  /** Each task's stretch of thought open now (`worker.thinking`): the status row's word while it is, one row once it ends. */
  readonly thinking?: Thoughts;
  /** **The call each task's worker is writing** (`worker.calling`, the owner, 2026-10-23): the live line's words and its
   *  lines from the call's first byte, until the call itself lands (`worker.tool`). `since`: its first byte; `at`: the
   *  latest word of it. */
  readonly calling?: Readonly<Record<string, WorkerCalling>>;
  /** Each task's running call's latest output (`worker.progress`): drawn under the call until its result says the whole. */
  readonly progress?: Readonly<Record<string, WorkerOutput>>;
  /** Each goal its planner is on (`planning-goals.ts`): the chat's live line under its ack and the board's row read it. */
  readonly goals?: PlanningGoals;
  /** Each goal done and waiting on your merge (`planning-goals.ts readyAfter`): the board's needs-you row reads it. */
  readonly ready?: ReadyGoals;
  /** **Each goal's owner words as last kept** (`goal.owner`): its filing words, plan-card feedback, settled conflicts and
   *  `/tell gN`, whole. The goal's row and its plan card show them (one fact, every surface); no store of the client's. */
  readonly owners?: Readonly<Record<string, string>>;
  /** Each task's plan (`worker-plan.ts`): its worker's own to-do list, or the last checkpoint's steps. */
  readonly plans?: Plans;
  /** The stretch of each task a pane has paged back to (`timeline-pages.ts`, g120's client half). Only the pane draws it:
   *  the timeline above goes on following the worker, so the live line and the sidebar still say what it is doing. */
  readonly pages?: Readonly<Record<string, Page>>;
  /** Tasks folded whole, uncut: `foldOf`'s own. */
  readonly whole?: Readonly<Record<string, true>>;
};

/** A stretch paged back to: where it starts in the whole timeline (`foldOf`), its calls held to the pane's cap, and the
 *  rows the anchor reads as gone above it (`cockpit-live.ts paneRowsOf`). */
type Page = { readonly from: number; readonly calls: readonly Seen[]; readonly retired: number };

export const emptyWatched: Watched = { calls: {}, constraints: {}, tripped: {}, stopping: new Set(), retired: {}, images: {} };
/** A room's watch as it opens: empty, but for the goals `status` says wait on your merge — the tail replayed over it
 *  then moves them as their news says (`readyAfter`). */
export const openedWatched = (ready: readonly ReadyGoal[] | undefined): Watched => (ready === undefined || ready.length === 0 ? emptyWatched : { ...emptyWatched, ready: readyOf(ready) });

/** How many pictures a task keeps on the client: enough to scroll back a few, never a screenshot per call. */
const PICTURES_KEPT = 4;

/** A picture on its call (T18 row 9): kept by the call's id, the oldest let go past the cap. */
const pictured = (w: Watched, e: Extract<Stamped, { type: 'worker.image' }>): Watched => {
  const had = Object.entries(w.images[e.taskId] ?? {});
  const kept = Object.fromEntries([...had.slice(Math.max(0, had.length + 1 - PICTURES_KEPT)), [e.id, { png: e.png, width: e.width, height: e.height }]]);
  const calls = w.calls[e.taskId];
  const marked = calls === undefined ? w.calls : { ...w.calls, [e.taskId]: calls.map((s): Seen => (s.id === e.id ? { ...s, pictured: true } : s)) };
  return { ...w, calls: marked, images: { ...w.images, [e.taskId]: kept } };
};

/** A worker's prose **as it wrote it** (the drive's row 8): its line breaks kept, its length kept. Flattened
 *  into one 48-column subject, a closing report read `⏺ ** I deliberately do **not** pin what remove…` — the one
 *  screen that says what a worker decided, unreadable. Runs of blank lines close up, because the pane already
 *  lays a blank row between blocks. The trailing boundary stays on the chunk so the next one concatenates onto
 *  it exactly (`core/sentences.ts`); the row that draws it is what trims the end. Reports are parsed separately
 *  before they reach prose (E38). */
export const noteOf = (text: string): string | null => {
  const said = text.replace(/\n[ \t\n]*\n/gu, '\n').trimStart();
  if (said.trim() === '') return null;
  return said;
};

/** What one thing costs on the pane: its row, the row its answer takes when one has come, and the blank row the
 *  pane lays under every block (`stream-pane.ts`, the reference CLI's rhythm) — so what `kept` retires off the top
 *  is what the pane stops drawing, and a pane scrolled back stays anchored on it (§8). */
const BLANK = 1;
/** A note is prose and takes a row per line of it (row 8) — the lines it was written with, not the lines it
 *  wraps to, because the budget is kept where no width is known and a paragraph's wrap is the pane's own. */
const linesOf = (text: string): number => text.trimEnd().split('\n').length;
const rowsOf = (s: Seen): number => (s.verb === '' ? linesOf(s.subject) : 1 + (s.gave === undefined || s.gave.tail === '' ? 0 : 1)) + BLANK;

/** The timeline held to **rows**, the same budget a worker's own terminal keeps above its screen
 *  (`WORKER.scrollbackRows`): it kept the last sixty *calls*, which is a pane whose scrollback ends a minute
 *  back however tall the terminal is, while the PTY path kept four hundred rows (the owner, 2026-09-14). Oldest
 *  first off the top, as a terminal retires them — and a note the cap cuts through loses only its top lines
 *  (`headCut`). */
const kept = (calls: readonly Seen[], o: { readonly whole?: boolean } = {}): { readonly calls: readonly Seen[]; /** The rows that left the top. */ readonly dropped: number } => {
  if (o.whole === true) return { calls, dropped: 0 };
  let rows = calls.reduce((n, s) => n + rowsOf(s), 0);
  let from = 0;
  let dropped = 0;
  while (rows > WORKER.scrollbackRows && from < calls.length) {
    const first = calls[from] ?? { at: 0, verb: '', subject: '', fact: { kind: 'none' } };
    const cut = headCut(first, rows - WORKER.scrollbackRows);
    if (cut !== null) return { calls: [cut, ...calls.slice(from + 1)], dropped: dropped + rows - WORKER.scrollbackRows };
    const gone = rowsOf(first);
    rows -= gone;
    dropped += gone;
    from += 1;
  }
  return { calls: from === 0 ? calls : calls.slice(from), dropped };
};

/** A stretch paged back to (`Watched.pages`): the whole timeline from where it starts, held to the same cap. */
const windowAt = (whole: readonly Seen[], from: number): readonly Seen[] => {
  let n = from;
  for (let rows = 0; n < whole.length; n += 1) {
    rows += rowsOf(whole[n] ?? NOTHING);
    if (rows > WORKER.scrollbackRows && n > from) break;
  }
  return whole.slice(from, n);
};
const NOTHING: Seen = { at: 0, verb: '', subject: '', fact: { kind: 'none' } };

/** Where a window paged back starts after a step of half a window up or down the whole timeline; null where a step down
 *  leaves less than a window under it — the live end, which follows what arrives. */
export const steppedFrom = (whole: readonly Seen[], from: number, way: 'up' | 'down'): number | null => {
  let at = from;
  if (way === 'up') for (let rows = 0; at > 0 && rows < STEP_ROWS; ) { at -= 1; rows += rowsOf(whole[at] ?? NOTHING); }
  else for (let rows = 0; at < whole.length && rows < STEP_ROWS; at += 1) rows += rowsOf(whole[at] ?? NOTHING);
  return way === 'down' && whole.slice(at).reduce((n, s) => n + rowsOf(s), 0) <= WORKER.scrollbackRows ? null : at;
};
const HALVES = 2;
const STEP_ROWS = WORKER.scrollbackRows / HALVES;

/** A note with more lines than the `over` rows the cap must lose, less its top `over` lines — as a terminal keeps the
 *  bottom of a long print. Dropped whole, a worker's prose past the cap emptied the pane, and every row after it
 *  emptied it again: 2,000 rows of words left it holding nothing (2026-10-20). Null for a call, or a note that goes
 *  whole. The rest of the subject is kept as it was, its trailing boundary with it (`joinSaid`). */
const headCut = (s: Seen, over: number): Seen | null => {
  if (s.verb !== '' || linesOf(s.subject) <= over) return null;
  let at = 0;
  for (let i = 0; i < over; i += 1) at = s.subject.indexOf('\n', at) + 1;
  return { ...s, subject: s.subject.slice(at) };
};

/** Consecutive prose is **one note** (the drive's row 8). A worker that says twenty lines said one thing, and a
 *  note each made twenty turns of `▸ ✓ 0 calls · 0 ms — <fragment>` out of one closing report: `turnsOf` ends a
 *  turn on every note, so a note per line is a turn per line. The chunks carry their own boundaries, so putting
 *  them back together is a concatenation and not a guess — `joinSaid` is the one owner of that seam (R7), and it
 *  leaves a chunk that carries its own space alone. The note keeps the moment the worker **started** saying it:
 *  that is where the turn under it began, and the turn's duration is measured from it. */
const grown = (had: readonly Seen[], seen: Seen): readonly Seen[] => {
  if (seen.verb === '' && seen.id !== undefined) return withDelivery(had, { ...seen, id: seen.id });
  const last = seen.verb === '' ? had.at(-1) : undefined;
  if (!runsOnto(last)) return [...had, seen];
  return [...had.slice(0, -1), { ...last, subject: joinSaid(last.subject, seen.subject) }];
};

/** A note the next words run on into: prose, never a structured row (a report or checkpoint keeps its own row by its id). */
export const runsOnto = (s: Seen | undefined): s is Seen => s?.verb === '' && s.report === undefined && s.id === undefined;

/** `calls` as a task's timeline, held to the cap, with the rows it took off the top counted retired. */
const heldTo = (w: Watched, taskId: string, calls: readonly Seen[]): Watched => {
  const held = kept(calls, { whole: w.whole?.[taskId] === true });
  return { ...w, calls: { ...w.calls, [taskId]: held.calls }, retired: held.dropped === 0 ? w.retired : { ...w.retired, [taskId]: (w.retired[taskId] ?? 0) + held.dropped } };
};
const push = (w: Watched, taskId: string, seen: Seen): Watched => {
  const marked: Seen = seen.id !== undefined && w.images[taskId]?.[seen.id] !== undefined ? { ...seen, pictured: true } : seen;
  return heldTo(handedOn(w, taskId, marked), taskId, grown(w.calls[taskId] ?? [], marked));
};

/** A checkpoint's steps become its task's plan, until a worker keeps its own (`worker-plan.ts`). */
const handedOn = (w: Watched, taskId: string, seen: Seen): Watched =>
  seen.handover?.items === undefined || seen.handover.items.length === 0 ? w : { ...w, plans: { ...w.plans, [taskId]: { by: 'checkpoint', items: seen.handover.items } } };

/** A call started in the background whose launch went through: its answer was only that it started, so the call
 *  is still running, and its end comes as a second answer (the stream adapter's `endOf`, design 286 slice 10). */
const launching = (call: Seen, e: Extract<Stamped, { type: 'worker.result' }>): boolean => (call.background === true || e.background === true) && call.gave === undefined && call.launched === undefined && e.ok;

/** What a call gave back, put on the call it belongs to — by its own id, so several calls in flight at once
 *  never take each other's answer. A result for a call that has already scrolled off is nothing to draw. */
const gave = (w: Watched, e: Extract<Stamped, { type: 'worker.result' }>): Watched => {
  const calls = w.calls[e.taskId] ?? [];
  if (e.id === '' || !calls.some((call) => call.id === e.id)) return w;
  const answered = (call: Seen): Seen => (launching(call, e) ? { ...call, background: true, launched: e.at } : { ...call, gave: { tail: e.tail, ok: e.ok, at: e.at, lines: e.lines, ...(e.tests === undefined ? {} : { tests: e.tests }), ...(e.start === undefined ? {} : { start: e.start }) } });
  return { ...w, calls: { ...w.calls, [e.taskId]: calls.map((call) => (call.id === e.id ? answered(call) : call)) } };
};


/** A tool call, a sentence, a check's verdict: the three kinds of thing the timeline shows. */

/** The pane's two inks (the owner, 2026-09-16): the worker's words in the text step, its tools in the dim step
 *  with the count bold — the reference CLI's transcript, where the tools are the quiet thing. A failed check keeps
 *  red: colour is for what stopped. */
export const SAID: Ink = 't2';

/** A sentence, a reconciled report summary or a leg's checkpoint (S265) as a row of words: `⏺ text` in the text ink,
 *  the way the reference CLI sets what the model said (the owner, 2026-09-16), with no verb column — it is not a call.
 *  It wore `note` and the plan ink, which put the worker's own words in the column of its tools. Nothing, when
 *  there is nothing to say. */
const noted = (e: { readonly taskId: string; readonly workerId: string; readonly at: number }, input: unknown): (Seen & { readonly taskId: string }) | null => {
  return deliveryNote(e, input) ?? narrated(e, input);
};

const narrated = (e: { readonly taskId: string; readonly at: number }, input: unknown): (Seen & { readonly taskId: string }) | null => {
  const said = typeof input === 'string' ? noteOf(input) : null;
  return said === null ? null : { taskId: e.taskId, at: e.at, verb: '', subject: said, fact: { kind: 'none' }, ink: SAID };
};


/** A run of the row's check: its exit — or, for one killed at its time cap, that: not what an exit code says. */
const checkFact = (e: Extract<Stamped, { type: 'task.progress' }>): Fact => (e.timedOut === true ? { kind: 'note', text: TIMED_OUT } : { kind: 'exit', code: e.ok ? 0 : 1 });
/** What a red run said, under it as a command's lines are: which test is red, not only that one is (task 188). */
const checkSaid = (e: Extract<Stamped, { type: 'task.progress' }>): Pick<Seen, 'gave'> => {
  const lines = e.excerpt === undefined || e.excerpt === '' ? [] : e.excerpt.split('\n');
  // The event is stamped where the run ended and the row stands there, so its length is the answer's distance from
  // it: with both on one stamp every red run read `0 ms` (2026-11-27).
  return lines.length === 0 ? {} : { gave: { tail: lines[0] ?? '', ok: false, at: e.at + e.ms, lines } };
};

/** **A run of the row's check, said only where it turns** (the owner, 2026-10-21): the first red, and the green after
 *  it. A green after a green says nothing, nor does a run with no test in it, which is neither (row 41,
 *  `progress.ts OK`): #1216's quick checks, 33 of them and all green, were 33 rows of the pane. */
const checked = (w: Watched, e: Extract<Stamped, { type: 'task.progress' }>): Watched => {
  if (e.ungated === true || e.ok === (w.checked?.[e.taskId] ?? true)) return w;
  return push({ ...w, checked: { ...w.checked, [e.taskId]: e.ok } }, e.taskId, { at: e.at, verb: 'check', subject: e.check, fact: checkFact(e), ...checkSaid(e) });
};

const seenOf = (e: Stamped): (Seen & { readonly taskId: string }) | null => {
  if (e.type === 'worker.tool') return isReport(e.name) ? noted(e, e.input ?? {}) : called(e);
  return null;
};

const tripped = (e: Extract<Stamped, { type: 'task.verified' }>): boolean => !e.passed && e.checks.some((k) => k.rule !== '' && !k.ok);

/** A task being told to stop — by you or by the supervisor, which is the same fact about the row. The daemon's
 *  own warning carries no task (`taskId ''`); a set with an empty id in it would stop a row that does not exist,
 *  which is the shape of §25's phantom-row defects. */
const told = (e: Stamped): e is Extract<Stamped, { type: 'task.alert' }> => e.type === 'task.alert' && e.kind === 'kill' && e.taskId !== '';

/** …and a **new worker on that task ends the ask**. The set outlives the outcome on purpose — that is how the
 *  row that stopped because you asked it to knows to leave the crew — but nothing ever emptied it, so `/kill 7`
 *  and then `/resume 7` left the id in it for the rest of the session: the resumed worker read `stopping` its
 *  whole life on both surfaces that draw the word, and its row left the crew the moment it finished, so a
 *  finished resumed task vanished from the sidebar altogether. The ask replays off `transcript.tail`, so a
 *  reconnect re-seeded every kill the store had ever held (the R20 review of pass 3).
 *
 *  `task.started` is the honest end of it: a kill never rotates — `onAlert` rotates on anything that is *not* a
 *  kill — so the only thing that starts a worker on a task you asked to stop is you starting it again. It is
 *  cleared **here**, beside the line that adds it, because the set has one owner (R7): a second place deciding
 *  who is in the crew is the defect P5 was fixing. */
const restarted = (e: Stamped): e is Extract<Stamped, { type: 'task.started' }> => e.type === 'task.started';

/** Both halves of that one fact in one place, so the set has one owner in the code as well as in the design:
 *  null where the event is about something else. */
const asked = (w: Watched, e: Stamped): Watched | null => {
  if (told(e)) return { ...w, stopping: new Set([...w.stopping, e.taskId]) };
  if (restarted(e) && w.stopping.has(e.taskId)) return { ...w, stopping: new Set([...w.stopping].filter((id) => id !== e.taskId)) };
  return null;
};

/** An event a worker's pane is drawn from (`TIMELINE_EVENTS`), with the task it is about. */
export const isTimeline = (e: Stamped): e is Extract<Stamped, { type: 'worker.tool' | 'worker.result' | 'worker.text' | 'worker.unmodeled' | 'task.progress' }> => TIMELINE_EVENTS.includes(e.type);

/** An event the read-back already put on the timeline (`through`). */
const held = (w: Watched, e: Stamped): boolean => {
  const floor = isTimeline(e) ? w.through?.[e.taskId] : undefined;
  return floor !== undefined && e.seq <= floor;
};

const receivedText = (w: Watched, e: Extract<Stamped, { type: 'worker.text' }>): Watched => {
  const chunk = reportChunk(w, e);
  const seen = noted(e, chunk.input);
  return seen === null ? chunk.watched : push(chunk.watched, e.taskId, seen);
};

/** A finished or rotated worker's unfinished JSON-looking words are still its narration. */
const flushedReports = (w: Watched, taskId: string, keep = ''): Watched => Object.entries(w.reportChunks ?? {}).reduce((held, [workerId, chunk]) => {
  if (chunk.taskId !== taskId || workerId === keep) return held;
  const clean = { ...held, reportChunks: without(held.reportChunks ?? {}, workerId) };
  const seen = narrated(chunk, chunk.text);
  return seen === null ? clean : push(clean, taskId, seen);
}, w);
const REPORT_ENDS = new Set(['task.verifying', 'task.done', 'task.failed', 'task.paused', 'worker.rotated']);
const endedReports = (w: Watched, e: Stamped): Watched => REPORT_ENDS.has(e.type) && 'taskId' in e && typeof e.taskId === 'string' ? flushedReports(w, e.taskId) : w;

const folded = (w: Watched, e: Stamped): Watched => {
  const plans = e.type === 'worker.tool' ? planned(w.plans ?? {}, e) : null;
  if (plans !== null) return { ...w, plans };
  const seen = seenOf(e);
  if (seen !== null) return push(w, seen.taskId, seen);
  if (e.type === 'worker.result') return gave(w, e);
  if (e.type === 'task.progress') return checked(w, e);
  if (e.type === 'worker.image') return pictured(w, e);
  if (e.type === 'worker.unmodeled') return plain(w, e);
  return ruled(w, e) ?? asked(w, e) ?? w;
};

/** Vendor output Briefy does not model: its kind in the verb column and what it carried after it. The same kind again
 *  straight after is the same row, counted, so a message the CLI repeats does not fill the pane. */
const plain = (w: Watched, e: Extract<Stamped, { type: 'worker.unmodeled' }>): Watched => {
  const calls = w.calls[e.taskId] ?? [];
  const times = calls.at(-1)?.plain?.kind === e.kind ? (calls.at(-1)?.plain?.times ?? 0) + 1 : 1;
  const row: Seen = { at: e.at, verb: e.kind, subject: e.text.replace(/\s+/gu, ' ').trim(), fact: times === 1 ? { kind: 'none' } : { kind: 'note', text: `×${String(times)}` }, plain: { kind: e.kind, times } };
  return times === 1 ? push(w, e.taskId, row) : { ...w, calls: { ...w.calls, [e.taskId]: [...calls.slice(0, -1), row] } };
};

/** What a task holds to, and how often a check tripped on it: null where the event is about something else. */
const ruled = (w: Watched, e: Stamped): Watched | null => {
  if (e.type === 'task.created') return e.compiled === null ? w : { ...w, constraints: { ...w.constraints, [e.taskId]: e.compiled.constraints.map(nameOf) } };
  if (e.type === 'task.verified') return { ...w, verification: verificationAfter(w.verification ?? {}, e), ...(tripped(e) ? { tripped: { ...w.tripped, [e.taskId]: (w.tripped[e.taskId] ?? 0) + 1 } } : {}) };
  return null;
};

/** Every event that changes a worker's own screen. */
export const reduceWatched = (w: Watched, e: Stamped): Watched =>
  withMade(goalOwners(goalsPlanning(streamed(wrote(held(w, e) ? w : started(e.type === 'worker.text' ? receivedText(mused(w, e), e) : folded(endedReports(mused(w, e), e), e), e), e), e, { over: REPORT_ENDS.has(e.type) || e.type === 'task.started' }), e), e), e);

const withMade = (w: Watched, e: Stamped): Watched => ((made) => (made === w.made || made === undefined ? w : { ...w, made }))(madeHeld(w.made, e));

const NO_OWNERS: Readonly<Record<string, string>> = {};
/** A goal's kept owner words: `goal.owner` carries all of them, so each replaces the last, keyed by its goal, and any
 *  other news — its plan, its approval, the end of its planning, another goal's words — leaves them as they are. */
const goalOwners = (w: Watched, e: Stamped): Watched => {
  if (e.type !== 'goal.owner') return w;
  const had = w.owners ?? NO_OWNERS;
  return had[e.goalId] === e.owner ? w : { ...w, owners: { ...had, [e.goalId]: e.owner } };
};

const NO_GOALS: PlanningGoals = {};
const NO_READY: ReadyGoals = {};
/** The goals being planned, the same object where `e` changed none of them. */
const goalsPlanning = (w: Watched, e: Stamped): Watched => {
  const had = w.goals ?? NO_GOALS, was = w.ready ?? NO_READY;
  const goals = planningAfter(had, e), ready = readyAfter(was, e);
  return goals === had && ready === was ? w : { ...w, goals, ready };
};

/** A stretch of thought, opening or carrying on, and its row on the timeline where it ends — ahead of what ended it. */
const mused = (w: Watched, e: Stamped): Watched => {
  const after = thoughtAfter(w.thinking ?? {}, e, { ends: REPORT_ENDS.has(e.type) });
  if (after === null) return w;
  const thinking = { ...w, thinking: after.thinking };
  return after.row === null ? thinking : push(thinking, after.taskId, after.row);
};

/** The words being written, each piece replacing the last, until the sentence that says them lands (`writing`). */
const wrote = (w: Watched, e: Stamped): Watched => {
  if (e.type === 'worker.delta') return { ...w, writing: { ...w.writing, [e.taskId]: { at: e.at, text: e.text } } };
  return e.type === 'worker.text' && w.writing?.[e.taskId] !== undefined ? { ...w, writing: without(w.writing, e.taskId) } : w;
};

const NO_STARTS: Starts = {};
/** The start's steps (S205), kept beside the timeline they stand in for until its first call. */
const started = (w: Watched, e: Stamped): Watched => {
  const had = w.starts ?? NO_STARTS;
  const starts = startsOf(had, e);
  return starts === had ? w : { ...w, starts };
};


/** A task's timeline rebuilt from what the store kept of it (`task.timeline`) and what arrived while that was being
 *  read, through the same reducer, so a pane read back is the pane a client watching from the start would hold
 *  (2026-09-25: a merged task's pane said `nothing yet` over 59 stored calls, because a client that restarts, is
 *  reconnected or switches back holds nothing it did not see arrive). An event in both is folded once, by `seq`.
 *  Only the timeline is rebuilt: the kill set, the constraints and the trips come from the connect's replay, and
 *  folding them a second time would count a trip twice. */
export const withHistory = (w: Watched, taskId: string, events: readonly Stamped[]): Watched => {
  const mine = timelineOf(events, taskId);
  const last = mine.at(-1);
  if (last === undefined) return w;
  const read = mine.reduce(reduceWatched, cleared(w, taskId, mine));
  const back = rethought(w.calls[taskId] ?? [], read.calls[taskId] ?? []);
  return { ...(back === null ? read : heldTo(read, taskId, back)), through: { ...read.through, [taskId]: last.seq } };
};

/** The pane paged to the stretch of `whole` that starts `from`, with `retired` rows read as gone above it. */
export const pagedTo = (w: Watched, taskId: string, o: { readonly whole: readonly Seen[]; readonly from: number; readonly retired: number }): Watched =>
  ({ ...w, pages: { ...w.pages, [taskId]: { from: o.from, calls: windowAt(o.whole, o.from), retired: o.retired } } });

/** The pane back at the live end. */
export const unpaged = (w: Watched, taskId: string): Watched => (w.pages?.[taskId] === undefined ? w : { ...w, pages: without(w.pages, taskId) });

/** What a pane draws of a task: the stretch it is paged to, else the live timeline. */
export const pageShown = (w: Watched, taskId: string): Watched => {
  const page = w.pages?.[taskId];
  return page === undefined ? w : { ...w, calls: { ...w.calls, [taskId]: page.calls } };
};

/** A task's timeline events out of `events`, oldest first, each seq once: what `withHistory` folds. */
const timelineOf = (events: readonly Stamped[], taskId: string): readonly Stamped[] =>
  events.filter((e) => isTimeline(e) && e.taskId === taskId).sort((a, b) => a.seq - b.seq).filter((e, i, all) => all[i - 1]?.seq !== e.seq);

/** A task's whole timeline out of `events`, uncut: what a window paged back is a stretch of (`timeline-pages.ts`). */
export const foldOf = (events: readonly Stamped[], taskId: string): readonly Seen[] => {
  const mine = timelineOf(events, taskId);
  return mine.reduce(reduceWatched, { ...cleared(emptyWatched, taskId, mine), whole: { [taskId]: true } }).calls[taskId] ?? [];
};

/** `w` with a task's timeline emptied for a read-back to fold into. */
const cleared = (w: Watched, taskId: string, mine: readonly Stamped[]): Watched => {
  const reportChunks = mine.reduce((chunks, e) => (e.type === 'worker.text' ? without(chunks, e.workerId) : chunks), w.reportChunks ?? {});
  return { ...w, reportChunks, calls: without(w.calls, taskId), retired: without(w.retired, taskId), through: without(w.through ?? {}, taskId), checked: without(w.checked ?? {}, taskId), plans: without(w.plans ?? {}, taskId) };
};

export type WorkerInput = {
  readonly tree: Tree;
  readonly taskId: string;
  readonly watched: Watched;
  readonly now: number;
  readonly windowTokens: number;
  /** The folds a press set (slice #2), keyed `task:call`. Absent or unset for a call, the default holds: the
   *  latest edit open, everything else folded — which is what every recorded golden draws. */
  readonly folds?: Readonly<Record<string, boolean>>;
  /** A card is open for this task (T18 row 2): the call it is waiting on wears the warn ink. */
  readonly askedOn?: boolean;
  /** How this terminal draws a picture (row 9): a call's picture takes its box, or one line saying its size. */
  readonly images?: ImageProtocol;
  /** Every call's lines open (`ctrl+o`, `/details`): the pane's one detail switch. */
  readonly details?: boolean;
};

const whereOf = (w: WorkerNode | null): string => (w === null ? 'no worker yet' : w.model === '' ? adapterSaid(w.adapter) : `${adapterSaid(w.adapter)} · ${w.model}`);

/** What a running worker is spending, in the instruments' terms — the gauges of the session, and the **task's**
 *  bill beside them (row 6). The row is drawn on a screen keyed to the task (`worker.ts streamScreen`, the turn's
 *  own task row), and the bar under it already says the task's: two prices for one task on one screen is the
 *  confusion this row was fixed to end, not a second reading to keep. What one session spent on its own is on the
 *  graph, where a worker is the subject (`graph.ts workerRight`). */
const instrumentsOf = (spend: { readonly costUsd: number; readonly contextTokens: number }, w: WorkerNode | null, windowTokens: number): Stream['instruments'] => {
  if (w === null) return { context: 0, burn: [], tokens: kOf(0), spend: '—' };
  const tokens = w.tokens.input + w.tokens.output;
  return { context: contextShare(w, windowTokens), burn: levelsOf(w.burn), tokens: kOf(tokens), spend: spendOf(spend) };
};

const elapsedOf = (task: Tree['tasks'][string] | undefined, now: number): string => {
  if (task === undefined || task.startedAt === 0) return '';
  if (task.endedAt === null) clockRunning(now - task.startedAt, now);
  return clock((task.endedAt ?? now) - task.startedAt);
};

/** History contains only timeline events; the tree still knows which worker has ended. */
export const reportedCalls = (i: WorkerInput): readonly Seen[] => {
  const task = i.tree.tasks[i.taskId];
  const keep = task?.state === 'running' && task.stage !== 'verify' ? lastWorkerOf(i.tree, i.taskId)?.workerId ?? '' : '';
  return reportSeen(flushedReports(i.watched, i.taskId, keep).calls[i.taskId], task);
};

/** How a task's pane closes: how long it ran, how it ended, and its change as git counts it where the row holds it. */
const endedOf = (task: Tree['tasks'][string] | undefined, now: number): Ended => ({ span: spanOf(task, now), word: taskWord(task), ...(task?.change === undefined ? {} : { change: task.change }) });

/** S7 from state: the worker's timeline, what it holds to, and what it is spending. */
export const liveStream = (i: WorkerInput): Stream => {
  const task = i.tree.tasks[i.taskId];
  const w = lastWorkerOf(i.tree, i.taskId);
  const held = i.watched.constraints[i.taskId] ?? [];
  return {
    id: i.taskId,
    brief: task?.brief.split('\n')[0] ?? '',
    where: whereOf(w),
    elapsed: elapsedOf(task, i.now),
    calls: callsOf(reportedCalls(i), i.folds ?? {}, { taskId: i.taskId, running: task === undefined || task.state === 'running', waiting: i.askedOn === true, pictures: i.watched.images[i.taskId] ?? {}, images: i.images ?? 'none', now: i.now, details: i.details === true, legOf: (id) => legOf(task, id), ended: endedOf(task, i.now) }),
    inForce: held,
    holding: `${String(held.length)} held · ${String(i.watched.tripped[i.taskId] ?? 0)} tripped`,
    instruments: instrumentsOf(taskSpend(i.tree, i.taskId), w, i.windowTokens),
  };
};

