// The dialogs the daemon's own events open (§1): plan mode, `/why`, and the gate that refused.
//
// **They used to leave the cockpit.** `screenFromEvent` turned each into a `ScreenView` and `frame.ts` drew it
// as a *full screen* over everything — the sidebar, the crew, the strip and every pane gone, for a card you were
// meant to answer about a worker you could no longer see. The cockpit is the only screen (M17), so an event that
// needs an answer opens a dialog on it, like every other thing that needs an answer.
//
// The view models are the ones `from-events.ts` already builds and `briefy screens` still draws as S2, S3 and S6
// — no second model and no second reading of an event (R7). The plan is laid out here because a dialog is a
// different shape from a full screen; `/why` and the gate hand their own rows straight through, because those
// two are *reports* and a report reads the same in a dialog as it does on a page.
import { workLabel } from '../../core/goal.js';
import { bar } from '../paint/meters.js';
import { bold, c, type Cell } from '../paint/model.js';
import { cellsWide } from '../paint/lay.js';
import { inkOf } from '../theme.js';
import { keysOf, screenOfView, walkOf, type Viewed } from './opened.js';
import { wrapRuns } from './wrap.js';
import { ABOUT_INDENT, BLANK, indented, planRule } from './dialog.js';
import { marked } from './dialog-mark.js';
import { wrapPlain } from '../markdown.js';
import type { Plan, Step } from './plan.js';
import type { Modal } from './cockpit.js';

/** The label column every field of the dialog lines its value up at: `estimate`, `applies`, `variance`. */
const FIELD = 10;
/** Where a step's text sits: past the widest number the plan has, its dot and a space. Nine steps put it at
 *  column 3 past the number, which is what the reference draws (`1. Create LICENSE …`); a plan with more moves
 *  the whole block one column together, because a column that is a column for some rows and not for others is
 *  not a column (§12 decision 5). */
const numberWidth = (steps: number): number => String(steps).length + DOT.length;
const DOT = '. ';
/** How wide the estimate's bar is drawn — the same twenty cells S6 spends on it. */
const EST_CELLS = 20;

/** `estimate  ▰▰▱▱ …` — a label, quiet, its value one up. */
const field = (label: string, value: readonly Cell[]): readonly Cell[] => [c(inkOf('overlay1'), ` ${label.padEnd(FIELD)}`), ...value];

/** One step, as the reference numbers its plan: `1. ` quiet, the text in content ink with its paths and commands
 *  in the accent (`dialog-mark.ts`), and a hanging indent under the text. A step cut at the dialog's edge is
 *  §12's "a word cut mid-token", and a plan's steps are the sentences a developer is actually approving. */
const stepRows = (step: Step, i: number, o: { readonly room: number; readonly width: number }): readonly (readonly Cell[])[] =>
  wrapPlain(step.text, Math.max(1, o.room - o.width - BORDERS)).map((line, n): readonly Cell[] =>
    n === 0 ? [c(inkOf('overlay1'), ` ${`${String(i + 1)}${DOT}`.padEnd(o.width)}`), ...marked(line, 'subtext0')] : [c('plain', ' '.repeat(o.width + BORDER)), ...marked(line, 'subtext0')],
  );

/** A dialog's own column of air at its indent. */
const BORDER = 1;

/** The gap between two parts of the estimate. */
const PART_GAP = '  ';

/** What it will cost before it starts — the estimate contract: the bar, the tokens, the money or the minutes, and what
 *  it was estimated *from*. A number with no history behind it is a guess wearing a decimal. **Each part whole**, under
 *  its own column, going on to the next row where it does not fit, and wrapped at a word only where it is wider than
 *  the column: drawn as one row it was cut at the card's edge, `~10% of your window  from 2` (walk 2, 2026-11-28). */
const estimateRows = (v: Plan['estimate'], room: number): readonly (readonly Cell[])[] => {
  const drawn = bar(v.fraction, EST_CELLS);
  const on = drawn.replaceAll('░', '');
  const parts: readonly (readonly Cell[])[] = [[c(inkOf('accent'), on), c(inkOf('overlay0'), drawn.slice(on.length))], [c(inkOf('subtext0'), `${v.tokens}${PART_GAP}${v.spend}`)], [c(inkOf('overlay1'), v.note)]];
  const column = Math.max(1, room - FIELD - BORDERS);
  const lines: Cell[][] = [[]];
  for (const part of parts) {
    const at = lines.at(-1) ?? [];
    const used = cellsWide(at);
    if (used > 0 && used + PART_GAP.length + cellsWide(part) <= column) at.push(c('plain', PART_GAP), ...part);
    else lines.push(...wrapRuns(part, column).map((line) => [...line]));
  }
  return lines.filter((line) => line.length > 0).map((line, n) => (n === 0 ? field('estimate', line) : [c('plain', ' '.repeat(FIELD + BORDER)), ...line]));
};

/** `why       the planner did not answer (…) — this runs as one task`: the reason, wrapped under its own column,
 *  never cut — its last words are the part that says what happens. */
const whyRows = (why: string, room: number): readonly (readonly Cell[])[] =>
  why === '' ? [] : wrapPlain(why, Math.max(1, room - FIELD - BORDERS)).map((line, n) => (n === 0 ? field('why', [c(inkOf('subtext0'), line)]) : [c(inkOf('subtext0'), `${' '.repeat(FIELD + BORDER)}${line}`)]));

/** The plan's body, as the reference lays its own out between two `╌╌╌` rules: the title **bold**, a blank, the
 *  numbered steps, a blank, then what it costs — the estimate, what it applies, and the variance rule, quiet. */
const planRows = (v: Plan, room: number): readonly (readonly Cell[])[] => [
  ...wrapPlain(v.goal, Math.max(1, room - BORDERS)).map((line): readonly Cell[] => [bold(c(inkOf('text'), ` ${line}`))]),
  ...whyRows(v.why, room),
  BLANK,
  ...v.steps.flatMap((step, i) => stepRows(step, i, { room, width: numberWidth(v.steps.length) })),
  BLANK,
  ...estimateRows(v.estimate, room),
  ...(v.applies.length === 0 ? [] : [field('applies', [c(inkOf('accent'), v.applies.join('  '))])]),
  ...wrapPlain(v.variance, Math.max(1, room - FIELD - BORDERS)).map((line, n) => (n === 0 ? field('variance', [c(inkOf('overlay1'), line)]) : [c(inkOf('overlay1'), `${' '.repeat(FIELD + BORDER)}${line}`)])),
];

const BORDERS = BORDER + BORDER;

/** S6 as a dialog: the plan, its steps and what it will cost — with the sidebar, the crew and every pane still
 *  on screen behind it. `plan mode · g1` names the goal; the file it is a document in sits quiet at the right of
 *  the same row, because `e` opens exactly that file.
 *
 *  **Its answers are its card's**, not its own (D6, the owner, 2026-09-16): `cockpit-modals.ts planAnswered`
 *  pins the card's rows, bar, picks and legend under these cells, read from the one card model. Until the card
 *  arrives, a breath after the event, the plan is drawn alone with the one key that is always true of it.
 *
 *  It is a dialog you opened, so it is the reference's **opened** kind (`dialog.ts`): the plan is the thing
 *  asked about, moved in to the grammar's indent between the `╌╌╌` rules with its own columns intact. */
const planModal = (v: Plan, wide: number): Modal => boxed({ title: `plan mode · ${v.id}`, note: v.file, cells: [planRule(wide), ...indented(planRows(v, wide - ABOUT_INDENT)), planRule(wide)], legend: true });

/** A view as a dialog inside the surface (§4.10): its title, its rows, held to the room it opens in and scrolling
 *  from its top, and the one key every dialog answers. One builder for the plan and for the reports (R7); a
 *  report's rows are its own screen's, moved in to the opened dialog's indent (`indented`). */
const boxed = (o: { readonly title: string; readonly note?: string; readonly cells: readonly (readonly Cell[])[]; readonly legend: boolean }): Modal => ({
  id: 'view',
  kind: 'opened',
  title: o.title,
  ...(o.note === undefined ? {} : { note: o.note }),
  cells: o.cells,
  scroll: 0,
  whole: true,
  ...(o.legend ? { keys: [{ key: 'esc', word: 'back' }] } : {}),
});

/** Every other view hands its own rows through: they are all **reports** — `/why`, the gate, and the three a
 *  command opens (pass 4 §2) — and a report reads the same in a dialog as it does on a page. Their footers are
 *  their own screens' (`keysFooter`), so no legend is added here — one was, and `/checks` said `esc back` twice
 *  (drive row 14); the title is the one thing a dialog needs that
 *  a page does not, because a page has a name in its own first row. */
const TITLE: Readonly<Record<string, string>> = { why: 'why', report: 'report', memory: 'memory', checks: 'checks' };

const titleOf = (v: Viewed): string => (v.kind === 'gate' ? `#${v.gate.id} · the gate refused` : v.kind === 'report' ? `report · ${workLabel(v.report.id)}` : (TITLE[v.kind] ?? v.kind));

const rowsModal = (v: Viewed, wide: number): Modal => {
  const width = Math.max(1, wide - ABOUT_INDENT);
  // The screen's footer is drawn by the dialog itself so actions stay visible while the content scrolls.
  const keys = keysOf(v);
  const withoutKeys = v.kind === 'report' ? { ...v, report: { ...v.report, keys: [] } } : v.kind === 'memory' ? { ...v, memory: { ...v.memory, keys: [] } } : v.kind === 'checks' ? { ...v, checks: { ...v.checks, keys: [] } } : v.kind === 'why' ? { ...v, why: { ...v.why, keys: [] } } : v.kind === 'gate' ? { ...v, gate: { ...v.gate, keys: [] } } : v;
  const rows = screenOfView(withoutKeys, width).rows;
  const walk = walkOf(withoutKeys, width);
  const wrapped = rows.flatMap((r, i) => wrapRuns(r.cells, width).map((cells) => ({ cells, pick: walk[i] ?? null })));
  return { ...boxed({ title: titleOf(v), cells: indented(wrapped.map((r) => r.cells)), legend: false }), picks: wrapped.map((r) => r.pick), keys: [...keys.map((k) => ({ key: k.key, word: k.label })), ...(!keys.some((k) => k.key === 'esc') ? [{ key: 'esc', word: 'back' }] : []), { key: 'pgup/pgdn', word: 'read' }] };
};

/** The dialog an event or a command opened, with the scroll the client is holding for it. Null when none is. */
export const eventModal = (view: Viewed | null, o: { readonly wide: number; readonly scroll: number }): Modal | null => {
  if (view === null) return null;
  const built = view.kind === 'plan' ? planModal(view.plan, o.wide) : rowsModal(view, o.wide);
  return { ...built, scroll: o.scroll };
};
