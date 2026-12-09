// Task row 62, 2026-10-04: the dock drew `⏺ review #1 · one call   reading the dif▐` — the `f` under the scrollbar,
// which shows whenever the conversation outgrows the dock. The client wrapped the conversation to the dock's whole
// field, and the pane draws its bar on the field's last column, as every pane does. Driven through the session's own
// wrap, because that is where the width was decided.
import { describe, expect, it } from 'vitest';
import { stand } from './loop-fixture.js';
import { cockpitFrom, dockFieldOf } from '../ui/screens/cockpit-live.js';
import { dockPane } from '../ui/screens/cockpit-dock.js';
import { windowInto } from '../ui/screens/cockpit-panes.js';
import { aboveOf } from '../ui/screens/dock-above.js';
import { besideOpen, layout } from '../ui/screens/layout.js';
import { widthOf } from '../ui/paint/model.js';

const SIZE = { cols: 120, rows: 40 };
/** Notes enough to outgrow the dock, so the bar is drawn; their lengths walk up to the dock's whole field a cell
 *  at a time, so one of them ends on the last column the wrap allows. A note is a run and its number: `xxx… #07`,
 *  drawn at the conversation's two-column indent. */
const NOTES = 40;
const SPREAD = 14;
const MARK = ' #00'.length;
const INDENT = 2;

const conversed = (): ReturnType<typeof stand> => {
  const t = stand({ size: { cols: SIZE.cols, rows: SIZE.rows } });
  const field = dockFieldOf({ columns: SIZE.cols, rows: SIZE.rows, ui: t.s.state().ui });
  for (let i = 0; i < NOTES; i += 1) t.s.dispatch({ type: 'local.note', text: `${'x'.repeat(field - INDENT - MARK - (i % SPREAD))} #${String(i).padStart(2, '0')}` });
  t.painter.paintNow();
  return t;
};

describe('the dock’s scrollbar never covers a row’s last cell (task row 62)', () => {
  it('wraps the conversation to the columns the dock draws its rows in while the bar shows', () => {
    const { s } = conversed();
    const view = cockpitFrom(s.frame());
    const rect = layout(SIZE.cols, SIZE.rows, { ...view.geometry, diff: besideOpen(view) }).dock;
    const dock = view.dock;
    if (dock === undefined) throw new Error('no dock');
    const { width } = windowInto(dockPane(dock, rect, aboveOf(view)), rect);
    // What a row draws, its trailing air aside: a wrapped line keeps the space it broke at.
    expect(Math.max(...dock.lines.map((l) => widthOf(l.map((cell) => cell.text).join('').trimEnd())))).toBeLessThanOrEqual(width);
  });

  it('draws every marker whole, never a digit under the bar', () => {
    const { painter } = conversed();
    const drawn = painter.frame().join('\n');
    expect(drawn.match(/#\d\d/gu)?.length ?? 0).toBeGreaterThan(SPREAD / 2);
    expect(drawn).not.toMatch(/#\d(?!\d)/u);
  });
});
