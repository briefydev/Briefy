// S10 — the deck (§4a): the room dims and the command surface rises. Everything behind it is repainted one value
// darker — a compositor move that costs nothing and instantly reads as an application — and a command never
// appears in a state where it cannot run.
import { build } from '../paint/lay.js';
import { c, p, row, type Row, type Screen } from '../paint/model.js';
import { itemRow, type Item } from './popup.js';
import { dimmed, GLYPHS, RIGHT } from './parts.js';
import { roomRows, TASKS_DEMO } from './tasks.js';

const ARG_AT = 4;
const CHIP_GAP = 2;
const DETAIL_AT = 14;
/** How much of the room is left above the deck when it rises. */
const ROOM_ROWS = 5;

export type Deck = {
  readonly key: string;
  readonly count: string;
  readonly typed: string;
  readonly items: readonly Item[];
  readonly focus: number;
  readonly behind: readonly Row[];
  /** The argument the focused command takes, and what it will accept. */
  readonly argument: { readonly usage: string; readonly options: readonly string[] };
};

const argumentRow = (a: Deck['argument']): Row => {
  const b = build('raise').pad(ARG_AT).put('t4', a.usage).pad(CHIP_GAP + 1);
  a.options.forEach((option, i) => b.pad(i === 0 ? 0 : CHIP_GAP).put('plan', option));
  return b.row();
};

export const deckScreen = (v: Deck): Screen => ({
  id: 'S10',
  name: 'briefy — deck',
  rows: [
    ...dimmed(v.behind),
    build('raise').put('plain', ' ').put('t4', v.key).put('plain', '  ').put('t1', 'deck').endAt(RIGHT, 't3', v.count).row(),
    row('raise', [p(' ')]),
    row('raise', [p(' '), c('accent', GLYPHS.prompt), p(' '), c('t1', `${v.typed}${GLYPHS.cursor}`)]),
    row('raise', [p(' ')]),
    ...(v.items.length === 0 ? [row('raise', [p(' '), c('t3', 'No matches · try another word')])] : v.items.map((item, i) => itemRow({ item, focused: i === v.focus, detailAt: DETAIL_AT, focusDetail: 't1' }))),
    row('raise', [p(' ')]),
    argumentRow(v.argument),
  ],
});

/** The spec's own scenario (§4a S10): the tasks screen behind, three commands, one of them focused. */
export const DECK_DEMO: Deck = {
  key: '^Space',
  count: '12 commands',
  typed: 'why',
  behind: [...roomRows(TASKS_DEMO, ROOM_ROWS), row('base', [p(' ')])],
  items: [
    { name: [c('accent', '/why')], detail: 'why a constraint exists, and the correction that made it', right: '' },
    { name: [c('t3', '/rules')], detail: 'what applies in this repo right now', right: '' },
    { name: [c('t3', '/report')], detail: 'the last report for a task', right: '' },
  ],
  focus: 0,
  argument: { usage: '/why ‹constraint›', options: ['test-shape', 'auth-types', 'deps', 'naming'] },
};
