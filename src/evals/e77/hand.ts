// The pointer's hand through the whole client (task row 71). On a terminal the environment names as taking OSC 22
// without answering its query — Ghostty, the owner's — a move onto ≡ is told `pointer`, the move on to ✕ is told
// nothing more, a blank row of a pane `default`, the line you type into `text`; moves along the ≡'s own word cost no
// write and under `UI.idleMoveMs` each; and the keys screen keeps the hand, and the press, off the cockpit under it.
import { UI } from '../../core/budgets.js';
import { boot, click, DECIMALS, sgr, timing, type Booted, type Check } from './stand.js';

const HOVER = 35;
const OSC_22 = /\u001b\]22;([^\u0007]*)\u0007/gu;
/** Rows above the line you type into: the conversation's own blank rows. */
const ABOVE = 4;
const GEAR_WORD = 'settings';

type Cell = { readonly x: number; readonly y: number };
/** The cells the checks aim at, read off the frame's own words. */
type Aim = { readonly gear: Cell; readonly exit: Cell; readonly line: Cell; readonly blank: Cell; readonly plus: Cell };

/** A bare move to a cell, and the frame after it. */
const hover = (stand: Booted, x: number, y: number): void => {
  stand.term.feed(sgr(HOVER, x, y));
  stand.app.flush();
};
/** Where the frame drew a word, or null. */
const wordAt = (stand: Booted, word: string): Cell | null => {
  const frame = stand.app.frame();
  const y = frame.findIndex((r) => r.includes(word));
  return y < 0 ? null : { x: frame[y]?.indexOf(word) ?? 0, y };
};
/** The shapes the terminal was told for one move, said as words. */
const moveTo = (stand: Booted, at: Cell): string => {
  const from = stand.term.written.length;
  hover(stand, at.x, at.y);
  const told = [...stand.term.written.slice(from).join('').matchAll(OSC_22)].map((m) => m[1] ?? '');
  return told.length === 0 ? 'nothing' : told.join(' ');
};

const aimOf = (stand: Booted): Aim | null => {
  const gear = wordAt(stand, GEAR_WORD);
  const exit = wordAt(stand, 'exit');
  const line = wordAt(stand, 'Ask briefy');
  const plus = wordAt(stand, '+ new');
  if (gear === null || exit === null || line === null || plus === null) return null;
  return { gear, exit, line, plus, blank: { x: line.x, y: line.y - ABOVE } };
};

const controls = (stand: Booted, a: Aim): Check => {
  const [over, on, along, off] = [a.blank, a.gear, a.exit, a.blank].map((c) => moveTo(stand, c));
  const ok = over === 'nothing' && on === 'pointer' && along === 'nothing' && off === 'default';
  return { id: 'e77-hand-controls', what: 'a seeded terminal is told `pointer` onto ≡, nothing more onto ✕, `default` off them, and nothing over a blank row', ok, detail: `blank: ${String(over)} · ≡: ${String(on)} · ✕: ${String(along)} · off: ${String(off)}` };
};

const text = (stand: Booted, a: Aim): Check => {
  const [on, off] = [a.line, a.blank].map((c) => moveTo(stand, c));
  return { id: 'e77-hand-text', what: 'the line you type into is told `text`, and `default` off it', ok: on === 'text' && off === 'default', detail: `on: ${String(on)} · off: ${String(off)}` };
};

/** Along the word `settings`, every cell of it the ≡'s own: the hand is said once, going on, and never again. The
 *  air between two chips is no control, and the arrow there is the truth. */
const idle = (stand: Booted, a: Aim): Check => {
  moveTo(stand, a.gear);
  const wrote = stand.term.written.length;
  const cost = timing(Array.from({ length: GEAR_WORD.length }, (_, i) => {
    const from = performance.now();
    hover(stand, a.gear.x + i, a.gear.y);
    return performance.now() - from;
  }));
  const writes = stand.term.written.length - wrote;
  return { id: 'e77-hand-idle', what: 'moves along the ≡’s own word write nothing, each under UI.idleMoveMs', ok: writes === 0 && cost.median < UI.idleMoveMs, detail: `${String(writes)} writes for ${String(GEAR_WORD.length)} moves at ${cost.median.toFixed(DECIMALS)} ms each (median; budget ${String(UI.idleMoveMs)})` };
};

/** The keys screen over the cockpit: under it, `+ new` is neither a hand nor a press. */
const screen = (stand: Booted, a: Aim): Check => {
  moveTo(stand, a.blank);
  stand.term.feed('?');
  stand.app.flush();
  const told = moveTo(stand, a.plus);
  const asked = stand.asked.length;
  const drawn = stand.app.frame().join('\n');
  click(stand, a.plus.x, a.plus.y);
  const through = stand.asked.length !== asked || stand.app.frame().join('\n') !== drawn;
  return { id: 'e77-hand-screen', what: 'over the keys screen, `+ new` under it wears no hand and a press there reaches nothing', ok: told === 'nothing' && !through, detail: `told: ${told} · the press ${through ? 'reached the cockpit under the screen' : 'reached nothing'}` };
};

export const handChecks = async (): Promise<readonly Check[]> => {
  const stand = await boot({ crew: false, pointer: true });
  const a = aimOf(stand);
  const checks = a === null ? [{ id: 'e77-hand-controls', what: 'the hand over the controls', ok: false, detail: 'no ≡, ✕, + new or line to type into on the frame' }] : [controls(stand, a), text(stand, a), idle(stand, a), screen(stand, a)];
  stand.app.quit();
  return checks;
};
