// **Where a task's time went** (the architecture plan's second review, S7): the audit put a task's elapsed time at a
// median of 15.1 min and a p90 of 88.3 min, queues and pauses included, and nobody could say where it went. This splits
// one task's window — its filing (`task.created`) to its last ending (a done, a failure, or its review's verdict) — into
// six parts off the events the store already keeps, each in milliseconds or null where the log cannot say, and the time
// no part can claim as `other`. Nothing after the last ending is counted: a merge waiting on you is not the task's run.
//
// **Every moment has one part, never two.** Where several hold at once, the first of these wins:
//   1. a restart's gap — the task's last recorded event to the pause a restart wrote — is `other`: when in it the work
//      stopped is not recorded, and a card it left up (answered `RESTARTED` at the boot) was not waiting on you;
//   2. a card on the task — a question, a permission, a plan — from its ask to its answer is `owner`, so a permission
//      asked inside a worker's turn is your wait and not the worker's time;
//   3. a review, from its filing (`review.priced`) to its verdict (`task.reviewed`), is `review`: the reviewer's own wait
//      for a slot is in it, as it is the review the task waits on;
//   4. else the task's own state: `queued` while a wait is announced (`task.alert` no-start), until its slot is
//      granted (the alert `starting`) — a wait typed as your hold or a card is `owner`; `startup` from there — the compile and the worker's boot — to its worker's first
//      call or words (`worker.tool`, `worker.text`); `worker` until its report is checked; `checks` from
//      `task.verifying` to `task.verified` — a failed check hands it back to the worker; a pause is `owner` (it waits on
//      your `/resume`), but a pause for an update is `other`, the next Briefy carrying it on; any other time — between a
//      check passing and the done, after a done — is `other`.
// A filing that announced no wait took its slot at once: the gate says every place in the queue (`gate.ts restamp`), so
// none said is none waited. A wait that ended in a start with no `starting` to mark its slot is `other`: where in it the
// slot came is not recorded. A worker parked on a card (`worker.parked`) waits inside that card's own ask and answer.
//
// **Missing is null, never zero.** No filing: `queued` (and the total) is null. A report checked or done with no worker
// call or words since its start: `startup` and `worker` are null. A done with no check started since its start:
// `checks` is null. A review with no end, or a verdict with no filing: `review` is null. A card with no answer: `owner` is
// null. No ending: the total is null. `other` is null unless every part and the total are known — and then the six parts
// and `other` add up to the total exactly. Concurrent work inside a part stays in it: progress checks run beside a
// working worker (`task.progress`) are worker time.
import type { Stamped } from '../core/events.js';
import { BY_A_RESTART, FOR_AN_UPDATE, STARTING_ROW } from '../core/words.js';
import type { Store } from '../memory/store.js';
import { clock } from '../ui/paint/units.js';
import { browserTime, type BrowserTime } from './browser-time.js';

const PARTS = ['queued', 'startup', 'worker', 'review', 'checks', 'owner'] as const;
type Part = (typeof PARTS)[number];
type Label = Part | 'other';
/** Milliseconds per part, the remainder and the window; null where the log cannot say. */
export type TimeSplit = Readonly<Record<Label | 'total', number | null>> & { readonly browser?: BrowserTime };

type State = 'none' | 'entered' | 'waiting' | 'granted' | 'held' | 'started' | 'working' | 'checking' | 'finishing' | 'ended' | 'paused' | 'updating';
type Move = 'enter' | 'wait' | 'untyped' | 'hold' | 'grant' | 'compile' | 'start' | 'act' | 'verify' | 'pass' | 'fail' | 'done' | 'failed' | 'pause' | 'update' | 'restart';
type Span = { readonly from: number; readonly to: number; readonly label: Label; readonly rank: number };

/** Which part wins where spans overlap: the higher rank (the order in the header). */
const RANK = { state: 0, review: 1, owner: 2, restart: 3 } as const;

const STATES: readonly State[] = ['none', 'entered', 'waiting', 'granted', 'held', 'started', 'working', 'checking', 'finishing', 'ended', 'paused', 'updating'];
const except = (...left: readonly State[]): ReadonlySet<State> => new Set(STATES.filter((s) => !left.includes(s)));
/** Before a worker starts: what a grant, a compile or an untyped wait can move. */
const BEFORE = new Set<State>(['none', 'entered', 'waiting', 'granted', 'held']);
/** A worker has acted since its start. */
const ACTIVE = new Set<State>(['working', 'checking', 'finishing']);

/** What the time in a state is, when nothing about its closing says otherwise (`closedAs`). */
const IN: Readonly<Record<State, Label>> = { none: 'other', entered: 'startup', waiting: 'queued', granted: 'startup', held: 'owner', started: 'startup', working: 'worker', checking: 'checks', finishing: 'other', ended: 'other', paused: 'owner', updating: 'other' };
const TO: Readonly<Record<Move, State>> = { enter: 'entered', wait: 'waiting', untyped: 'waiting', hold: 'held', grant: 'granted', compile: 'granted', start: 'started', act: 'working', verify: 'checking', pass: 'finishing', fail: 'working', done: 'ended', failed: 'ended', pause: 'paused', update: 'updating', restart: 'paused' };
/** The states a move takes a task out of; absent, every state. From any other the move leaves it where it is: a compile
 *  written beside a worker already started, a worker's next call, a second done. */
const FROM: Partial<Readonly<Record<Move, ReadonlySet<State>>>> = {
  untyped: BEFORE, grant: BEFORE, compile: new Set<State>(['none', 'entered', 'waiting', 'held']),
  act: new Set<State>(['started', 'ended', 'finishing', 'waiting', 'held']), pass: new Set<State>(['checking']), fail: new Set<State>(['checking']),
  wait: except('checking'), hold: except('checking'), done: except('ended'), failed: except('ended'),
};
/** The moves that end a wait: a filing closed by one of them was in the queue all along. */
const QUEUE_ENDS: ReadonlySet<Move> = new Set<Move>(['wait', 'untyped', 'hold', 'grant', 'pause', 'update', 'restart']);
const MOVES: Partial<Readonly<Record<Stamped['type'], Move>>> = { 'task.created': 'enter', 'task.resumed': 'enter', 'task.compiled': 'compile', 'task.started': 'start', 'worker.tool': 'act', 'worker.text': 'act', 'task.verifying': 'verify', 'task.done': 'done', 'task.failed': 'failed' };

/** A no-start alert's wait: a slot granted (`starting`), a hold of yours or a card, a typed wait, or an untyped one. A
 *  vendor's silence holds a worker that still runs, and the merge queue holds finished work: neither is a queue. */
const alertMove = (e: Extract<Stamped, { type: 'task.alert' }>): Move | null => {
  if (e.kind !== 'no-start') return null;
  if (e.wait === undefined) return e.detail === STARTING_ROW ? 'grant' : 'untyped';
  if (e.wait.kind === 'held' || e.wait.kind === 'card') return 'hold';
  return e.wait.kind === 'vendor' || e.wait.kind === 'evidence' ? null : 'wait';
};

const pauseMove = (why: string): Move => (why.startsWith(BY_A_RESTART) ? 'restart' : why === FOR_AN_UPDATE ? 'update' : 'pause');

const moveOf = (e: Stamped): Move | null => {
  if (e.type === 'task.alert') return alertMove(e);
  if (e.type === 'task.verified') return e.passed ? 'pass' : 'fail';
  if (e.type === 'task.paused') return pauseMove(e.why);
  return MOVES[e.type] ?? null;
};

const nextOf = (state: State, move: Move): State | null => ((FROM[move]?.has(state) ?? true) ? TO[move] : null);

/** The part the time just spent in `state` was, now that `move` ends it. */
const closedAs = (state: State, move: Move): Label => {
  if (state === 'entered') return QUEUE_ENDS.has(move) ? 'queued' : move === 'done' || move === 'failed' ? 'other' : 'startup';
  return state === 'waiting' && (move === 'compile' || move === 'start' || move === 'act') ? 'other' : IN[state];
};

type Machine = { state: State; since: number; last: number; checked: boolean; blind: boolean; unchecked: boolean };

/** What a move proves missing: a report reached with no worker action since its start, a done with no check. */
const flag = (m: Machine, move: Move): void => {
  if ((move === 'verify' || move === 'done') && !ACTIVE.has(m.state)) m.blind = true;
  if (move === 'done' && !m.checked) m.unchecked = true;
  if (move === 'start' || move === 'verify') m.checked = move === 'verify';
};

const stepTo = (m: Machine, spans: Span[], e: Stamped, move: Move): void => {
  const cut = move === 'restart' ? Math.max(m.since, m.last) : e.at;
  spans.push({ from: m.since, to: cut, label: closedAs(m.state, move), rank: RANK.state });
  if (cut < e.at) spans.push({ from: cut, to: e.at, label: 'other', rank: RANK.restart });
  flag(m, move);
};

/** The task's own states, one span after another from `from` on, and what they prove missing. */
const stateSpans = (own: readonly Stamped[], from: number): { readonly spans: readonly Span[]; readonly blind: boolean; readonly unchecked: boolean } => {
  const spans: Span[] = [];
  const m: Machine = { state: 'none', since: from, last: from, checked: false, blind: false, unchecked: false };
  for (const e of own) {
    const move = moveOf(e);
    const to = move === null ? null : nextOf(m.state, move);
    if (move !== null && to !== null) {
      stepTo(m, spans, e, move);
      m.state = to;
      m.since = e.at;
    }
    m.last = Math.max(m.last, e.at);
  }
  spans.push({ from: m.since, to: Number.MAX_SAFE_INTEGER, label: IN[m.state], rank: RANK.state });
  return { spans, blind: m.blind, unchecked: m.unchecked };
};

type Priced = Extract<Stamped, { type: 'review.priced' }>;
type Reviewed = Extract<Stamped, { type: 'task.reviewed' }>;
const isPriced = (e: Stamped): e is Priced => e.type === 'review.priced';
const isReviewed = (e: Stamped): e is Reviewed => e.type === 'task.reviewed';

/** Where a review filed at `p` ended: its verdict, or the next review filed (a one-call review the session took over),
 *  whichever came first; else its review task's own end; null where none is recorded. */
const reviewEnd = (p: Priced, next: Priced | undefined, verdicts: readonly Reviewed[], all: readonly Stamped[]): number | null => {
  const verdict = verdicts.find((v) => v.reviewTaskId === p.reviewTaskId && v.seq > p.seq);
  const first = [verdict, next].filter((e) => e !== undefined).sort((a, b) => a.seq - b.seq)[0];
  if (first !== undefined) return first.at;
  const ended = p.reviewTaskId === '' ? undefined : all.find((e) => (e.type === 'task.done' || e.type === 'task.failed') && e.taskId === p.reviewTaskId && e.seq > p.seq);
  return ended?.at ?? null;
};

const reviewSpans = (own: readonly Stamped[], all: readonly Stamped[]): { readonly spans: readonly Span[]; readonly unknown: boolean } => {
  const priced = own.filter(isPriced);
  const verdicts = own.filter(isReviewed);
  const ends = priced.map((p, i) => reviewEnd(p, priced[i + 1], verdicts, all));
  const spans = priced.flatMap((p, i): Span[] => {
    const to = ends[i];
    return to === null || to === undefined ? [] : [{ from: p.at, to, label: 'review', rank: RANK.review }];
  });
  return { spans, unknown: ends.includes(null) || verdicts.some((v) => !priced.some((p) => p.seq < v.seq)) };
};

/** A card's id on its ask and on its answer: a permission's request and its question share it. */
const askedId = (e: Stamped): string | null => (e.type === 'question.asked' ? e.questionId : e.type === 'permission.request' ? e.requestId : null);
const answeredId = (e: Stamped): string | null => (e.type === 'question.answered' ? e.questionId : e.type === 'permission.decision' ? e.requestId : null);

/** Each card asked before `to`, from its ask to its first answer; unknown where one has none. */
const cardSpans = (own: readonly Stamped[], all: readonly Stamped[], to: number): { readonly spans: readonly Span[]; readonly unknown: boolean } => {
  const answers = all.filter((e) => answeredId(e) !== null);
  const asks = own.filter((e) => askedId(e) !== null && e.at < to);
  const ends = asks.map((ask) => answers.find((a) => answeredId(a) === askedId(ask) && a.seq > ask.seq)?.at ?? null);
  const spans = asks.flatMap((ask, i): Span[] => {
    const end = ends[i];
    return end === null || end === undefined ? [] : [{ from: ask.at, to: end, label: 'owner', rank: RANK.owner }];
  });
  return { spans, unknown: ends.includes(null) };
};

/** The part that holds `[a, b)`: the highest-ranked span covering it. */
const holderOf = (spans: readonly Span[], a: number, b: number): Label => {
  const covering = spans.filter((s) => s.from <= a && s.to >= b);
  return covering.reduce<Span | null>((best, s) => (best === null || s.rank > best.rank ? s : best), null)?.label ?? 'other';
};

/** Each part's milliseconds over `[from, to)`, every moment counted once. */
const tally = (spans: readonly Span[], from: number, to: number): Readonly<Record<Label, number>> => {
  const sums: Record<Label, number> = { queued: 0, startup: 0, worker: 0, review: 0, checks: 0, owner: 0, other: 0 };
  const cuts = [...new Set([from, to, ...spans.flatMap((s) => [s.from, s.to]).filter((t) => t > from && t < to)])].sort((a, b) => a - b);
  for (let i = 1; i < cuts.length; i += 1) {
    const [a, b] = [cuts[i - 1] ?? from, cuts[i] ?? to];
    sums[holderOf(spans, a, b)] += b - a;
  }
  return sums;
};

const ownerOf = (e: Stamped): string | undefined => ('taskId' in e ? e.taskId : undefined);
const ENDINGS: ReadonlySet<string> = new Set(['task.done', 'task.failed', 'task.reviewed']);
/** A task with no event of its own: nothing is known, not nothing spent. */
const NOTHING: TimeSplit = { queued: null, startup: null, worker: null, review: null, checks: null, owner: null, other: null, total: null };

/** **The split of one task's time**, off the events that concern it: its own (by `taskId`), the answers to its cards,
 *  and its review tasks' ends — any others are ignored. Pure: the same events give the same split. */
export const timeSplit = (taskId: string, events: readonly Stamped[]): TimeSplit => {
  const all = [...events].sort((a, b) => a.seq - b.seq);
  const mine = all.filter((e) => ownerOf(e) === taskId);
  const filing = mine.findIndex((e) => e.type === 'task.created');
  const own = filing < 0 ? mine : mine.slice(filing);
  const first = own[0];
  if (first === undefined) return NOTHING;
  const from = first.at;
  const reviews = reviewSpans(own, all);
  const endings = [...own.filter((e) => ENDINGS.has(e.type)).map((e) => e.at), ...reviews.spans.map((s) => s.to)];
  const to = endings.length === 0 ? (own.at(-1)?.at ?? from) : Math.max(...endings);
  const states = stateSpans(own, from);
  const cards = cardSpans(own, all, to);
  const sums = tally([...states.spans, ...reviews.spans, ...cards.spans], from, to);
  const known: Readonly<Record<Part, boolean>> = { queued: filing >= 0, startup: !states.blind, worker: !states.blind, review: !reviews.unknown, checks: !states.unchecked, owner: !cards.unknown };
  const whole = filing >= 0 && endings.length > 0;
  const part = (p: Part): number | null => (known[p] ? sums[p] : null);
  return { queued: part('queued'), startup: part('startup'), worker: part('worker'), review: part('review'), checks: part('checks'), owner: part('owner'), other: whole && PARTS.every((p) => known[p]) ? sums.other : null, total: whole ? to - from : null, ...browserTime(own) };
};

/** What a task's split is read from: its own events of these kinds, then its cards' answers and its reviews' ends. */
const OWN: readonly string[] = ['task.created', 'task.resumed', 'task.alert', 'task.compiled', 'task.started', 'worker.tool', 'worker.result', 'worker.text', 'worker.modelTime', 'browser.actionTime', 'task.verifying', 'task.verified', 'task.done', 'task.failed', 'task.paused', 'question.asked', 'permission.request', 'review.priced', 'task.reviewed'];
/** Answers carry no task id: read machine-wide, oldest first from the task's first card. One not among these stays
 *  unanswered, so the owner's part says unknown rather than short. */
const ANSWERS: readonly string[] = ['question.answered', 'permission.decision'];
const ANSWERS_READ = 2000;
const REVIEW_ENDS: readonly string[] = ['task.done', 'task.failed'];
const REVIEW_ENDS_READ = 8;

export type TimeRead = TimeSplit | { readonly failed: string };

/** A task's split, read off the store; or why its own events could not be read. */
export const timeOf = (store: Pick<Store, 'events' | 'recent'>, taskId: string): TimeRead => {
  const own = store.events(taskId, Number.MAX_SAFE_INTEGER, OWN);
  if (!own.ok) return { failed: own.error.message };
  const first = own.value.find((e) => askedId(e) !== null)?.seq;
  const answers = first === undefined ? null : store.recent(ANSWERS, ANSWERS_READ, undefined, { seq: first, order: 'oldest' });
  const reviewIds = [...new Set(own.value.flatMap((e) => (isPriced(e) && e.reviewTaskId !== '' ? [e.reviewTaskId] : [])))];
  const ends = reviewIds.flatMap((id) => {
    const read = store.events(id, REVIEW_ENDS_READ, REVIEW_ENDS);
    return read.ok ? read.value : [];
  });
  return timeSplit(taskId, [...own.value, ...(answers?.ok === true ? answers.value : []), ...ends]);
};

const NAMES: Readonly<Record<Label, string>> = { queued: 'queued for a slot', startup: 'to its first action', worker: 'worker', review: 'review', checks: 'checks', owner: 'waiting on you', other: 'unattributed' };
const SAID: readonly Label[] = [...PARTS, 'other'];
const said = (ms: number | null): string => (ms === null ? 'unknown' : clock(ms));

/** **The split, said** — `/report N`'s `time` lines: the window, then each part; unknown where the log cannot say, and
 *  nothing at all for a task the log holds nothing of. */
export const timeLines = (read: TimeRead): readonly string[] => {
  if ('failed' in read) return [`the event log could not be read — ${read.failed}`];
  if (Object.values(read).every((ms) => ms === null)) return [];
  const lines = [`${said(read.total)} from its filing to its last ending`, SAID.map((p) => `${NAMES[p]} ${said(read[p])}`).join(' · ')];
  const b = read.browser;
  if (b) {
    const ms = (n: number | null): string => n === null ? 'unknown' : `${String(n)} ms`;
    lines.push(`Browser actions ${String(b.calls)} · page ${ms(b.pageMs)} · permission ${ms(b.permissionMs)} · tool handoff ${ms(b.handoffMs)} (${String(b.handoffCalls)} matched) · reported model API ${ms(b.reportedApiMs)} · observed model response items ${ms(b.responseItemsMs)}`);
  }
  return lines;
};
