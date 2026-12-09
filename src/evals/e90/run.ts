// User flow: first run — `briefy` in a folder git never saw, through the first task, to a plan approved.
// E90 — the first-run journey (16Sept_Problems.md §B: "none of the gates drives it"), on the dial a new folder starts
// on. `briefy` in a folder git has never seen → the first line → the folder made a repo → task #1 filed and started →
// the one thing its spec leaves open → the worker's push → the report → a goal-shaped line → its plan approved,
// through the real client on a real daemon over a real socket, at the owner's window and the smallest one the
// captures gate. Every claim is read off the frame the terminal would show and off the events the wire carried, and a
// red check quotes the frame's last rows.
//
// **Nobody is asked on that dial.** A folder nobody dialled is on full-auto, switched on (`shadow.ts DEFAULT_PROFILE`,
// the owner 2026-12-04: "make briefy full auto a default now"). Until then a new folder started on auto-edits and this
// journey met four cards — the git card, the pre-start card, the worker's permission, the plan dialog — and answered
// each. A new user meets none of them now, so each of those steps is the check that the act happened unasked and was
// said: the folder is a repo, the open question is assumed in the brief, the push is parked with what lifts it, the
// plan is approved by the supervisor. The cards themselves — letters typed at one (D1, D2), Esc and the way back, the
// plan dialog's digits (D6) — are what a dial that asks draws, and keep the unit tests their fixes landed with.
import type { Stamped } from '../../core/events.js';
import { DEFAULT_PROFILE } from '../../harness/shadow.js';
import type { Asked } from '../daemon-fixture.js';
import { runJourney } from '../journey.js';
import { ASKED, ASSUMED, count, DONE, KEY, LINE, PLAN_LINES, PUSH, screen, stand, type, until, type Stand } from './stand.js';

/** The steps, in the order the journey meets them — and the case ids, one per step per size. */
const STEPS = ['boot', 'line', 'git', 'question', 'push', 'report', 'plan'] as const;
type Step = (typeof STEPS)[number];

/** The first task line, and the goal-shaped one. Typed with the composer's `delegate:` prefix — the `+` dialog
 *  spelled out — so neither reaches a model: since fix 2 a bare line is the front's model's to read, and this
 *  journey runs on CI with no login (2026-09-16). The second is a sequence (`core/goal.ts isGoal`). */
const GOAL = `${PLAN_LINES[0]}, then ${PLAN_LINES[1]}`;
const typedAsTask = (line: string): string => `delegate: ${line}`;

/** What the screen says at each moment — the composer's own words (`ui/derive.ts`), the client's line for a birth. */
const INVITE = 'Ask Briefy, or / for commands';
/** The git card's question for an empty folder, as the dialog would show it (`offer-init.ts cardFor`, row 12): what
 *  must not be on the frame where nobody is asked. */
const MAKE_IT_ONE_SHOWN = 'Make it one?';
/** What the client says of a folder made a repo (`engine/repo-events.ts`). */
const BORN_SHOWN = 'is a git project now';
const PICKER = 'model for briefy';
/** The line a kept plan default says at boot (`engine/picks.ts keepSignedIn`). */
const KEPT = 'via your plan sign-in';
/** A worker's permission card says `is asking` in its title (`dialog.ts`): what must not be drawn for the push. */
const ASKING = '#1 is asking';
/** The word a goal's plan wears on the frame once it is approved, over its tasks. */
const APPROVED_SHOWN = 'approved';
/** The supervisor's own row for a plan it approved where nobody is asked (`plan-card.ts unattended`). */
const APPROVED_BY = 'approved the plan';

type Note = (step: Step, what: string, ok: boolean) => void;
type Of<T extends Stamped['type']> = Extract<Stamped, { type: T }>;

const has = (st: Stand, text: string): boolean => screen(st).includes(text);
/** The words on screen as one run of text, the pane's edges and its row breaks read as spaces: a sentence the
 *  pane wrapped onto a second row at 80 columns is still the sentence it says. */
const reads = (st: Stand, text: string): boolean => screen(st).replace(/[│╭╮╰╯]/gu, ' ').replace(/\s+/gu, ' ').includes(text);
/** Every card the wire raised. On the dial a new folder starts on there is none, from the first line to the plan. */
const asked = (st: Stand): readonly Asked[] => st.heard.filter((e): e is Asked => e.type === 'question.asked');
const created = (st: Stand): readonly Of<'task.created'>[] => st.heard.filter((e): e is Of<'task.created'> => e.type === 'task.created');
const compiled = (st: Stand): Of<'task.compiled'> | undefined => st.heard.find((e): e is Of<'task.compiled'> => e.type === 'task.compiled' && e.taskId === '1');
/** What the supervisor did in the person's place for task #1 and did not let through (`permissions.ts parkedByTheDial`). */
const parked = (st: Stand): Of<'supervisor.decided'> | undefined => st.heard.find((e): e is Of<'supervisor.decided'> => e.type === 'supervisor.decided' && e.taskId === '1' && e.outcome === 'parked');

/** A second tab is drawn by its ordinal — `2` on the strip's row (`cockpit-live.ts tabsOf`); the task's tab is `#1`. */
const secondTab = (st: Stand): boolean => /(^|\s)2(\s|$)/u.test(st.app.frame()[0] ?? '');

/** 1. Boot: the stand's default rides a plan sign-in, so no picker is asked (owner, 2026-10-01) — the room
 *  says what answers and how to change it, over the composer's invitation, and the bar says the dial. */
const boot = async (st: Stand, note: Note): Promise<boolean> => {
  const up = await until(st, () => has(st, KEPT) && has(st, INVITE));
  note('boot', "the composer's invitation is on screen and the kept model is named with /model", up);
  note('boot', 'no first-run picker over a plan sign-in', !has(st, PICKER));
  note('boot', `the bar says the dial a new folder starts on: ${DEFAULT_PROFILE}`, has(st, DEFAULT_PROFILE));
  return up;
};

/** 2. The first line: Enter sends it, and no git card stands between it and the work — nobody is asked whether the
 *  empty folder may become a repo (row 12: "in fully auto mode nothing should be asked"). */
const line = async (st: Stand, note: Note): Promise<boolean> => {
  await type(st, typedAsTask(LINE));
  note('line', 'the typed line shows in the composer', has(st, LINE));
  await type(st, KEY.enter);
  const born = await until(st, () => count(st, (e) => e.type === 'repo.initialised') > 0);
  note('line', 'no git card goes up for the empty folder: nobody is asked, on the wire or on the frame', born && asked(st).length === 0 && !reads(st, MAKE_IT_ONE_SHOWN));
  return born;
};

/** 3. The folder is born a repo, unasked, and said so; the line is filed as #1 on the re-attached session, nothing else opens. */
const git = async (st: Stand, note: Note): Promise<boolean> => {
  const said = await until(st, () => reads(st, BORN_SHOWN));
  const filed = await until(st, () => created(st).length > 0);
  note('git', 'the folder is born a repo — repo.initialised on the wire, once', count(st, (e) => e.type === 'repo.initialised') === 1);
  note('git', 'the screen says the folder is a git project now', said);
  note('git', 'the line is kept and filed as task #1, with that line', filed && created(st)[0]?.taskId === '1' && (created(st)[0]?.brief.includes(LINE) ?? false));
  note('git', 'no second tab opens on the re-attach', filed && !secondTab(st));
  note('git', 'the first-run picker does not come back after the re-attach (D1)', !has(st, PICKER));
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

/** 6. The report: verified, done, and said so where the eye is — with not one card raised on the way. */
const report = async (st: Stand, note: Note): Promise<boolean> => {
  const ended = await until(st, () => count(st, (e) => (e.type === 'task.done' || e.type === 'task.failed') && e.taskId === '1') > 0);
  // Said by its title, never `#1` (the owner, 2026-10-29). Read at once: the news that follows scrolls it off 24 rows.
  const said = await until(st, () => has(st, DONE));
  note('report', 'task.verified passed for #1', st.heard.some((e) => e.type === 'task.verified' && e.taskId === '1' && e.passed));
  note('report', 'the report lands — task.done #1', ended && count(st, (e) => e.type === 'task.done' && e.taskId === '1') === 1);
  note('report', 'the bar says #1 is done, by its title', said);
  note('report', 'not one card went up from the first line to the report', asked(st).length === 0);
  return ended;
};

/** 7. A goal: its plan is approved by the supervisor, unasked — no plan dialog — and the daemon plans no second time. */
const plan = async (st: Stand, note: Note): Promise<boolean> => {
  await type(st, typedAsTask(GOAL));
  await type(st, KEY.enter);
  const approved = await until(st, () => count(st, (e) => e.type === 'goal.approved') > 0);
  const shown = await until(st, () => has(st, APPROVED_SHOWN) && PLAN_LINES.every((l) => has(st, l)));
  const tasks = st.heard.find((e) => e.type === 'goal.approved');
  note('plan', "the plan is approved — goal.approved with the plan's tasks", approved && tasks?.type === 'goal.approved' && tasks.taskIds.length === PLAN_LINES.length);
  note('plan', 'no plan dialog goes up: the supervisor approved it, and its row says so', !asked(st).some((q) => q.kind === 'plan') && st.heard.some((e) => e.type === 'supervisor.decided' && e.what.includes(APPROVED_BY)));
  note('plan', "the screen says the plan is approved, with the goal's tasks", shown);
  note('plan', 'the daemon planned once — no second goal.planned (D6)', count(st, (e) => e.type === 'goal.planned') === 1);
  return approved;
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

await runJourney({
  id: 'e90',
  stand,
  steps: JOURNEY,
  kinds: STEPS,
  candidate: 'first-run',
  title: 'the first-run journey',
  footer: 'gate: the first-run journey through the real client on a real daemon, at 120x40 and 80x24, on the dial a new folder starts on (full-auto, where nobody is asked) — a fresh folder, the first line, the folder born a repo with no git card, the line filed and started, its open question assumed in the brief, the worker’s push parked with what lifts it, the report, a goal’s plan approved by the supervisor and planned once; not one card raised',
});
