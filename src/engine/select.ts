// Text selection in a pane (T18 row 7): a press on a pane's own content arms one, a drag makes it, `y` copies
// it and Esc lets it go. The click a press would have been runs on release if the hand never moved, so a fold
// and a selection can start on the same row and never fight.
//
// The copy goes out as OSC 52 — the terminal puts it on the clipboard where it takes the sequence (kitty,
// iTerm2, WezTerm, foot, Ghostty, xterm with it allowed) — and to the platform's own clipboard command beside
// it, where the machine has one, so a terminal that ignores OSC 52 still gets the text. Never a dependency (R3).
// A copy a pane's program asks for goes out as OSC 52 alone (`paneCopy`): your terminal's setting decides it.
import type { Clicks } from './clicks.js';
import { indexOfCell, placeOf } from '../ui/draft.js';
import type { Cell, RowHit } from '../ui/paint/model.js';
import type { Seen } from '../ui/screens/live-worker.js';
import { cellsWide } from '../ui/paint/lay.js';
import { eachCell } from '../core/width.js';
import { spawn } from 'node:child_process';
import type { Mouse } from '../ui/mouse.js';
import { spotAt, type Spot } from '../ui/screens/cockpit-hit.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { rangeOf, expandPastes, emptyEditor, reduceEditor } from '../ui/editor.js';
import { dockPane, DOCK_ID } from '../ui/screens/cockpit-dock.js';
import { aboveOf } from '../ui/screens/dock-above.js';
import { diffDocIn } from '../ui/screens/cockpit.js';
import { besideOpen, layout } from '../ui/screens/layout.js';
import { DIFF_PANE, selectedIn, shownBack, tabOf } from '../ui/cockpit-tree.js';
import { turnsOf } from '../ui/screens/turn-fold.js';
import { isCall } from '../ui/screens/worker-thinking.js';
import type { Ui } from '../ui/keymap.js';
import type { Session } from './session.js';
import { BEL, OSC } from './terminal.js';
import { CLIP_MAX } from '../core/vt-talk.js';

const DOUBLE = 2;

/** The selection's two ends in reading order, whichever way it was dragged. */
const ordered = (a: Spot, b: Spot): { readonly from: Spot; readonly to: Spot } =>
  a.index < b.index || (a.index === b.index && a.column <= b.column) ? { from: a, to: b } : { from: b, to: a };

/** The cell under the pointer, as a pane's own line and column — through the frame that was drawn (R7). */
const spotUnder = (s: Session, at: { readonly column: number; readonly row: number }): Spot | null => {
  const { size } = s.state();
  return spotAt(cockpitFrom(s.frame()), at.column, at.row, { cols: size.cols, rows: size.rows });
};

/** A press on a pane's own content: armed, the click it may be kept for release. False over anything else. */
export const armSelection = (s: Session, at: Mouse, clicks?: Clicks): boolean => {
  const anchor = spotUnder(s, at);
  if (anchor === null) return false;
  const count = clicks?.count(at) ?? 1;
  s.patch({ selecting: { anchor, at: { row: at.row, column: at.column } }, selection: count > 1 ? unitSelection(s, anchor, count === DOUBLE ? 'word' : 'line') : null });
  return true;
};

/** A move while armed extends the selection to the cell under the hand, in the pane it started in — a hand
 *  that wanders off the pane keeps the last cell it reached. Patched only when the reach changed. */
export const extendSelection = (s: Session, at: Mouse): void => {
  const st = s.state();
  const armed = st.ui.selecting;
  if (armed === null) return;
  const here = spotUnder(s, at);
  if (here?.pane !== armed.anchor.pane) return;
  const next: Ui['selection'] = { pane: here.pane, ...ordered(armed.anchor, here) };
  const was = st.ui.selection;
  if (was !== null && was.from.index === next.from.index && was.from.column === next.from.column && was.to.index === next.to.index && was.to.column === next.to.column) return;
  s.patch({ selection: next });
};

/** The release: the selection stays if the hand moved; the click runs if it did not. Says which. */
export const releaseSelection = (s: Session): { readonly clicked: { readonly row: number; readonly column: number } | null } => {
  const st = s.state();
  const armed = st.ui.selecting;
  s.patch({ selecting: null });
  return { clicked: armed !== null && st.ui.selection === null ? armed.at : null };
};

/** The selected lines, as the frame drew them: a work pane's own, or the diff's, laid out on demand through the
 *  same document the pane windows (`diffDocIn`, R7). */
const selectedLines = (s: Session, sel: NonNullable<Ui['selection']>): readonly (readonly Cell[])[] => {
  const view = cockpitFrom(s.frame());
  const { size } = s.state();
  if (sel.pane === DOCK_ID && view.dock !== undefined) {
    const r = layout(size.cols, size.rows, { ...view.geometry, diff: besideOpen(view) });
    return dockPane(view.dock, r.dock, aboveOf(view)).lines.slice(sel.from.index, sel.to.index + 1);
  }
  if (sel.pane === DIFF_PANE) {
    if (view.diff === undefined) return [];
    const r = layout(size.cols, size.rows, { ...view.geometry, diff: true });
    return diffDocIn(view.diff, r.diff).lines.slice(sel.from.index, sel.to.index + 1);
  }
  return view.panes.find((p) => p.id === sel.pane)?.lines.slice(sel.from.index, sel.to.index + 1) ?? [];
};

/** Use the composer's word/line boundaries for a second/third click on pane text. */
const unitSelection = (s: Session, anchor: Spot, how: 'word' | 'line'): Ui['selection'] => {
  const selected = { pane: anchor.pane, from: anchor, to: anchor };
  const text = (selectedLines(s, selected)[0] ?? []).map((cell) => cell.text).join('').trimEnd();
  const rows = [{ text, at: 0 }];
  const e = reduceEditor({ ...emptyEditor(), text }, { type: 'select', at: indexOfCell(rows, 0, anchor.column), how });
  const range = rangeOf(e);
  return range === null ? null : { pane: anchor.pane, from: { ...anchor, column: placeOf(rows, range.from).cell }, to: { ...anchor, column: placeOf(rows, range.to).cell - 1 } };
};

/** Select whole glyphs, retaining combining marks and joined emoji from the width walk. */
const copySpan = (cells: readonly Cell[], from: number, to: number): string => {
  let column = 0;
  let taking = false;
  let text = '';
  eachCell(cells.map((cell) => cell.text).join(''), (glyph, width) => {
    if (width > 0) {
      taking = column + width > from && column < to;
      column += width;
    }
    if (taking) text += glyph;
  });
  return text.trimEnd();
};

/** The selected text, read off the pane's own lines as the frame drew them: whole lines between the ends, the
 *  ends cut to their columns, each line's trailing air dropped — byte for byte what the cells say. */
export const selectedText = (s: Session): string => {
  const sel = s.state().ui.selection;
  if (sel === null) {
    const e = s.state().editor;
    const range = s.state().ui.focus === 'input' ? rangeOf(e) : null;
    return range === null ? '' : expandPastes({ ...e, text: e.text.slice(range.from, range.to) });
  }
  const lines = selectedLines(s, sel);
  return lines.map((cells, i) => {
    const from = i === 0 ? sel.from.column : 0;
    const to = i === lines.length - 1 ? sel.to.column + 1 : cellsWide(cells);
    return copySpan(cells, from, to);
  }).join('\n');
};

/** The platform's clipboard commands, tried in turn until one runs: Wayland's, then the two X ones. */
const CLIPBOARD: Readonly<Record<string, readonly (readonly string[])[]>> = {
  darwin: [['pbcopy']],
  linux: [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '--clipboard', '--input']],
  win32: [['clip']],
};

/** Runs a clipboard command with the text on its stdin, calling `failed` when it is missing or refuses. */
type RunClipboard = (argv: readonly string[], text: string, failed: () => void) => void;

/** A copy as OSC 52 to the terminal alone: whether it reaches the clipboard is that terminal's own setting. */
export const sendCopy = (text: string, write: (bytes: string) => void): void => { write(`${OSC}52;c;${Buffer.from(text, 'utf8').toString('base64')}${BEL}`); };

/** **A copy a pane's program asked for** (OSC 52): the text to pass on to your terminal, only from the pane you are
 *  typing into and only where the pane held it, and the one line that says what became of it. It never goes to the
 *  platform's clipboard command: a program's copy reaches the clipboard only where your terminal lets one. */
export const paneCopy = (clip: { readonly text: string; readonly dropped?: number | undefined }, o: { readonly taskId: string; readonly typing: boolean }): { readonly text: string | null; readonly note: string } => {
  const asked = `#${o.taskId} asked to copy ${String(clip.dropped ?? clip.text.length)} characters`;
  if (clip.dropped !== undefined) return { text: null, note: `${asked}: not copied, a pane's copy is at most ${String(CLIP_MAX)}` };
  if (!o.typing) return { text: null, note: `${asked}: not copied, you are not typing in its pane` };
  return { text: clip.text, note: `${asked}: sent to your terminal, which sets the clipboard where it allows a program to (OSC 52)` };
};

/** Your own copy to the clipboard: OSC 52 to the terminal, and the first platform command that works beside it. Success is silent. */
export const copyText = (text: string, o: { readonly write: (bytes: string) => void; readonly platform: string; readonly run?: RunClipboard }): void => {
  sendCopy(text, o.write);
  const tools = CLIPBOARD[o.platform] ?? [];
  const run = o.run ?? runClipboard;
  const attempt = (i: number): void => {
    const argv = tools[i];
    if (argv !== undefined) run(argv, text, () => { attempt(i + 1); });
  };
  attempt(0);
};

/** A machine with none of the commands says nothing: OSC 52 already went out. */
const runClipboard: RunClipboard = (argv, text, failed) => {
  const [cmd = '', ...args] = argv;
  let settled = false;
  const fail = (): void => {
    if (settled) return;
    settled = true;
    failed();
  };
  const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
  child.on('error', fail);
  child.on('exit', (code) => { if (code !== 0) fail(); });
  child.stdin.on('error', () => undefined);
  child.stdin.end(text);
};

/** The row a turn begins on: its first call's own, or the line of the run of looking it opens (`turn-fold.ts`) —
 *  turns no longer fold, so the jump finds where the turn begins rather than opening it (the design, 2026-10-22).
 *  -1 for a turn with no call. */
const turnRowOf = (hits: readonly (RowHit | null)[], seen: readonly Seen[], turn: number): number => {
  const t = turnsOf(seen)[turn];
  const first = t === undefined ? undefined : seen.slice(t.from, t.to).find(isCall)?.id;
  return first === undefined ? -1 : hits.findIndex((hit) => hit?.kind === 'call' && (hit.id === first || hit.id === `look:${first}`));
};

/** ↵ on the timeline overlay (T18 row 6): the pane on that worker — the one with the keys if it shows it, else
 *  the first that does, else the selection put on the focused pane — scrolls the row the turn begins on to the
 *  top; a turn already in view, or one with no call to find, leaves the pane at its live end. The row is found on
 *  the frame as drawn, never counted a second way (R7). */
export const jumpTurn = (s: Session, taskId: string, turn: number): void => {
  const st = s.state();
  const tab = tabOf(st.ui.cockpit);
  const shows = (id: string): boolean => tab.panes[id]?.subject === taskId;
  const pane = shows(tab.focused) ? tab.focused : (Object.keys(tab.panes).find(shows) ?? null);
  s.patch({ selected: taskId, ...(pane === null ? { cockpit: selectedIn(st.ui.cockpit, taskId) } : {}) });
  const at = pane ?? tabOf(s.state().ui.cockpit).focused;
  const view = cockpitFrom(s.frame());
  const drawn = view.panes.find((p) => p.id === at);
  const row = turnRowOf(drawn?.hits ?? [], st.watched.calls[taskId] ?? [], turn);
  const room = s.rooms()[at] ?? { total: 0, shown: 0 };
  // `back` counts from the live end: the rows under the turn's line are what stands between it and the end.
  const back = row < 0 ? 0 : room.total - room.shown - row;
  s.patch({ cockpit: shownBack(s.state().ui.cockpit, at, back, room) });
};
