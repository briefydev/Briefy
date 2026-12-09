// User flow: first run — `briefy` in a folder git never saw, through the first task, to a plan approved.
// E90 — the first-run journey (16Sept_Problems.md §B: "none of the gates drives it"), driven twice: here on the dial a
// new folder starts on, and in `cards.ts` on a dial that asks. `briefy` in a folder git has never seen → the first
// line → the folder made a repo → task #1 filed and started → the one thing its spec leaves open → the worker's push
// → the report → a goal-shaped line → its plan approved, through the real client on a real daemon over a real socket,
// at the owner's window and the smallest one the captures gate. Every claim is read off the frame the terminal would
// show and off the events the wire carried, and a red check quotes the frame's last rows.
//
// **Nobody is asked on that dial.** A folder nobody dialled is on full-auto, switched on (`shadow.ts DEFAULT_PROFILE`,
// the owner 2026-12-04: "make briefy full auto a default now"). Until then a new folder started on auto-edits and this
// journey met four cards — the git card, the pre-start card, the worker's permission, the plan dialog — and answered
// each. A new user meets none of them now, so each of those steps is the check that the act happened unasked and was
// said: the folder is a repo, the open question is assumed in the brief, the push is parked with what lifts it, the
// plan is approved by the supervisor. The cards themselves — every row inside the frame, letters typed at one (D1, D2),
// Esc and the way back, the plan dialog's digit (D6) — are what a dial that asks still draws, and the journey that
// meets them is kept whole beside this one (`cards.ts`): this eval scores the two as two candidates, each at both sizes.
import type { Stamped } from '../../core/events.js';
import { DEFAULT_PROFILE } from '../../harness/shadow.js';
import { journey, runJourneys } from '../journey.js';
import { CARDS } from './cards.js';
import { ASKED, ASSUMED, count, PLAN_LINES, PUSH, standOn, until, type Stand } from './stand.js';
import { approval, asked, ASKING, booted, created, filedOnce, has, MAKE_IT_ONE_SHOWN, plannedOnce, reads, reported, sendGoal, sendLine } from './steps.js';

/** The steps, in the order the journey meets them — and the case ids, one per step per size. */
const STEPS = ['boot', 'line', 'git', 'question', 'push', 'report', 'plan'] as const;
type Step = (typeof STEPS)[number];

/** What the client says of a folder made a repo (`engine/repo-events.ts`). */
const BORN_SHOWN = 'is a git project now';
/** The word a goal's plan wears on the frame once it is approved, over its tasks. */
const APPROVED_SHOWN = 'approved';
/** The supervisor's own row for a plan it approved where nobody is asked (`plan-card.ts unattended`). */
const APPROVED_BY = 'approved the plan';

type Note = (step: Step, what: string, ok: boolean) => void;
type Of<T extends Stamped['type']> = Extract<Stamped, { type: T }>;

const compiled = (st: Stand): Of<'task.compiled'> | undefined => st.heard.find((e): e is Of<'task.compiled'> => e.type === 'task.compiled' && e.taskId === '1');
/** What the supervisor did in the person's place for task #1 and did not let through (`permissions.ts parkedByTheDial`). */
const parked = (st: Stand): Of<'supervisor.decided'> | undefined => st.heard.find((e): e is Of<'supervisor.decided'> => e.type === 'supervisor.decided' && e.taskId === '1' && e.outcome === 'parked');

/** 1. Boot, as on any dial (`steps.ts booted`) — and the bar says the dial. */
const boot = async (st: Stand, note: Note): Promise<boolean> => {
  const up = await booted(st, note);
  note('boot', `the bar says the dial a new folder starts on: ${DEFAULT_PROFILE}`, has(st, DEFAULT_PROFILE));
  return up;
};

/** 2. The first line: Enter sends it, and no git card stands between it and the work — nobody is asked whether the
 *  empty folder may become a repo (row 12: "in fully auto mode nothing should be asked"). On the dial a new folder
 *  starts on, every card the wire raised is none, from here to the plan. */
const line = async (st: Stand, note: Note): Promise<boolean> => {
  await sendLine(st, note);
  const born = await until(st, () => count(st, (e) => e.type === 'repo.initialised') > 0);
  note('line', 'no git card goes up for the empty folder: nobody is asked, on the wire or on the frame', born && asked(st).length === 0 && !reads(st, MAKE_IT_ONE_SHOWN));
  return born;
};

/** 3. The folder is born a repo, unasked, and said so; the line is filed as #1 on the re-attached session, nothing else opens. */
const git = async (st: Stand, note: Note): Promise<boolean> => {
  const said = await until(st, () => reads(st, BORN_SHOWN));
  const filed = await filedOnce(st, note);
  note('git', 'the screen says the folder is a git project now', said);
  return filed;
};

/** The brief as compiled says the open question and what was assumed for it. */
const carries = (brief: string): boolean => brief.includes(ASKED) && brief.includes(ASSUMED);

/** 4. The one thing the spec leaves open: no pre-start card — it is assumed, the brief says so for the report to
 *  restate (`spec-pins.ts settle`), and the task starts with nothing waited for. */
const question = async (st: Stand, note: Note): Promise<boolean> => {
  const started = await until(st, () => compiled(st) !== undefined && count(st, (e) => e.type === 'task.started' && e.taskId === '1') > 0);
  const spec = compiled(st);
  note('question', 'no pre-start card goes up: the open question is assumed, not asked — task.compiled 1 assumed, 0 asked', spec?.assumed === 1 && spec.asked === 0 && asked(st).length === 0);
  note('question', 'the brief carries the question with what was assumed for it', carries(spec?.brief ?? ''));
  note('question', 'the task starts with no answer waited for — task.started #1 on the wire', started);
  note('question', 'the line is one task: nothing else is filed while it starts', created(st).length === 1);
  return started;
};

/** 5. The worker's push: it leaves the machine, so it is not done and nobody is asked — parked, with what lifts it. */
const push = async (st: Stand, note: Note): Promise<boolean> => {
  const said = await until(st, () => parked(st) !== undefined);
  const row = parked(st);
  note('push', "the worker's push is not done: supervisor.decided parked on the wire, naming the push", said && (row?.what.includes(PUSH.what) ?? false));
  note('push', '…with what lifts it on the same row', (row?.lift ?? '') !== '');
  note('push', 'no permission card goes up for it: nobody is asked', !asked(st).some((q) => q.kind === 'permission') && !has(st, ASKING));
  return said;
};

/** 6. The report, as on any dial (`steps.ts reported`) — with not one card raised on the way. */
const report = async (st: Stand, note: Note): Promise<boolean> => {
  const ended = await reported(st, note);
  note('report', 'not one card went up from the first line to the report', asked(st).length === 0);
  return ended;
};

/** 7. A goal: its plan is approved by the supervisor, unasked — no plan dialog — and the daemon plans no second time. */
const plan = async (st: Stand, note: Note): Promise<boolean> => {
  await sendGoal(st);
  const approved = await approval(st);
  const shown = await until(st, () => has(st, APPROVED_SHOWN) && PLAN_LINES.every((l) => has(st, l)));
  note('plan', "the plan is approved — goal.approved with the plan's tasks", approved.whole);
  note('plan', 'no plan dialog goes up: the supervisor approved it, and its row says so', !asked(st).some((q) => q.kind === 'plan') && st.heard.some((e) => e.type === 'supervisor.decided' && e.what.includes(APPROVED_BY)));
  note('plan', "the screen says the plan is approved, with the goal's tasks", shown);
  plannedOnce(st, note);
  return approved.heard;
};

const JOURNEY: readonly (readonly [Step, (st: Stand, note: Note) => Promise<boolean>])[] = [
  ['boot', boot],
  ['line', line],
  ['git', git],
  ['question', question],
  ['push', push],
  ['report', report],
  ['plan', plan],
];

/** Nothing said of the stand: the dial a new folder starts on, on this machine's own disk. */
const UNASKED = journey({ id: 'e90', stand: standOn(), steps: JOURNEY, kinds: STEPS, candidate: 'first-run', title: 'the first-run journey' });

await runJourneys({
  id: 'e90',
  journeys: [UNASKED, CARDS],
  footer: 'gate: the first-run journey through the real client on a real daemon, at 120x40 and 80x24, on two dials. On the dial a new folder starts on (full-auto, where nobody is asked) — a fresh folder, the first line, the folder born a repo with no git card, the line filed and started, its open question assumed in the brief, the worker’s push parked with what lifts it, the report, a goal’s plan approved by the supervisor and planned once; not one card raised. On a dial that asks (auto-edits, on a disk that asks) — a fresh folder, the first line, the git card in the empty folder’s words answered y, the folder born, the pre-start card answered in words, the worker’s card, the report, a goal’s plan approved once; every card’s rows inside the frame, the composer naming the way out',
});
