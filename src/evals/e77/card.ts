// E77 — §6: a permission card is a dialog, and the diff pane is the change.
//
// The owner drove a worker that asked about a `run: cat … ; cat … ; cat …` and watched the question wrap over
// eight rows **inside the diff pane**, above `no changes yet · watching`, with no diff on screen at all: the one
// pane that exists to show the change was showing a question. Nothing gated that, because the card and the diff
// were the same pane's rows and every check read "the pane changed".
//
// The card here is a **`permission.request`**, which is what a worker's tool call actually emits — the same
// event the owner's own card came from, with its blast radius and whether it can be taken back. Everything is
// read off the frame the client drew, and each check fails on a revert of the fix it is about.
import { boot, ESCAPE, sgr, withCrew, type Check } from './stand.js';
import { sleep } from '../../core/time.js';
import { PLAN_ANSWERS } from '../../core/goal.js';
import type { Stamped } from '../../core/events.js';

/** The shell a real worker asked about — the owner's own card was a `run: cat … ; cat … ; cat …` that wrapped
 *  over eight rows. `LONG` is the same thing past the box's own height, which is what the dialog scrolls. */
const RUN = `cat ${Array.from({ length: 30 }, (_, i) => `src/part-${String(i)}.ts`).join(' ; cat ')}`;
const LONG = `cat ${Array.from({ length: 300 }, (_, i) => `src/part-${String(i)}.ts`).join(' ; cat ')}`;
const REQUEST_ID = 'r-e77';

const ASKED: Stamped = {
  type: 'permission.request',
  requestId: REQUEST_ID,
  taskId: '1',
  workerId: 'w1',
  tool: 'Bash',
  what: RUN,
  blastRadius: 'shell reaching OUTSIDE the worktree',
  reversible: false,
  input: { command: RUN },
  seq: 9000,
  at: 9000,
};

const DECIDED: Stamped = { type: 'permission.decision', requestId: REQUEST_ID, decision: 'allow', seq: 9001, at: 9001 };

/** What only the dialog says, what only the diff pane says, and the word that says where a hidden card went. */
const TITLE = '#1 is asking';
/** The diff pane's own title, which is drawn in its top border and is never covered: what says the pane is
 *  there at all. Its rows can be — a dialog is drawn over the surface — and what the check is about is whether
 *  the **question** is ever in those columns. */
const IN_DIFF = 'diff \u00b7 #1';
const BACK = '↵ reopens the card';
/** A lone Esc is not decided until the decoder has waited its own `ESCAPE_MS` for a sequence to finish. */
const ESCAPE_SETTLE_MS = 90;
const PAGE_DOWN = `${String.fromCharCode(ESCAPE)}[6~`;

const PLAN_STEPS = 60;

/** A booted client with a crew and one event already delivered: what all three of §1's and §6's dialog checks
 *  start from — a plan, a card, a card too long for its box. */
const opened = async (event: Stamped): Promise<Awaited<ReturnType<typeof boot>>> => {
  const stand = await withCrew();
  stand.emit(event);
  stand.app.flush();
  return stand;
};

/** §1: a plan card opens a **dialog on the cockpit**, not a full screen over it. What is asserted is the one
 *  thing the old routing could never be: the sidebar still drawn beside the plan, and the plan's second answer
 *  inside the box rather than on a screen of its own. The answers are the **card's** (D6, 2026-09-16), raised a
 *  breath after the plan, so the card is delivered too — a plan alone draws no answers, by design. */
const PLANNED: Stamped = {
  type: 'goal.planned',
  goalId: 'g1',
  line: 'move rate limiting behind one shared middleware',
  // Longer than the box holds, which is the case the dialog exists for: a plan you cannot read to the end of is
  // a plan nobody can approve.
  tasks: Array.from({ length: PLAN_STEPS }, (_, i) => ({ line: `step ${String(i)} of the plan`, mode: 'implement', dependsOn: i === 0 ? [] : [i - 1] })),
  estimate: { ms: 600_000, costUsd: 0.51, tokens: 64_000, from: 12 },
  note: '',
  file: '~/.briefy/plans/g1.md',
  seq: 9100,
  at: 9100,
};

/** The card the daemon raises for the plan, with the answers `harness/plan-card.ts` offers — the one table. */
const PLAN_ASKED: Stamped = { type: 'question.asked', questionId: 'q-plan', text: 'approve the plan', options: PLAN_ANSWERS.map((a) => a.answer), kind: 'plan', input: { tasks: [] }, seq: 9101, at: 9101 };

/** A word only the sidebar draws, and a word only the plan dialog draws. */
const SIDEBAR_WORD = 'repos';
const PLAN_TITLE = 'plan mode · g1';
/** How far down the wheel is spun over the dialog, and where it is pointed. */
const IN_DIALOG = { col: 70, row: 20 } as const;
const WHEEL_DOWN = 65;
const NOTCHES = 4;

export const planChecks = async (): Promise<readonly Check[]> => {
  const stand = await opened(PLANNED);
  const { app, term } = stand;
  stand.emit(PLAN_ASKED);
  app.flush();
  const rows = (): readonly string[] => app.frame();
  const drawn = rows();
  const beside = drawn.some((line) => line.includes(SIDEBAR_WORD)) && drawn.some((line) => line.includes(PLAN_TITLE));
  // The card's own second row, as the asking shape numbers it (`asking.ts`); the legend no longer repeats the digits.
  const inBox = drawn.some((line) => line.includes('2. Yes, manually approve edits'));
  const topLine = (from: readonly string[]): string => from.find((line) => line.includes('of the plan')) ?? '';
  const was = topLine(drawn);
  for (let i = 0; i < NOTCHES; i += 1) term.feed(sgr(WHEEL_DOWN, IN_DIALOG.col, IN_DIALOG.row));
  app.flush();
  const moved = topLine(rows());
  app.quit();
  return [
    { id: 'e77-plan-modal', what: 'a plan opens as a dialog with the sidebar still beside it, and its answers inside the box', ok: beside && inBox, detail: beside ? (inBox ? 'a dialog, and its second answer is a row in it' : 'a dialog with no answers') : 'the cockpit is gone' },
    { id: 'e77-plan-wheel', what: 'the wheel over the dialog moves the dialog, not the pane behind it', ok: was !== '' && moved !== was, detail: `${was.trim().slice(0, DETAIL)} → ${moved.trim().slice(0, DETAIL)}` },
  ];
};

/** Enough of a row to read in a table cell. */
const DETAIL = 34;

/** §1, §6: a card longer than its box scrolls, and **PageDown reads the card, not the pane behind it** (found by
 *  driving it, R27: `globalKey`'s own page keys took them first, so a shell line that ran past the box would not
 *  move at all). What must never scroll out of reach: the risk row, which is why it is pinned under the window. */
export const cardPagesChecks = async (): Promise<readonly Check[]> => {
  const { app, term } = await opened({ ...ASKED, requestId: 'r-long', what: LONG, input: { command: LONG } });
  const row = (): string => app.frame().find((line) => line.includes('src/part-')) ?? '';
  const first = row();
  const risk = app.frame().some((line) => line.includes('irreversible'));
  term.feed(PAGE_DOWN);
  app.flush();
  const paged = row();
  const stillRisk = app.frame().some((line) => line.includes('irreversible'));
  app.quit();
  return [
    { id: 'e77-card-pages', what: 'PageDown reads the card, not the pane behind it', ok: first !== '' && paged !== first, detail: first === '' ? 'the card drew no row of its own' : paged === first ? 'the card did not move' : 'the card moved' },
    { id: 'e77-card-risk', what: 'what it costs is on screen before a single key is pressed', ok: risk, detail: risk ? `under the command${stillRisk ? ', at every scroll' : ', and scrolls with it'}` : 'past the fold — nobody would read it' },
  ];
};

export const cardChecks = async (): Promise<readonly Check[]> => {
  const { app, term, emit, asked } = await opened(ASKED);
  const screen = (): string => app.frame().join('\n');
  const up = screen();
  // The diff pane's own columns hold the change. The dialog is drawn over the middle of the surface, so what is
  // read is the pane's title row and every row of the change under the box: finding the question in any of them
  // is finding it in the pane it must never be in again.
  const diffAt = app.frame().findIndex((line) => line.includes(IN_DIFF));
  const pane = diffAt < 0 ? '' : app.frame().slice(diffAt).map((line) => line.slice(DIFF_FROM)).join('\n');
  term.feed(String.fromCharCode(ESCAPE));
  await sleep(ESCAPE_SETTLE_MS);
  app.flush();
  const hidden = screen();
  term.feed('\r');
  app.flush();
  const again = screen();
  const before = asked.length;
  term.feed('y');
  app.flush();
  const answered = asked.slice(before).find((call) => call.method === 'question.answer')?.params;
  // The daemon's own decision is what closes a card — the client asks, it never decides.
  emit(DECIDED);
  app.flush();
  const gone = screen();
  app.quit();
  return read({ up, pane, hidden, again, gone, answered });
};

/** The diff pane's own first column at the stand's 120 columns, past the sidebar and the work area. */
const DIFF_FROM = 83;

/** Where a hidden card went, said by the pane's own title — or not said at all, which is the worse failure. */
const HIDDEN = 'hidden, and the title says so';
const wentTo = (hidden: string): string => (hidden.includes(TITLE) ? 'still up' : hidden.includes(BACK) ? HIDDEN : 'hidden with nothing saying where it went');

/** The five checks, off the five readings. Split from the driving so neither is a fifteen-branch function. */
const read = (o: { readonly up: string; readonly pane: string; readonly hidden: string; readonly again: string; readonly gone: string; readonly answered: unknown }): readonly Check[] => {
  const sent = JSON.stringify(o.answered ?? 'nothing sent');
  const closed = !o.gone.includes(TITLE);
  const back = o.again.includes(TITLE);
  const went = wentTo(o.hidden);
  return [
    { id: 'e77-card-modal', what: 'a card opens as a dialog, with what it may cost on a row of its own', ok: o.up.includes(TITLE) && o.up.includes('irreversible') && o.up.includes('esc hide'), detail: o.up.includes(TITLE) ? 'a dialog, its risk row and esc hide' : 'no dialog' },
    { id: 'e77-card-not-diff', what: 'the diff pane holds the change and never the question', ok: o.pane !== '' && !o.pane.includes('is asking'), detail: o.pane === '' ? 'no diff pane' : 'the pane is the change alone' },
    { id: 'e77-card-hides', what: 'Esc hides the card and the worker’s pane says how to get it back', ok: went === HIDDEN, detail: went },
    { id: 'e77-card-reopens', what: '⏎ on an empty composer brings a hidden card back', ok: back, detail: back ? 'back' : 'still hidden' },
    { id: 'e77-card-answers', what: '`y` answers the card, and the daemon’s decision closes the dialog', ok: sent === JSON.stringify({ questionId: REQUEST_ID, answer: 'allow' }) && closed, detail: `${sent} · ${closed ? 'closed' : 'still up'}` },
  ];
};
