// S7 — a worker, structured, and S8 — a worker, attached (§4a). The structured stream is the default because it
// is the only one that carries stable tool-call ids, cost, session ids for resume and file deltas; the PTY is
// the escape hatch, and inside that rectangle the screen is the vendor's, not ours.
import type { Fill } from '../usage.js';
import { build } from '../paint/lay.js';
import { c, p, row, type Cell, type Row, type Screen } from '../paint/model.js';
import { levels } from '../paint/meters.js';
import { callRows, type Call } from './chat.js';
import { GLYPHS, instruments, rightAt, RIGHT, type Hint } from './parts.js';

const CHIP_GAP = 2;

export type Stream = {
  readonly id: string;
  readonly brief: string;
  readonly where: string;
  readonly elapsed: string;
  readonly calls: readonly Call[];
  readonly inForce: readonly string[];
  readonly holding: string;
  readonly instruments: { readonly context: Fill; readonly burn: readonly number[]; readonly tokens: string; readonly spend: string };
};

const head = (o: { readonly id: string; readonly cells: readonly Cell[]; readonly right: readonly Cell[]; readonly to: number }): Row => {
  const b = build('raise').put('plain', ' ').put('t1', `#${o.id}`).put('plain', ' ');
  for (const cell of o.cells) b.put(cell.ink, cell.text);
  return rightAt(b, o.right, 'raise', o.to);
};

/** The calls, flush, exactly as they are drawn anywhere else — **no clock gutter** (the ratified spec W4): a
 *  transcript is already ordered, and a wall-clock column on every row was noise; the relative time lives on the
 *  living row. `to` is the right margin the rows are laid out to — the pane's own width, or the screen's — and
 *  the page's margin where none is given: at `RIGHT` in a pane twice that wide, every fact column sat in the
 *  middle of the row and the right half of the pane was blank (the owner, 2026-09-14). */
const streamRows = (calls: Stream['calls'], to: number = RIGHT): readonly Row[] => streamBlocks(calls, to).flat();

/** The same calls as **blocks** — each call with the rows under it — for the pane that lays a blank row between
 *  every two (`stream-pane.ts`, the reference CLI's own rhythm). S7 keeps the page's tight column above. */
export const streamBlocks = (calls: Stream['calls'], to: number = RIGHT): readonly (readonly Row[])[] => calls.map((call) => callRows({ ...call, to }));

/** What the worker is holding to, and how much of its window it has spent doing so. */
const forceRow = (v: Stream, to: number): Row => {
  const b = build('sink').put('plain', ' ').put('t3', 'in force').pad(CHIP_GAP);
  v.inForce.forEach((name, i) => b.pad(i === 0 ? 0 : CHIP_GAP).put('plan', name));
  return b.endAt(to, 'ok', v.holding).row();
};

/** S7. `to` is the width the screen is drawn at (`frame.ts` gives the terminal's); the demo and the goldens
 *  take the page's margin. */
export const streamScreen = (v: Stream, o: { readonly to?: number } = {}): Screen => ({
  id: 'S7',
  name: `briefy — #${v.id}`,
  rows: [
    head({ id: v.id, cells: [c('t2', v.brief)], right: [c('t3', v.where), p('  '), c('t2', v.elapsed)], to: o.to ?? RIGHT }),
    row('base', [p(' ')]),
    ...streamRows(v.calls, o.to),
    row('base', [p(' ')]),
    forceRow(v, o.to ?? RIGHT),
    instruments({ surface: 'sink', indent: 1, gap: CHIP_GAP + CHIP_GAP, ...v.instruments, pct: 't2' }),
  ],
});

export type Attached = {
  readonly id: string;
  readonly vendor: string;
  readonly size: string;
  readonly gave: string;
  readonly model: string;
  readonly lines: readonly string[];
  readonly keys: readonly Hint[];
  readonly note: string;
  /** What you have typed into it so far, in front of the cursor. */
  readonly draft?: string;
  /** The worker's real terminal, row by row (M17 17.2): drawn as it is, in place of the lines and the draft. */
  readonly screen?: readonly string[];
};

/** Without a real terminal: the worker's lines as bullets, and your draft on its way to it. */
const wordsRows = (v: Attached): readonly Row[] => [
  ...v.lines.map((text) => row('sink', [p('   '), c('t4', '•'), p(' '), c('t2', text)])),
  row('sink', [p(' ')]),
  row('sink', [p('   '), ...(v.draft === undefined || v.draft === '' ? [] : [c('t2', v.draft)]), c('t1', GLYPHS.cursor)]),
];

/** The sunken rectangle says plainly: this is not our screen. What we had to turn off is in the header. */
export const attachedScreen = (v: Attached): Screen => ({
  id: 'S8',
  name: 'briefy — attached',
  rows: [
    head({
      to: RIGHT,
      id: v.id,
      cells: [c('ok', 'attached'), p(' '), c('t3', `· ${v.vendor} · ${v.size} · ${v.gave}`)],
      right: v.keys.flatMap((k, i) => [...(i === 0 ? [] : [p('  ')]), c('t4', k.key), p(' '), c('t3', k.label)]),
    }),
    row('sink', [p(' ')]),
    build('sink').put('plain', '  ').put('ok', '>_').put('plain', ' ').put('t1', v.vendor).endAt(RIGHT, 't4', v.model).row(),
    row('sink', [p(' ')]),
    ...(v.screen === undefined ? wordsRows(v) : v.screen.map((text) => row('sink', [p(' '), c('t2', text)]))),
    row('sink', [p(' ')]),
    row('base', [p(' '), c('t4', v.note)]),
  ],
});

/** The spec's own scenario (§4a S7, S8). */
const CONTEXT = 0.18;
/** Eight samples on the worker's own screen, where there is room for the whole shape. */
const BURN_SAMPLES = '00134565';

/** The chords S8 answers to. Its only reader now is the demo below: the client never builds this screen from
 *  live state, because **attached is not a screen** (§3) — the work pane takes the keys where it stands. */
const ATTACHED_KEYS: readonly Hint[] = [
  { key: '^Q', label: 'detach' },
  { key: '^F', label: 'mouse' },
];

export const STREAM_DEMO: Stream = {
  id: '14',
  brief: 'table tests for the parser',
  where: 'codex · gpt-5.6-luna · slot 3',
  elapsed: '0m22s',
  calls: [
    { verb: 'read', subject: [c('t2', 'src/parse.ts')], fact: { kind: 'note', text: '184 lines' } },
    { verb: 'read', subject: [c('t2', 'src/parse.test.ts')], fact: { kind: 'note', text: '41 lines' } },
    { verb: 'note', ink: 'plan', subject: [c('t2', 'three separate it() blocks;'), p(' '), c('plan', 'test-shape'), p(' '), c('t2', 'wants a table')], fact: { kind: 'none' } },
    {
      verb: 'write',
      subject: [c('t2', 'src/parse.test.ts')],
      fact: { kind: 'delta', added: 26, removed: 18 },
      edit: { open: true, change: { file: 'src/parse.test.ts', lang: 'ts', added: 26, removed: 18, lines: [{ sign: ' ', text: "describe('parse', () => {" }, { sign: '-', text: "  it('reads a number', () => expect(parse('1')).toBe(1));" }, { sign: '+', text: '  it.each(CASES)(\'reads %s\', (raw, want) => {' }, { sign: '+', text: '    expect(parse(raw)).toBe(want);' }, { sign: '+', text: '  });' }] } },
    },
    { verb: 'bash', ink: 'warn', subject: [c('t2', 'npm test -- parse')], fact: { kind: 'running' } },
  ],
  inForce: ['test-shape', 'auth-types', 'deps'],
  holding: '3 held · 0 tripped',
  instruments: { context: { share: CONTEXT, used: '', window: '' }, burn: levels(BURN_SAMPLES), tokens: '12.4k', spend: '$0.02' },
};

export const ATTACHED_DEMO: Attached = {
  id: '14',
  vendor: 'codex',
  size: '96×28',
  gave: 'kitty kbd off inside',
  model: 'gpt-5.6-luna',
  lines: ['Updated src/parse.test.ts', 'Running npm test -- parse'],
  keys: ATTACHED_KEYS,
  note: "the vendor's own screen · keys go to it · mouse stays yours until ^F",
};
