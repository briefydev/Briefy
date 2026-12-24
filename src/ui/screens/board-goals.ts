// The board's rows for what is no task yet (the owner, 2026-10-23: a goal sat ~50 s planning while the board said
// "nothing running", and its plan card waited while it said "nothing needs you"): a goal's plan card under needs you; a
// goal its planner is on under running, its clock ticking.
// Both open in the chat (`keymap-board.ts`), where the card and the planning line are.
import { heldDue } from '../paint/living.js';
import { bold, c, type Cell } from '../paint/model.js';
import { inkOf } from '../theme.js';
import { markOf } from './cockpit-sidebar.js';
import type { BoardRow } from './board-model.js';
import type { FrameInput } from './frame.js';
import type { PlanningGoal, ReadyGoal } from './planning-goals.js';
import { answersOf } from '../card-model.js';
import { forTask } from '../offer.js';
import type { Question } from '../state.js';
import { titleOf as workTitle } from '../work-title.js';
import { momentOf } from './live.js';
import { boardMark } from './board-cells.js';
import { boardClock } from './board-inspector.js';
import { cardShown, viewShown } from '../modal-stack.js';
import { repoCalled } from '../repo-name.js';
import { plural } from '../../core/words.js';

const SEP = ' · ';
/** A card's title: its first line — a plan's card its goal's own words, out of `plan for "…"`, so the row never reads
 *  `plan plan for` — and its shape after them. The words' closing quote goes with the opening one (walk 3, 2026-11-28:
 *  `… (write all links as JSON or CSV)" — 2 tasks, 1 can start now`: only a quote at the line's very end was taken). */
const PLAN_FOR = /^plan for "(.*)"(?=$| — )(.*)$/u;
const cardTitle = (text: string): { readonly words: string; readonly shape: string } => {
  const first = text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  const m = PLAN_FOR.exec(first);
  return m === null ? { words: first, shape: '' } : { words: m[1] ?? '', shape: m[2] ?? '' };
};

/** **A goal's row says the title the chat says** (the sixth walk, 2026-11-29: the chat said `add a search command and an
 *  export command`, the board's row `add a search command (find links by…`, read off the raw ask): `work-title.ts`'s one
 *  title, and the row's own words only where no title is held. */
const goalTitle = (f: FrameInput, goalId: string | undefined, raw: string): string =>
  (goalId === undefined ? '' : workTitle(goalId, { tasks: f.live.tree.tasks, goals: f.conversation.screen.names })) || raw;

/** The goal whose open dialog owns its answer controls. The board cache reads the same identity. */
export const goalCardOnTop = (f: FrameInput): string | undefined => {
  if (f.question?.kind !== 'plan') return undefined;
  return cardShown(f) !== null || viewShown(f)?.kind === 'plan' ? f.question.questionId : undefined;
};

/** What a card's row is called: its goal's plan, the task that asked, or the chat it is answered in. */
const calledOf = (q: Question): string => (q.kind === 'plan' ? 'plan' : q.taskId === undefined ? 'chat' : `#${q.taskId}`);

/** **Every open card is on the board**: a goal's plan, a command of the chat's, a question of Briefy's each wait on you as
 *  a task's card does — which rides its task's row (`answer`), where the board has one. Only a plan is answered here: any
 *  other card asks about more than its row shows, such as a command, so its row brings the card up instead. */
const cardRows = (f: FrameInput, answering: string | undefined): readonly BoardRow[] =>
  f.conversation.screen.questions.flatMap((q): BoardRow[] => {
    if (q.taskId !== undefined && f.live.tree.tasks[q.taskId] !== undefined) return [];
    const mark = boardMark('card', undefined, momentOf(f.live), markOf('blocked', f.ui.marks));
    const card = cardTitle(q.text);
    const called = calledOf(q);
    const title = `${goalTitle(f, q.goalId, card.words)}${card.shape}`;
    const kept = q.goalId === undefined ? '' : keptWord(f, { goalId: q.goalId, line: `${card.words}${card.shape}` });
    // Its open dialog owns the answers: repeating them here makes a click on the first label dismiss that dialog.
    return [{ key: q.questionId, section: 'needs you', kind: 'card', mark, id: called, title, word: c('warn', 'asks you'), head: [bold(c(inkOf('text'), called)), c(inkOf('overlay1'), `${SEP}asks you`)], body: kept === '' ? title : `${title}${SEP}you said: ${kept}`, answers: q.kind !== 'plan' || answering === q.questionId ? [] : answersOf(q), chips: [], opens: '', loud: true }];
  });

const planningRow = (f: FrameInput, g: PlanningGoal): BoardRow => {
  // Its clock and its mark run between frames (`paint/moving.ts`), as a running task's do (the alive design, 2026-10-23).
  const moving = heldDue(() => c('t4', boardClock(g.since, f.live.now)));
  const word: Cell = moving.value;
  const step = g.step === '' ? 'planning' : g.step;
  const kept = keptWord(f, g);
  return {
    key: g.goalId,
    section: 'running',
    kind: 'planning',
    mark: boardMark('planning', undefined, momentOf(f.live), markOf('starting', f.ui.marks)),
    id: g.goalId,
    title: goalTitle(f, g.goalId, g.line),
    word: c('t3', g.checking === true ? 'testing' : 'drafting'),
    time: { ...word, ink: 't4' },
    ...(Number.isFinite(moving.asked) ? { wordDue: moving.asked, headDue: moving.asked } : {}),
    head: [bold(c(inkOf('text'), g.goalId)), c(inkOf('overlay1'), `${SEP}${g.checking === true ? 'checking' : 'planning'}${SEP}`), { ...moving.value, ink: inkOf('overlay1') }],
    body: kept === '' ? step : `${step}${SEP}you said: ${kept}`,
    chips: [],
    opens: '',
    loud: false,
  };
};

/** **The newest word kept on a goal** (one fact, every surface): the last line of its owner words as `goal.owner` last
 *  said them (`live-worker.ts owners`) — a settled conflict, plan feedback, `/tell gN` — read by its own goal's id;
 *  '' where nothing was kept beyond the line it was filed with. */
const keptWord = (f: FrameInput, g: Pick<PlanningGoal, 'goalId' | 'line'>): string => {
  const last = (f.watched.owners?.[g.goalId] ?? '').split('\n').map((l) => l.trim()).filter((l) => l !== '').at(-1) ?? '';
  return last === g.line.trim() ? '' : last;
};

/** **A goal done and waiting on your merge** (the first-time walk, 2026-11-28: "Needs you 0" while the one thing left was
 *  `/merge g1`): its tasks land with it, so they are off the board (`board-waits.ts landsElsewhere`) and the goal is the
 *  row — its own words, `ready`, and the moves a finished task's row offers, off the same table (`offer.ts forTask`). It
 *  runs nothing: no clock, and it is never counted as work. */
const readyRow = (f: FrameInput, g: ReadyGoal): BoardRow => {
  const title = goalTitle(f, g.goalId, g.line) || g.goalId;
  return {
    key: g.goalId,
    section: 'needs you',
    kind: 'ready',
    mark: boardMark('ready', undefined, momentOf(f.live), markOf('done', f.ui.marks)),
    id: g.goalId,
    title,
    word: c('ok', 'ready'),
    head: [bold(c(inkOf('text'), g.goalId)), c(inkOf('overlay1'), `${SEP}ready to merge`)],
    body: `${title}${SEP}done and checked: its work waits on its branch until you merge it`,
    chips: forTask(g.goalId, { taskId: g.goalId, state: 'done', paused: false }),
    opens: '',
    loud: true,
  };
};

/** **Another repo waits on you**: one row for each, by its name, so `Needs you` is true of the person and not of this repo
 *  alone. Its cards are its own windows' to open: the row is the way there. */
const elsewhereRows = (f: FrameInput): readonly BoardRow[] => {
  const counts = new Map<string, number>();
  for (const { repo } of f.conversation.screen.elsewhere) if (repo !== undefined) counts.set(repo, (counts.get(repo) ?? 0) + 1);
  return [...counts].map(([repo, n]) => {
    const name = repoCalled(repo, f.extra.repos);
    return {
      key: repo, repo, section: 'needs you', kind: 'elsewhere', mark: boardMark('elsewhere', undefined, momentOf(f.live), markOf('blocked', f.ui.marks)),
      id: 'repo', title: name, word: c('warn', 'asks you'), head: [bold(c(inkOf('text'), name)), c(inkOf('overlay1'), `${SEP}asks you`)],
      body: `${plural(n, 'card')} open in ${name}: go there to answer`, chips: [{ key: 'o', label: 'Go there', line: `/repo ${repo}` }], opens: '', loud: true,
    };
  });
};

/** The rows of what is no task yet: the loose cards and the goals ready to merge first among what needs you, the goals
 *  being planned among what runs. */
export const goalRows = (f: FrameInput): { readonly cards: readonly BoardRow[]; readonly planning: readonly BoardRow[] } => ({
  cards: [...cardRows(f, goalCardOnTop(f)), ...Object.values(f.watched.ready ?? {}).map((g) => readyRow(f, g)), ...elsewhereRows(f)],
  planning: Object.values(f.watched.goals ?? {}).map((g) => planningRow(f, g)),
});
