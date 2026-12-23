// S1 — the default screen: a line becomes a task (§4a). The spine ties one turn together, and the block under your line
// says which task it was filed as, what that task is held to and what says it is done.
import type { Fill } from '../usage.js';
import { build, type Builder } from '../paint/lay.js';
import { levels } from '../paint/meters.js';
import { c, p, row, type Cell, type Row, type Screen } from '../paint/model.js';
import { ADAPTER } from './adapter.js';
import { composer, GLYPHS, hints, instruments, rightAt, RIGHT, spine, toolRows, turnOpen, type Hint } from './parts.js';
import { taskRow, type Task } from './tasks.js';
import { wrapRuns } from './wrap.js';

/** Where a row's label sits inside the block, and the words it labels. */
const LABEL_AT = 6;
const WORDS_AT = 18;
/** Below this many columns for the words, the label takes a row of its own. */
const WORDS_LEAST = 16;
const GAP = 3;

/** What the task's own row shows of its spend: the numbers, without the columns they sit in. */
type Gauges = { readonly context: Fill; readonly burn: readonly number[]; readonly tokens: string; readonly spend: string };

/** `task` is the line as it was filed, given only when that differs from what was typed; `mode` is '' where none is known. */
export type Compiled = { readonly id: string; readonly mode: string; readonly limits: readonly string[]; readonly doneWhen: readonly string[]; readonly task?: string };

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

/** The block under a line that was filed: the task's number and mode, then a row for each thing there is to say of it. */
export const compiledRows = (v: Compiled, width: number = RIGHT): readonly Row[] => [
  ...toolRows({ ink: 'accent', verb: '', subject: [c('t1', `Filed as #${v.id}`)], fact: v.mode === '' ? [] : [c('t3', v.mode)], gutter: [p(' '), c('t4', GLYPHS.turnTee), p('  ')], to: width }),
  ...labelled('task', v.task === undefined ? [] : [v.task], width),
  ...labelled('held to', v.limits, width),
  ...labelled('done when', v.doneWhen, width),
];

/** ` │    done when   npm test → 0` — the label once, and every row of its words in one column. */
const labelled = (label: string, texts: readonly string[], width: number): readonly Row[] => {
  const beside = width - WORDS_AT >= WORDS_LEAST;
  const at = beside ? WORDS_AT : LABEL_AT;
  const edge = (): Builder => build('base').put('plain', ' ').put('t4', GLYPHS.turnMid);
  const lead = (): Builder => edge().at(LABEL_AT).put('t3', label);
  const words = texts.flatMap((text) => wrapRuns([c('t2', text)], Math.max(1, width - at)));
  return [
    ...(beside || words.length === 0 ? [] : [lead().row()]),
    ...words.map((part, i) => (beside && i === 0 ? lead() : edge()).at(at).putAll(part).row()),
  ];
};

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
    id: '12',
    mode: 'implement',
    limits: ['never widen an existing public type', 'every handler needs a table-driven test', 'no new deps without a note in deps.md'],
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
