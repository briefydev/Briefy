// S1 — the default screen: a line becomes a task (§4a). The spine ties one turn together, and the compiled block
// is the product made visible — which standing constraints apply here, and how each one will be enforced.
import type { Fill } from '../usage.js';
import { build, cellsWide, widest } from '../paint/lay.js';
import { levels } from '../paint/meters.js';
import { c, p, row, type Cell, type Row, type Screen } from '../paint/model.js';
import { ADAPTER } from './adapter.js';
import { composer, GLYPHS, hints, instruments, rightAt, RIGHT, spine, turnOpen, type Hint } from './parts.js';
import { taskRow, type Task } from './tasks.js';
import { wrapRuns } from './wrap.js';

/** Where a constraint's name, its text and its enforcement sit inside the compiled block. */
const NAME_AT = 6;
const TEXT_AT = 18;
const DONE_AT = 18;
const GAP = 3;
/** Margin, spine and padding are retained on each wrapped row. */
const SPINE_CELLS = 3;

/** What the task's own row shows of its spend: the numbers, without the columns they sit in. */
type Gauges = { readonly context: Fill; readonly burn: readonly number[]; readonly tokens: string; readonly spend: string };

type Constraint = { readonly name: string; readonly text: string; readonly how: readonly string[] };

/** `task` is the line as the router compiled it, shown only when that differs from what was typed. */
export type Compiled = { readonly tasks: number; readonly constraints: readonly Constraint[]; readonly doneWhen: readonly string[]; readonly task?: string };

export type Turn = {
  readonly repo: string;
  readonly branch: string;
  readonly clean: string;
  readonly constraints: string;
  readonly spend: string;
  readonly you: { readonly text: string; readonly at: string };
  readonly compiled: Compiled;
  readonly task: Task & { readonly where: string; readonly doing: string; readonly instruments: Gauges };
  readonly hints: readonly Hint[];
  readonly slots: string;
};

/** The one raised band on the screen: who you are talking to, which repo, and what it has cost so far. */
const banner = (v: Turn): Row =>
  rightAt(
    build('raise').put('bar', '▌').put('plain', ' ').put('t1', 'briefy').put('plain', '  ').put('t3', v.repo),
    [c('t3', v.branch), p(' '), c('ok', GLYPHS.check), p(' '), c('t3', v.clean), p('   '), c('t3', v.constraints), p('   '), c('t2', v.spend)],
    'raise',
  );

/** How each constraint will be enforced sits in its own column, measured off the widest constraint in the
 *  block — three enforcement labels that do not line up are three facts you have to read one at a time. */
const constraintRow = (k: Constraint, o: { readonly textAt: number; readonly how: number }): Row =>
  (k.name === '' ? build('base').put('plain', ' ').put('t4', GLYPHS.turnMid) : build('base').put('plain', ' ').put('t4', GLYPHS.turnMid).at(NAME_AT).put('plan', k.name))
    .at(o.textAt)
    .put('t2', k.text)
    .at(o.how)
    .put('t4', '·')
    .put('plain', ' ')
    .put('ok', k.how.join(' '))
    .row();

/** The block a line compiled to. The two spine rows are *separators*, so a task with no standing constraints
 *  drew two of them in a row with nothing between — a blank fringe the drawn spec never shows, because the
 *  spec's own fixture always has constraints (found by E66, which watches a real stream instead). One separator
 *  when there is nothing to separate. */
export const compiledRows = (v: Compiled, width?: number): readonly Row[] => {
  // The daemon's own event names no constraint, so the text takes the name's column rather than a blank one.
  const textAt = v.constraints.every((k) => k.name === '') ? NAME_AT : TEXT_AT;
  const how = textAt + widest(v.constraints.map((x) => x.text)) + GAP;
  const rows = [
    row('base', [p(' '), c('t4', GLYPHS.turnTee), p('  '), ...tee(v, width)]),
    spine(GLYPHS.turnMid, []),
    ...(v.task === undefined ? [] : [labelled('task', v.task), spine(GLYPHS.turnMid, [])]),
    ...(v.constraints.length === 0 ? [] : [...v.constraints.map((k) => constraintRow(k, { textAt, how })), spine(GLYPHS.turnMid, [])]),
    labelled('done-when', v.doneWhen.join('      ')),
  ];
  return width === undefined ? rows : rows.flatMap((r) => {
    const lead = r.cells.slice(0, SPINE_CELLS);
    return wrapRuns(r.cells.slice(lead.length), Math.max(1, width - cellsWide(lead))).map((part, i) => row('base', [...lead.map((cell) => i > 0 && cell.text === GLYPHS.turnTee ? c('t4', GLYPHS.turnMid) : cell), ...part]));
  });
};

/** ` │    done-when   npm test → 0` — a label in the name column, its value in the text column. */
const labelled = (label: string, text: string): Row => build('base').put('plain', ' ').put('t4', GLYPHS.turnMid).at(NAME_AT).put('t3', label).at(DONE_AT).put('t2', text).row();

/** `⏺ compiled                       1 task · 3 constraints` — what the line turned into, before anything runs. */
const tee = (v: Compiled, to: number = RIGHT): readonly Cell[] => {
  const right = `${String(v.tasks)} task · ${String(v.constraints.length)} constraints`;
  const b = build('base').put('accent', GLYPHS.tool).put('plain', ' ').put('t1', 'compiled');
  const lead = ' '.repeat(Math.max(1, to - b.width() - right.length - GLYPH_LEAD));
  return [...b.row().cells, p(lead), c('t3', right)];
};

/** The left margin, spine and two spaces before the tee's own cells. */
const GLYPH_LEAD = 4;

export const turnScreen = (v: Turn): Screen => ({
  id: 'S1',
  name: 'briefy — p-map',
  rows: [
    banner(v),
    row('base', [p(' ')]),
    turnOpen('you', v.you.at),
    spine(GLYPHS.turnMid, [c('t2', v.you.text)]),
    spine(GLYPHS.turnMid, []),
    ...compiledRows(v.compiled),
    spine(GLYPHS.turnClose, []),
    row('base', [p(' ')]),
    taskRow(v.task),
    row('focus', [p('   '), c('t3', v.task.where), ...whereGap(v.task.where, v.task.doing), c('t3', v.task.doing)]),
    instruments({ surface: 'focus', indent: WHERE_AT, gap: GAP, ...v.task.instruments, pct: 't3' }),
    row('base', [p(' ')]),
    composer([c('t1', GLYPHS.cursor)]),
    hints(v.hints, [c('t3', v.slots)]),
  ],
});

/** Where the worker is, then what it is doing, in two columns of one row. */
const WHERE_AT = 3;
const whereGap = (where: string, doing: string): readonly Cell[] => [p(' '.repeat(Math.max(1, RIGHT - WHERE_AT - where.length - doing.length)))];

const CONTEXT = 0.1875;
/** Six samples of burn is what fits beside the gauge on the task's own row. */
const BURN_SAMPLES = '013456';
const TOKENS = '12.4k tok';

export const TURN_DEMO: Turn = {
  repo: 'p-map',
  branch: 'main',
  clean: 'clean',
  constraints: '4 constraints',
  spend: '$0.42',
  you: { text: 'add rate limiting to the upload endpoint', at: '14:02' },
  compiled: {
    tasks: 1,
    constraints: [
      { name: 'auth-types', text: 'never widen an existing public type', how: ['pinned', 'check'] },
      { name: 'test-shape', text: 'every handler needs a table-driven test', how: ['pinned', 'check'] },
      { name: 'deps', text: 'no new deps without a note in deps.md', how: ['pinned', 'hook'] },
    ],
    doneWhen: ['npm test → 0', 'package.json unchanged'],
  },
  task: {
    id: '12',
    brief: 'rate limit the upload endpoint',
    group: 'working',
    focused: true,
    mid: [],
    right: [c('t2', '1m04s')],
    where: `${ADAPTER} · sonnet-5 · slot 2`,
    doing: 'editing src/routes/upload.ts',
    instruments: { context: { share: CONTEXT, used: '', window: '' }, burn: levels(BURN_SAMPLES), tokens: TOKENS, spend: '$0.08' },
  },
  hints: [
    { key: '⌥T', label: 'tasks' },
    { key: '⌥R', label: 'review' },
    { key: '^K', label: 'deck' },
    { key: '?', label: 'keys' },
  ],
  slots: '2/4 slots',
};
