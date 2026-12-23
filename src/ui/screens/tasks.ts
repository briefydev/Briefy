// The tasks screen and the permission card (§4a S4, S5). Slots, not agents: the number four is an invariant, and
// the gauge in the header is that invariant made visible. Grouping is exhaustive — failed is never drawn under
// done, queued never under working — and a card is a tinted band in the flow, never a window over it.
import { GLYPH } from '../../core/glyphs.js';
import { between, build, cellsWide, clipWords, padEnd, type Builder } from '../paint/lay.js';
import { burn, gauge, levels } from '../paint/meters.js';
import { c, owned, p, row, widthOf, type Cell, type Ink, type Row, type Screen } from '../paint/model.js';
import { GLYPHS, groupRule, rightAt, RIGHT, RULE_TO, widthOr, type Hint } from './parts.js';
import { ADAPTER } from './adapter.js';

/** The columns every task row shares, so rows compare by eye without being read. */
const GLYPH_AT = 2;
const ID_AT = 4;
const BRIEF_AT = 9;
const MID_AT = 42;
const TITLE_MIN = 1;
const SUB_AT = 6;
const SUB_TEXT = 8;
const LABEL = 5;
const CARD_AT = 3;
const SLOT_CELLS = 4;

/** Every state a row can be in has a group of its own, and a group is never a home for a state that does not
 *  belong to it: `failed` under `done` is how a task that died reads as one that worked (§13). */
export type Group = 'needs you' | 'working' | 'queued' | 'ready' | 'failed' | 'done';

/** `ready` sits above `queued`: work awaiting your decision outranks work not started (the owner, 2026-08-31). */
export const GROUPS: readonly Group[] = ['needs you', 'working', 'ready', 'queued', 'failed', 'done'];

/** The ink each state wears (plan.md 31.3): queued is `t4`, the quietest step — work that has not started is
 *  the one thing on a list that should not catch the eye. One table, read by S4 and by the floor's rail. */
/** herdr's state hues (T17): what needs you is red, working is yellow, finished — ready or done — is teal. The
 *  graph reads this table too, so the two screens cannot drift (R7). */
export const GROUP_INK: Readonly<Record<Group, Ink>> = { 'needs you': 'fail', working: 'busy', queued: 't4', ready: 'teal', failed: 'fail', done: 'teal' };
/** What the rule calls a group: `ready` alone was read as "finished", when the row is waiting on your /merge. */
const GROUP_LABEL: Readonly<Record<Group, string>> = { 'needs you': 'needs you', working: 'working', queued: 'queued', ready: 'ready to take', failed: 'failed', done: 'done' };
export const GROUP_GLYPH: Readonly<Record<Group, string>> = { 'needs you': GLYPH.needsYou, working: GLYPH.working, queued: GLYPH.queued, ready: GLYPH.take, failed: GLYPH.failed, done: GLYPH.done };

export type Task = {
  readonly id: string;
  readonly brief: string;
  readonly group: Group;
  /** What is true about it now — the state that refused it, the model on it — in the middle column. */
  readonly mid: readonly Cell[];
  /** Elapsed and spend, right-aligned — inked by the row, because a queued task has spent nothing. */
  readonly right: readonly Cell[];
  /** What it is doing, one level in, with its own instrument. */
  readonly sub?: { readonly text: string; readonly right: readonly Cell[] };
  readonly focused?: boolean;
  /** A row that is context rather than the subject: every ink steps back one. */
  readonly muted?: boolean;
  /** The glyph and ink this frame, where motion has its say (UITodo C3, C5): a working glyph mid-turn, a
   *  queued one mid-breath, a state change flashing. Absent, the group's own. */
  readonly mark?: { readonly glyph: string; readonly ink: Ink };
};

/** The row's glyph and its ink: motion's, when it has a say this frame, else the group's own. */
const markOf = (t: Task): { readonly glyph: string; readonly ink: Ink } => t.mark ?? { glyph: GROUP_GLYPH[t.group], ink: GROUP_INK[t.group] };

type TaskColumns = { readonly brief: number; readonly mid: number };

/** Keep the instruments' existing room, growing it only for time and spend. Middle facts clip within it;
 *  measure the whole list once so a short title or a longer reason cannot move the other rows' columns. */
const columnsOf = (tasks: readonly Task[], to: number): TaskColumns => {
  const brief = tasks.reduce((n, t) => Math.max(n, ID_AT + widthOf(`#${t.id}`) + 1), BRIEF_AT);
  const details = tasks.reduce((n, t) => Math.max(n, cellsWide(t.right) + 1), 0);
  const reserve = tasks.some((t) => t.mid.length > 0) ? Math.max(RIGHT - MID_AT, details) : details;
  return { brief, mid: Math.max(brief + TITLE_MIN + 1, to - reserve) };
};

/** One task, one row: glyph, id, brief, what is true about it, what it has spent. A muted row is context for
 *  something else on the screen — a card, a popup — and every ink on it steps back one. */
export const taskRow = (t: Task, to: number = RIGHT, columns: TaskColumns = columnsOf([t], to)): Row => {
  const b = build(t.focused === true ? 'focus' : 'base');
  const lead = t.focused === true ? b.put('plain', ' ').put('bar', '▌') : b.pad(GLYPH_AT);
  const mark = markOf(t);
  lead
    .put(mark.ink, mark.glyph)
    .at(ID_AT)
    .put(t.muted === true ? 't3' : 't1', `#${t.id}`)
    .at(columns.brief)
    .put(t.muted === true ? 't3' : 't2', clipWords(t.brief, columns.mid - columns.brief - 1));
  const mid = t.mid.length === 0 ? lead : lead.at(columns.mid);
  for (const cell of between(t.mid, 0, Math.max(0, to - cellsWide(t.right) - 1 - columns.mid))) mid.cell(cell);
  return owned(rightAt(mid, t.right, t.focused === true ? 'focus' : 'base', to), { kind: 'task', id: t.id });
};

/** ` └ npm test -- parse                      context ▰▱▱▱▱▱▱▱` — what it is doing, and how full it is. */
const subRow = (t: Task, sub: NonNullable<Task['sub']>, to: number): Row =>
  owned(rightAt(build('base').pad(SUB_AT).put('t4', '└').at(SUB_TEXT).put('t3', sub.text), sub.right, 'base', to), { kind: 'task', id: t.id });

const taskRows = (t: Task, to: number, columns?: TaskColumns): readonly Row[] => [taskRow(t, to, columns), ...(t.sub === undefined ? [] : [subRow(t, t.sub, to)])];

export type Tasks = {
  readonly repo: string;
  readonly slots: { readonly busy: number; readonly of: number };
  /** The review places, beside the workers' (`core/semaphore.ts Lane`): absent while no review runs or waits. */
  readonly reviews?: { readonly busy: number; readonly of: number };
  readonly today: string;
  /** The width this screen is drawn at. The spec's margin when nothing says otherwise. */
  readonly width?: number;
  readonly groups: readonly { readonly group: Group; readonly note: readonly Cell[]; readonly right: string; readonly tasks: readonly Task[] }[];
};

type PlacesShown = { readonly busy: number; readonly of: number };
/** The gap between two of the header's facts, with their gauges drawn and without. */
const DRAWN_GAP = 4;
const BARE_GAP = 2;

/** How a lane's places are said: as a gauge beside their number, or as the number alone. */
type Form = 'gauge' | 'number';

/** One lane's places, in `form`. */
const placeCells = (name: string, places: PlacesShown, form: Form): readonly Cell[] => {
  const number = c('t2', `${String(places.busy)}/${String(places.of)}`);
  if (form === 'number') return [c('t3', name), p(' '), number];
  const shape = gauge(places.busy / places.of, SLOT_CELLS);
  const on = shape.replaceAll('▱', '');
  return [c('t3', name), p(' '), c('accent', on), c('t4', shape.slice(on.length)), p(' '), number];
};

/** What the header says right of its title: the workers' places, the reviews' beside them, and today's spend. */
const headFacts = (v: Tasks, form: Form): readonly (readonly Cell[])[] => [
  placeCells('slots', v.slots, form),
  ...(v.reviews === undefined ? [] : [placeCells('reviews', v.reviews, form)]),
  [c('t3', 'today'), p(' '), c('t2', v.today)],
];

/** Facts packed onto lines in order: `first` columns on the title's line, `to` on each line after it. */
const factLines = (facts: readonly (readonly Cell[])[], first: number, to: number): readonly (readonly Cell[])[] => {
  const lines: (readonly Cell[])[] = [];
  let line: readonly Cell[] = [];
  let room = first;
  for (const fact of facts) {
    const next = line.length === 0 ? fact : [...line, p(' '.repeat(BARE_GAP)), ...fact];
    if (cellsWide(next) <= room) {
      line = next;
      continue;
    }
    // The title's line may be left with none: a fact never pushes the title off its row.
    lines.push(line);
    line = fact;
    room = to;
  }
  return [...lines, line];
};

const title = (v: Tasks): Builder => build('raise').put('plain', ' ').put('t1', 'tasks').put('plain', '  ').put('t3', v.repo);

/** The title with its facts on the right. Where they do not fit at this width the gauges go, as their numbers say the
 *  same; where the numbers still do not fit, the facts wrap onto rows of their own, so nothing is ever cut. */
const header = (v: Tasks): readonly Row[] => {
  const to = widthOr(v.width);
  // `rightAt` keeps one column between the title and its facts.
  const first = to - title(v).width() - 1;
  const drawn = headFacts(v, 'gauge').flatMap((fact, i) => (i === 0 ? fact : [p(' '.repeat(DRAWN_GAP)), ...fact]));
  if (cellsWide(drawn) <= first) return [rightAt(title(v), drawn, 'raise', to)];
  const lines = factLines(headFacts(v, 'number'), first, to - 1);
  return lines.map((line, i) => rightAt(i === 0 ? title(v) : build('raise'), line, 'raise', to));
};

/** S4 — tasks, needs-you first: every group its own section, and nothing hidden in the wrong one. */
export const tasksScreen = (v: Tasks): Screen => {
  const columns = columnsOf(v.groups.flatMap((g) => g.tasks), widthOr(v.width));
  return {
    id: 'S4',
    name: 'briefy — tasks',
    rows: [
      ...header(v),
      ...v.groups.flatMap((g, i) => [
        ...(i === 0 ? [row('base', [p(' ')])] : []),
        groupRuleWithNote(g),
        ...g.tasks.flatMap((t) => taskRows(t, widthOr(v.width), columns)),
        ...(i === v.groups.length - 1 ? [] : [row('base', [p(' ')])]),
      ]),
    ],
  };
};

/** S4 in `rows` rows. Where it is taller, its last row counts the tasks under the cut: `folded` is what is drawn, and
 *  `all` the same groups before any fold, as a group whose rule is cut off says nothing of what it folded. */
export const tasksWithin = (all: Tasks, folded: Tasks, rows: number): readonly Row[] => {
  const drawn = tasksScreen(folded).rows;
  if (drawn.length <= rows) return drawn;
  const kept = drawn.slice(0, Math.max(0, rows - 1));
  const shown = new Set(kept.flatMap((r) => (r.hit?.kind === 'task' ? [r.hit.id] : [])));
  const ruled = new Set(kept.flatMap((r) => (r.hit?.kind === 'group' ? [r.hit.group] : [])));
  const below = [...folded.groups.filter((g) => ruled.has(g.group)), ...all.groups.filter((g) => !ruled.has(g.group))].flatMap((g) => g.tasks).filter((t) => !shown.has(t.id)).length;
  return [...kept, row('base', [p(' '), c('t4', GLYPHS.fold), p(' '), c('t3', `${String(below)} more below`)])];
};

/** A group's rule can carry a note — `done ▸ 2 folded` — and a total on the right. */
const groupRuleWithNote = (g: Tasks['groups'][number]): Row => owned(ruleOf(g), { kind: 'group', group: g.group });

const ruleOf = (g: Tasks['groups'][number]): Row => {
  if (g.note.length === 0 && g.right === '') return groupRule(GROUP_LABEL[g.group], GROUP_INK[g.group]);
  const b = build('base').put('plain', ' ').put(GROUP_INK[g.group], GROUP_LABEL[g.group]).put('plain', ' ');
  for (const cell of g.note) b.put(cell.ink, cell.text);
  const withRule = b.put('plain', g.note.length === 0 ? '' : ' ').put('t4', '─'.repeat(Math.max(1, RULE_TO - b.width() - g.right.length - GLYPH_AT)));
  return g.right === '' ? withRule.row() : withRule.endAt(RIGHT, 't3', g.right).row();
};

/** As much of the room as an overlay leaves above it: the header, each group's rule, and its tasks — nothing
 *  focused, because the keyboard is in the overlay now, and no sub-rows, because they are the first thing the
 *  room loses when it is clipped. */
export const roomRows = (v: Tasks, rows: number): readonly Row[] => {
  const columns = columnsOf(v.groups.flatMap((g) => g.tasks), widthOr(v.width));
  return [...header(v), ...v.groups.flatMap((g) => [groupRuleWithNote(g), ...g.tasks.map((t) => taskRow({ ...t, focused: false }, widthOr(v.width), columns))])].slice(0, rows);
};

export type Card = {
  readonly above: readonly Task[];
  readonly id: string;
  /** Who is asking, for the card that belongs to no task yet: `codex-5 asks`, never `# asks` (R27). */
  readonly who?: string;
  /** The repo that asked, when it is not the one this session is in (17.1): `#12 asks · p-limit`. */
  readonly from?: string;
  readonly elapsed: string;
  readonly fields: readonly { readonly label: string; readonly value: readonly Cell[] }[];
  readonly choices: readonly Choice[];
  /** One quiet line under the choices: the card also takes words. */
  readonly hint?: string;
  readonly below: readonly Task[];
};

const fieldRow = (f: Card['fields'][number]): Row => row('warn', [p('   '), c('t3', padEnd(f.label, LABEL)), p(' '), ...f.value]);

/** A choice is a key and what it does; the quiet ones are the two that only show you something. `cost` is what
 *  taking it costs you, drawn under the row you are on — the same fact the floor's dock draws (R29: a card that
 *  names its consequences must name them wherever it is answered, not only on the floor). */
export type Choice = Hint & { readonly quiet?: boolean; readonly focused?: boolean; readonly cost?: string };

/** `#14 asks` when the card belongs to a task; the asker's own name when it does not — `# asks` named nothing,
 *  which read as a broken screen (R27, the owner's screenshot). */
const askRow = (v: Card): Row => {
  const b = build('warn').put('plain', ' ').put('warn', GLYPH.needsYou).put('plain', ' ').put('t1', `${v.id === '' ? (v.who === '' || v.who === undefined ? 'briefy' : v.who) : `#${v.id}`} asks`);
  if (v.from !== undefined && v.from !== '') b.put('t3', ' · ').put('t2', v.from);
  return b.endAt(RIGHT, 't3', v.elapsed).row();
};

/** The choices: a key, what it does, the one the arrows are on barred — and, for `always`, how far it reaches. */
const choiceRow = (choices: readonly Choice[]): Row => {
  const b = build('warn').pad(CARD_AT);
  choices.forEach((h, i) => {
    const lead = h.key === '' ? b.pad(1) : b.pad(i === 0 ? 0 : CARD_AT).put(h.focused === true ? 'bar' : 'accent', h.focused === true ? `▌${h.key}` : h.key).put('plain', ' ');
    lead.put(h.focused === true ? 't1' : h.quiet === true ? 't3' : 't2', h.label);
  });
  return b.row();
};

/** What the row you are on costs you, under the choices — the same fact the floor's dock draws, on the surface
 *  the room answers from. Only the focused one, and only when it named a cost: a consequence beside every row
 *  is a column, and this card is a sentence (R29 · §12). */
const costRow = (choices: readonly Choice[]): readonly Row[] => {
  const on = choices.find((h) => h.focused === true && h.cost !== undefined && h.cost !== '');
  return on === undefined ? [] : [row('warn', [p(' '.repeat(CARD_AT + CARD_AT)), c('t3', on.cost ?? '')])];
};

/** S5 — a permission card: inline, never modal; the tasks above and below keep streaming. */
export const cardScreen = (v: Card): Screen => ({
  id: 'S5',
  name: 'briefy — card',
  rows: [
    ...v.above.flatMap((t) => taskRows(t, RIGHT)),
    row('base', [p(' ')]),
    askRow(v),
    ...v.fields.map(fieldRow),
    row('warn', [p(' ')]),
    choiceRow(v.choices),
    ...costRow(v.choices),
    ...(v.hint === undefined ? [] : [row('warn', [p('   '), c('t4', v.hint)])]),
    row('base', [p(' ')]),
    ...v.below.flatMap((t) => taskRows(t, RIGHT)),
  ],
});

/** The spec's own scenario (§4a S4, S5): five groups, one of them empty and folded. */
const BUSY = 2;
const SLOTS = 4;

const NEEDS_TASK: Task = { id: '12', brief: 'rate limit the upload endpoint', group: 'needs you', focused: true, mid: [c('fail', 'gate refused'), p(' '), c('plan', 'deps')], right: [c('t2', '2m11s  $0.08')] };

export const WORKING_TASK: Task = {
  id: '14',
  brief: 'table tests for the parser',
  group: 'working',
  mid: [c('t3', 'codex'), p(' '), c('meter', burn(levels('0134')))],
  right: [c('t2', '0m22s  $0.02')],
  sub: { text: 'npm test -- parse', right: [c('t3', 'context'), p(' '), c('accent', '▰'), c('t4', '▱▱▱▱▱▱▱')] },
};

export const TASKS_DEMO: Tasks = {
  repo: 'p-map',
  slots: { busy: BUSY, of: SLOTS },
  today: '$0.24',
  groups: [
    {
      group: 'needs you',
      note: [],
      right: '',
      tasks: [NEEDS_TASK],
    },
    {
      group: 'working',
      note: [],
      right: '',
      tasks: [WORKING_TASK],
    },
    // Finished work waits for the take: the row names the branch you /merge, above queued (2026-08-31).
    { group: 'ready', note: [], right: '', tasks: [{ id: '11', brief: 'extract the rate limiter', group: 'ready', mid: [c('t3', 'briefy/task-11')], right: [c('t2', '3m10s  $0.11')] }] },
    { group: 'queued', note: [], right: '', tasks: [{ id: '15', brief: 'update deps.md', group: 'queued', muted: true, mid: [c('t4', 'waiting on #12')], right: [c('t4', '—      —')] }] },
    { group: 'done', note: [c('t4', GLYPHS.fold), p(' '), c('t3', '2 folded')], right: '5m32s  $0.14', tasks: [] },
  ],
};

export const CARD_DEMO: Card = {
  above: [{ id: '12', brief: 'rate limit the upload endpoint', group: 'working', muted: true, mid: [], right: [c('t3', 'still running')] }],
  id: '14',
  elapsed: '0m04s',
  fields: [
    { label: 'run', value: [c('t1', 'npm install --save-dev vitest-mock-extended')] },
    { label: 'in', value: [c('t2', "this task's worktree")] },
    { label: 'why', value: [c('warn', '"the test needs a typed mock for the storage client"')] },
    { label: 'reach', value: [c('t2', 'writes package.json and node_modules'), p(' '), c('t3', '· in this worktree only')] },
  ],
  choices: [
    { key: 'y', label: 'once' },
    { key: 'a', label: 'always' },
    { key: '', label: '· npm install · this repo', quiet: true },
    { key: 'n', label: 'no' },
    { key: 'v', label: 'diff', quiet: true },
    { key: 'e', label: 'edit', quiet: true },
  ],
  below: [{ id: '16', brief: 'rename the config loader', group: 'working', muted: true, mid: [c('t3', ADAPTER), p(' '), c('meter', burn(levels('2456')))], right: [c('t3', '0m48s')] }],
};
