// S6 — plan mode (§4a): the human gate. The plan is a file on disk, not a chat message; the dependency graph is
// drawn rather than listed, so two lanes are visible before a word is read; and the price is stated before
// anything starts. Briefy never re-plans after approval — a step that fails stops and asks.
import { build } from '../paint/lay.js';
import { bar } from '../paint/meters.js';
import { c, p, row, type Row, type Screen } from '../paint/model.js';
import { titleOf, type Titles } from '../work-title.js';
import { keysFooter, RIGHT, type Hint } from './parts.js';

const STEP_AT = 3;
const STEP_TEXT = 5;
const STEP_REF = 40;
const FIELD_AT = 3;
const FIELD_VALUE = 13;
const EST_CELLS = 20;

export type Step = { readonly n: string; readonly text: string; readonly ref: string; readonly cost: string };

/** One row of the graph: nodes at their column, and the connectors between them. A lane is laid out by the
 *  planner, which knows the dependencies; the screen only draws where it is told. */
export type Lane = { readonly indent: number; readonly parts: readonly (readonly [kind: 'node' | 'edge', text: string])[] };

export type Plan = {
  /** The goal this plan is for. S6 draws the file it is a document in; the cockpit's own dialog names the goal
   *  in its title and leaves the path quiet at the right of it (§1). */
  readonly id: string;
  readonly file: string;
  readonly goal: string;
  /** Why the plan is shaped as it is when the planner did not shape it — empty when it did. */
  readonly why: string;
  readonly lanes: readonly Lane[];
  readonly shape: string;
  readonly steps: readonly Step[];
  readonly estimate: { readonly fraction: number; readonly tokens: string; readonly spend: string; readonly note: string };
  readonly applies: readonly string[];
  readonly rulesKey: string;
  readonly variance: string;
  readonly keys: readonly Hint[];
};

const laneRow = (lane: Lane, right: string): Row => {
  const b = build('base').pad(lane.indent);
  for (const [kind, text] of lane.parts) b.put(kind === 'node' ? 'plan' : 't4', text);
  return right === '' ? b.row() : b.endAt(RIGHT, 't3', right).row();
};

const stepRow = (s: Step): Row => build('sink').pad(STEP_AT).put('plan', s.n).at(STEP_TEXT).put('t2', s.text).at(STEP_REF).put('t4', s.ref).endAt(RIGHT, 't3', s.cost).row();

/** What it will cost before it starts — the estimate contract, drawn as a bar and said as two numbers. */
const estimateRow = (v: Plan['estimate']): Row => {
  const drawn = bar(v.fraction, EST_CELLS);
  const on = drawn.replaceAll('░', '');
  return row('base', [p('   '), c('t3', 'estimate'), p('  '), c('plan', on), c('t4', drawn.slice(on.length)), p('  '), c('t1', v.tokens), p('  '), c('t1', v.spend), p('  '), c('t3', v.note)]);
};

export const planScreen = (v: Plan, titles?: Titles): Screen => ({
  id: 'S6',
  name: 'briefy — plan',
  rows: [
    build('raise').put('plain', ' ').put('plan', '▪').put('plain', ' ').put('t1', 'plan mode').endAt(RIGHT, 't3', v.file).row(),
    row('base', [p(' ')]),
    row('base', [p('  '), c('t3', 'planned work'), p('  '), c('t1', titleOf(v.id, { tasks: titles?.tasks ?? {}, goals: { [v.id]: v.goal, ...titles?.goals } }) || 'planned work')]),
    row('base', [p(' ')]),
    ...v.lanes.map((lane, i) => laneRow(lane, i === 0 ? v.shape : '')),
    row('base', [p(' ')]),
    ...v.steps.map(stepRow),
    row('base', [p(' ')]),
    estimateRow(v.estimate),
    build('base').pad(FIELD_AT).put('t3', 'applies').at(FIELD_VALUE).put('plan', v.applies.join('  ')).endAt(RIGHT, 'accent', v.rulesKey).row(),
    build('base').pad(FIELD_AT).put('t3', 'variance').at(FIELD_VALUE).put('t3', v.variance).row(),
    ...keysFooter(v.keys),
  ],
});

/** The spec's own scenario (§4a S6): six steps, two lanes, one of them a branch that rejoins. */
const ESTIMATE = 0.8;
const LANE_ONE = 8;
const LANE_TWO = 11;

export const PLAN_DEMO: Plan = {
  id: 'g4',
  file: '.briefy/plan-4.md · read-only',
  goal: 'move rate limiting behind one shared middleware',
  why: '',
  lanes: [
    {
      indent: LANE_ONE,
      parts: [
        ['node', '1'],
        ['edge', '──┬──'],
        ['node', '2'],
        ['edge', '──┬──'],
        ['node', '3'],
        ['edge', '──┬──'],
        ['node', '5'],
        ['edge', '─────'],
        ['node', '6'],
      ],
    },
    { indent: LANE_TWO, parts: [['edge', '│     └──'], ['node', '4'], ['edge', '──┘']] },
  ],
  shape: '6 steps · 2 lanes',
  steps: [
    { n: '1', text: 'extract the limiter', ref: '01', cost: '~8k' },
    { n: '2', text: 'add the middleware', ref: '02  after 1', cost: '~6k' },
    { n: '3', text: 'move the upload route onto it', ref: '03  after 2', cost: '~5k' },
    { n: '4', text: 'move the export route onto it', ref: '04  after 2', cost: '~5k' },
    { n: '5', text: 'table tests for both', ref: '05  after 3,4', cost: '~12k' },
    { n: '6', text: 'delete the inline limiter', ref: '06  after 5', cost: '~3k' },
  ],
  estimate: { fraction: ESTIMATE, tokens: '~64k tok', spend: '~$0.51', note: '2 workers · review on codex' },
  applies: ['auth-types', 'test-shape', 'deps', 'naming'],
  rulesKey: '/rules',
  variance: 'a step over 1.5× its estimate comes back to you',
  keys: [
    { key: '⇧⇥', label: 'approve and run', strong: true },
    { key: '^G', label: 'edit the plan' },
    { key: 'f', label: 'approve with feedback' },
    { key: 'esc', label: 'drop' },
  ],
};
