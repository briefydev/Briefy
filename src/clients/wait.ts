// One wait on a task, for both doors that wait (R7, row 41): `briefy say --wait` and `briefy mcp`'s `wait`. It
// reads where the task stands — its row on the board and the cards up — before it listens at all, then listens in
// rounds: a round ends on an event about the task, on the socket closing, or on its own clock, and every round
// reads the board again, so an event lost while the socket was away is never waited on (kubectl's list, then
// watch). A socket that closes is opened again through the caller's own connect — `briefy say` starts a daemon when
// none answers, as it did to begin with — and the board read there says what became of the task: a restarted
// daemon pauses what was running, and the wait ends with the words that resume it. A daemon that cannot be reached
// `WAIT.tries` times in a row ends it in one sentence. No promise here waits without a clock or a close to end it:
// `say --wait` lived on for minutes after its daemon was `kill -9`ed, because bun never exits on a promise nothing
// settles (`await new Promise(() => {})` runs on for ever there; node exits 13).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { namesWayBack, stranded } from '../core/board.js';
import { WAIT } from '../core/budgets.js';
import { CAN, TOPIC } from '../core/hello.js';
import { isGoalId } from '../core/goal.js';
import type { Stamped } from '../core/events.js';
import { boardReportResult, boardResult, goalStatusResult, statusResult, type BoardRow, type StatusResult } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import { attachFolder, questionOf } from '../engine/attach.js';
import type { Holder } from '../engine/reconnect.js';
import type { Client } from '../ui/client.js';
import type { Question } from '../ui/state.js';
import { greet } from '../engine/greet.js';

const run = promisify(execFile);

/** What a `say` ends as: the reply's words, the task it filed (if one), and — waited for — how it stands. */
export type Said = {
  readonly text: string;
  readonly task: string | null;
  /** Each task of the line's the wait is on, where they are several: `done` is all of them done, any other end is `task`'s. */
  readonly tasks?: readonly string[];
  /** `working`: the wait's clock ran out with the task still going (`--timeout`, and `briefy mcp`'s bounded `wait`,
   *  which is called again). `paused`: the task stopped and waits for `/resume` — what a restarted daemon does to
   *  the work it found running. `unreachable`: the daemon went and could not be reached again. */
  readonly status: 'answered' | 'done' | 'failed' | 'asked' | 'working' | 'paused' | 'unreachable';
  readonly branch: string;
  readonly sha: string;
  /** The card that stopped the wait, as the room keeps one (`questionOf`). */
  readonly card: Question | null;
  /** The id the daemon keeps the line under, where a card ended the say before the line's turn answered. */
  readonly request?: string;
};

/** The machine shape (`--json`, and every tool of `briefy mcp`): one shape for every program that reads a `say`. A
 *  card says its `kind`, so a caller can tell a permission from a question; a card that never said one is a question. */
export const sayJson = (s: Said): Record<string, unknown> => ({ text: s.text, task: s.task, ...(s.tasks === undefined ? {} : { tasks: s.tasks }), status: s.status, branch: s.branch, sha: s.sha, ...(s.request === undefined ? {} : { request: s.request }), ...(s.card === null ? {} : { options: s.card.options, question: s.card.text, kind: s.card.kind ?? 'question' }) });

/** The branch's tip in this repo, or '' when git has none by that name — or does not say in time. */
const shaOf = async (cwd: string, branch: string): Promise<string> => {
  if (branch === '') return '';
  const r = await run('git', ['-C', cwd, 'rev-parse', '--short', branch], { timeout: WAIT.shaMs }).catch(() => null);
  return r === null ? '' : r.stdout.trim();
};

/** The rows a task does not leave by itself, and what each ends a wait as. */
const ENDS: Readonly<Record<string, 'done' | 'failed' | 'paused'>> = { done: 'done', merged: 'done', failed: 'failed', dropped: 'failed', paused: 'paused' };

export type WaitBudget = { readonly roundMs: number; readonly tries: number };

/** What a wait is on: a task — or, where a line set several going, each of `tasks`, the last of them `task`. */
type On = { readonly task: string; readonly tasks?: readonly string[] };
const tasksOf = (o: On): readonly string[] => o.tasks ?? [o.task];

export type WaitOn = On & {
  /** The words carried into the end: the turn's reply for a `say`, nothing for `briefy mcp`. */
  readonly text: string;
  /** The folder the connection attaches to again, and where git reads the branch's tip. */
  readonly cwd: string;
  /** The caller's own connect, for a socket that closed. */
  readonly connect: () => Promise<Result<Client, string>>;
  /** When the wait stops and says the task is still `working` (ms since 1970); `Infinity` for never. */
  readonly until: number;
  readonly budget?: WaitBudget;
  /** The tasks this wait has seen finished with their review out. A card that comes of it — a review out of rounds, a
   *  merge it led to — is no end of a wait that work alone had ended (`stood`). */
  readonly seen?: Set<string>;
  /** What the waiting door is, said in its hello: `say` where none is given. */
  readonly client?: string;
};

const end = (o: WaitOn, status: Said['status'], text: string): Said => ({ text, task: o.task, ...(o.tasks === undefined ? {} : { tasks: o.tasks }), status, branch: '', sha: '', card: null });

/** The cards up, kept as the room keeps them. A card read here is answered on this connection's own attachment,
 *  which the client stamps on every call. */
const cardsOf = (st: StatusResult): readonly Question[] => st.pending.map((p) => questionOf(p, ''));

/** The cards a `status` answer holds, each with the folder it names — or null where it is not one. */
export const cardsIn = (status: unknown): readonly Question[] | null => {
  const st = statusResult.safeParse(status);
  return st.success ? st.data.pending.map((p) => questionOf(p, p.repo ?? '')) : null;
};

/** The board and the cards up, read in one go — or why they could not be: a socket gone, or an answer this client
 *  cannot read. */
type Snapshot = { readonly rows: readonly BoardRow[]; readonly cards: readonly Question[] };
const snapshot = async (c: Client): Promise<Result<Snapshot, string>> => {
  const [board, status] = await Promise.all([c.call('board.list'), c.call('status')]);
  if (!board.ok) return board;
  if (!status.ok) return status;
  const rows = boardResult.safeParse(board.value);
  const st = statusResult.safeParse(status.value);
  return rows.success && st.success ? ok({ rows: rows.data, cards: cardsOf(st.data) }) : err('the daemon answered in a shape this briefy cannot read');
};

/** How a row ends a wait, if it does: by its state — or, stranded with words that name its own way back, as
 *  interrupted (`core/board.ts stranded`, `namesWayBack`): `queued`, not `paused`, and nothing but `/resume` starts
 *  it. A daemon killed before a worker took the row leaves one, and so does the front's own park at filing — a
 *  `.briefy.json` that does not parse. **Whenever it was filed** (row 41): read only for rows filed before this daemon
 *  started, a park at filing since was a task waiting its turn, and the wait on it never ended. A resume taken clears
 *  those words, and the row is going again from that moment — read as stranded still, `say --wait "/resume N"` ended
 *  at once on the task it had just set going. Done work whose review is out is not over: the daemon says so on the row
 *  (`harness/review-out.ts`), and lets it go; an older one says nothing, and done ends it. */
const endOf = (row: BoardRow): 'done' | 'failed' | 'paused' | undefined => {
  if (stranded(row) && namesWayBack(row)) return 'paused';
  return row.state === 'done' && row.reviewing === true ? undefined : ENDS[row.state];
};

/** Where the task stands: ended, paused, or stopped on a card — else null, and the wait goes on. A row's words are
 *  its summary, or its last action where that is all it has: a failure that never summed up, a stranded row. */
const taskAnswer = async (c: Client, row: BoardRow): Promise<Result<string, string>> => {
  if (row.mode !== 'browse') return ok(row.summary);
  let raw = row.report;
  if (row.reported && !raw) {
    const saved = await c.call('board.report', { id: row.id });
    if (!saved.ok) return saved;
    const parsed = boardReportResult.safeParse(saved.value);
    if (!parsed.success) return err('the daemon returned an unreadable browser report');
    raw = parsed.data;
  }
  if (!raw) return ok(row.summary);
  const { parseWorkerOutput } = await import('../workers/report.js');
  const report = parseWorkerOutput(raw);
  return ok(report?.kind === 'report' ? [report.summary, report.notes].filter(Boolean).join('\n') || row.summary : row.summary);
};

const doneAs = async (c: Client, row: BoardRow, o: WaitOn): Promise<Result<Said, string>> => {
  const branch = row.branch ?? '';
  const answer = await taskAnswer(c, row);
  return answer.ok ? ok({ ...end(o, 'done', answer.value), branch, sha: await shaOf(o.cwd, branch) }) : answer;
};

const ended = async (c: Client, row: BoardRow, o: WaitOn): Promise<Result<Said | null, string>> => {
  const how = endOf(row);
  if (how === undefined) {
    if (row.reviewing === true) o.seen?.add(o.task);
    return ok(null);
  }
  return how === 'done' ? doneAs(c, row, o) : ok(end(o, how, row.summary === '' ? row.lastAction : row.summary));
};

const stood = async (c: Client, s: Snapshot, o: WaitOn): Promise<Result<Said | null, string>> => {
  const row = s.rows.find((r) => r.id === o.task);
  if (row === undefined) return ok(end(o, 'failed', `no task ${o.task} here`));
  const card = s.cards.find((q) => q.taskId === o.task);
  const past = card !== undefined && row.state === 'done' && o.seen?.has(o.task) === true;
  if (card !== undefined && !past) return ok({ ...end(o, 'asked', o.text), card });
  return past ? doneAs(c, row, o) : ended(c, row, o);
};

const goalStood = async (c: Client, o: WaitOn): Promise<Result<Said | null, string>> => {
  const answer = await c.call('goal.status', { goalId: o.task });
  if (!answer.ok) return answer;
  const parsed = goalStatusResult.safeParse(answer.value);
  if (!parsed.success) return err('the daemon returned an unreadable goal');
  const row = parsed.data;
  if (row?.id !== o.task) return ok(end(o, 'failed', `no goal ${o.task} here`));
  if (row.card !== null) return ok({ ...end(o, 'asked', o.text), card: questionOf(row.card, '') });
  const status = ENDS[row.state];
  if (status === undefined) return ok(null);
  if (status !== 'done') return ok(end(o, status, row.text));
  return ok({ ...end(o, status, row.text), branch: row.branch, sha: await shaOf(o.cwd, row.branch) });
};

/** The events that can move where the task stands: how it ends, a card about it, and any card answered. */
const MOVES: ReadonlySet<string> = new Set(['task.done', 'task.failed', 'task.paused', 'task.merged', 'task.dismissed', 'question.asked']);
const GOAL_MOVES: ReadonlySet<string> = new Set(['goal.done', 'goal.dropped', 'goal.merged', 'goal.waiting']);
const goalMoved = (e: Stamped, id: string): boolean => e.type === 'question.asked' || e.type === 'question.answered' || (GOAL_MOVES.has(e.type) && 'goalId' in e && e.goalId === id);
const moves = (e: Stamped) => (task: string): boolean => isGoalId(task) ? goalMoved(e, task) : e.type === 'question.answered' || (MOVES.has(e.type) && 'taskId' in e && e.taskId === task);

export type Woke = 'heard' | 'gone' | 'clock';

/** One round: it ends on an event about the task, on the socket's death, on its clock — `roundMs`, or less where the
 *  wait's own `until` comes first — or on `stop`, whichever is first, and lets go of all of them however it ends. It
 *  listens before the board is read, so an event that lands during the read is not lost: it ends the round at once,
 *  and the board is read again. */
export const round = (c: Holder, o: On & { readonly roundMs: number; readonly until: number }): { readonly woke: Promise<Woke>; readonly stop: () => void } => {
  let settle: (w: Woke) => void = () => undefined;
  const woke = new Promise<Woke>((resolve) => {
    const offs = [c.onEvent((e) => { if (tasksOf(o).some(moves(e))) settle('heard'); }), c.onDead(() => { settle('gone'); })];
    const timer = setTimeout(() => { settle('clock'); }, Math.max(0, Math.min(o.roundMs, o.until - Date.now())));
    settle = (w) => {
      clearTimeout(timer);
      for (const off of offs) off();
      resolve(w);
    };
  });
  return { woke, stop: () => { settle('clock'); } };
};

/** One look: the board read and judged, then — where nothing is settled and there is time — the round listened out.
 *  ok(null) is a round over with nothing settled; an error is a socket gone or an answer that cannot be read. */
const look = async (c: Holder, o: WaitOn, roundMs: number): Promise<Result<Said | null, string>> => {
  const r = round(c, { ...o, roundMs });
  const read = await current(c, o);
  if (!read.ok || read.value !== null || Date.now() >= o.until) {
    r.stop();
    return read.ok ? ok(read.value ?? end(o, 'working', 'still working')) : read;
  }
  await r.woke;
  return ok(null);
};

/** A listening wait's longest timer (step 6b): the board is read once then — where rounds read it every
 *  `WAIT.roundMs` — and that read is how a daemon alive but frozen is found, as the rounds' calls find it (`WAIT`). */
const LONGEST_MS = 60_000;

/** What a listening wait is told (step 6b): its task's row as it changes, and a card raised on it. */
const concerns = (e: Stamped) => (task: string): boolean => isGoalId(task) ? goalMoved(e, task) : (e.type === 'task.row' || e.type === 'question.asked') && e.taskId === task;

/** This connection's events about the task, kept from the moment it listens — so one that lands during a read is not
 *  lost — and handed out one at a time; `gone` once the socket dies; `clock` when `until` (or the longest timer) is up. */
const hearing = (c: Holder, tasks: readonly string[]): { readonly next: (until: number) => Promise<Stamped | 'gone' | 'clock'>; readonly drain: () => void; readonly stop: () => void } => {
  const heard: Stamped[] = [];
  let gone = false;
  let wake: () => void = () => undefined;
  const offs = [c.onEvent((e) => { if (tasks.some(concerns(e))) { heard.push(e); wake(); } }), c.onDead(() => { gone = true; wake(); })];
  const next = async (until: number): Promise<Stamped | 'gone' | 'clock'> => {
    if (heard.length === 0 && !gone) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, Math.min(LONGEST_MS, until - Date.now())));
        wake = () => { clearTimeout(timer); resolve(); };
      });
    }
    return heard.shift() ?? (gone ? 'gone' : 'clock');
  };
  return { next, drain: () => { heard.length = 0; }, stop: () => { for (const off of offs) off(); } };
};

/** **A wait that only listens** (scale step 6b, design §4.6 "subscriptions replace polling"): where the daemon sends
 *  rows and hears topics, the wait asks for its task alone, reads the board and the cards once, and then judges each
 *  row of its task as it comes — the board read again for a card raised on it, and once a `LONGEST_MS`. Null where the
 *  daemon cannot: the wait reads in rounds, as before. An error is the socket gone, or an answer this client cannot read. */
const listening = async (c: Holder, o: WaitOn): Promise<Result<Said, string> | null> => {
  const topics = tasksOf(o).map((task) => `${isGoalId(task) ? TOPIC.goal : TOPIC.task}${task}`);
  const can = await greet(c, { client: o.client ?? 'say', capabilities: [CAN.rows], topics });
  if (!can.includes(CAN.rows) || !can.includes(CAN.topics)) return null;
  const ears = hearing(c, tasksOf(o));
  try {
    return await heardOut(c, o, { ...ears, can });
  } finally {
    ears.stop();
  }
};

/** Where one task stands after what was heard: its row as it came, or — a card, or the longest timer up — the board
 *  read again. */
const standing = async (c: Holder, o: WaitOn, h?: Stamped | 'clock'): Promise<Result<Said | null, string>> => {
  if (isGoalId(o.task)) return goalStood(c, o);
  if (h !== 'clock' && h?.type === 'task.row') return stood(c, { rows: h.row === null ? [] : [h.row], cards: [] }, o);
  const read = await snapshot(c);
  return read.ok ? stood(c, read.value, o) : read;
};

/** Off the board: dropped or dismissed since its line ended, so nothing a wait on several is on. */
const gone = (s: Snapshot, task: string): boolean => {
  const row = s.rows.find((r) => r.id === task);
  return row === undefined || row.state === 'dropped' || row.dismissedAt > 0;
};

/** Where several stand, off one read: the first that failed, paused or stopped on a card; done, on the one the wait
 *  names, once every one is. */
const allStood = async (c: Holder, s: Snapshot, o: WaitOn): Promise<Result<Said | null, string>> => {
  let done: Said | null = null;
  let going = false;
  for (const task of tasksOf(o).filter((t) => t === o.task || !gone(s, t))) {
    const read = await stood(c, s, { ...o, task });
    if (!read.ok) return read;
    if (read.value !== null && read.value.status !== 'done') return read;
    if (read.value === null) going = true;
    else if (task === o.task) done = read.value;
  }
  return ok(going ? null : done);
};

/** Where the wait stands. A row heard is one task's, so a wait on several reads the board. */
const current = async (c: Holder, o: WaitOn, h?: Stamped | 'clock'): Promise<Result<Said | null, string>> => {
  if (o.tasks === undefined) return standing(c, o, h);
  const read = await snapshot(c);
  return read.ok ? allStood(c, read.value, o) : read;
};

/** A `task.row` carries no word of its review: where the daemon says `reviews`, a row that says done is read off the board. */
const asRead = (h: Stamped | 'clock', can: readonly string[]): Stamped | 'clock' => (h !== 'clock' && h.type === 'task.row' && h.row?.state === 'done' && can.includes(CAN.reviews) ? 'clock' : h);

type Ears = Pick<ReturnType<typeof hearing>, 'next' | 'drain'> & { readonly can: readonly string[] };

/** The listening itself: read once, then judged after each thing heard, until the task stands, the clock is up or the
 *  socket goes. */
const heardOut = async (c: Holder, o: WaitOn, ears: Ears): Promise<Result<Said, string>> => {
  let read = await current(c, o);
  for (;;) {
    if (!read.ok) return read;
    const now = read.value ?? (Date.now() >= o.until ? end(o, 'working', 'still working') : null);
    if (now !== null) return ok(now);
    const h = await ears.next(o.until);
    if (h === 'gone') return err('the socket closed');
    // The wait's own clock up: nothing to read for.
    if (h === 'clock' && Date.now() >= o.until) return ok(end(o, 'working', 'still working'));
    // What was heard before several are read off the board is in that read.
    if (o.tasks !== undefined) ears.drain();
    read = await current(c, o, asRead(h, ears.can));
  }
};

/** The socket opened again through the caller's connect, swapped in under the holder and attached to the folder —
 *  or why it could not be. The board read next says whether the daemon there answers; a line's turn asks for its
 *  answer there (`ui/turn-wire.ts runTurn`). */
export const openAgain = async (c: Holder, o: Pick<WaitOn, 'connect' | 'cwd'>): Promise<string | null> => {
  const next = await o.connect();
  if (!next.ok) return next.error;
  // Attached before it is this wait's: one refused would be read in the daemon's first folder, where no such task is.
  const at = await attachFolder(next.value, o.cwd);
  if (!at.ok) {
    next.value.close();
    return at.error;
  }
  c.swap(next.value);
  // The swap stamps the socket with the folder this wait had: it is the one just attached.
  c.attach(at.value.folder);
  return null;
};

/** The one sentence for a daemon that could not be reached again: the first line of why. */
const unreachable = (o: WaitOn, why: string): Said => end(o, 'unreachable', `the daemon cannot be reached — ${why.split('\n')[0] ?? why}`);

/** One look on this connection: listened out where its daemon can, else a round — and rounds from then on, until a
 *  connection opened anew asks again (`rounds`). */
const lookOnce = async (c: Holder, o: WaitOn, roundMs: number, conn: { rounds: boolean }): Promise<Result<Said | null, string>> => {
  const heard = conn.rounds ? null : await listening(c, o);
  conn.rounds = heard === null;
  return heard ?? look(c, o, roundMs);
};

/** Waits on a task until it stands where its caller acts: ended, paused, stopped on a card, the daemon gone, or the
 *  clock run out. The clock is read between rounds: a reconnect under way finishes first (it is bounded by the
 *  boot's own clock), so the wait ends on what the daemon says, never on a guess. */
export const waitOn = async (c: Holder, asked: WaitOn): Promise<Said> => {
  const o = { ...asked, seen: new Set<string>() };
  const budget = o.budget ?? WAIT;
  let missed = 0;
  let why = '';
  const conn = { rounds: false };
  for (;;) {
    const seen = await lookOnce(c, o, budget.roundMs, conn);
    if (seen.ok && seen.value !== null) return seen.value;
    if (seen.ok) missed = 0;
    else if (missed === budget.tries) return unreachable(o, why === '' ? seen.error : why);
    else {
      missed += 1;
      conn.rounds = false;
      why = (await openAgain(c, o)) ?? seen.error;
    }
  }
};
