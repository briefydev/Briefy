// The one composer, inside the **docked supervisor** at the foot of the work area (§2, §5, P6), and the
// one-row fast path that repaints it.
//
// It used to be inside the focused pane, which meant a worker pane drew the vendor's own prompt and status line
// *and* Briefy's composer and bar under them — two composers, and Enter in the wrong one. Then it was a strip
// under the tree, which left the owner reading a worker pane and a supervisor pane as two chats. It is the
// dock's now: one box, Briefy's replies, and the line you type on directly under them.
import { describe, expect, it } from 'vitest';
import { rowTexts, wideFrame } from '../../evals/frame-fixture.js';
import { planFrame } from './frame.js';
import { cockpitScreen, COCKPIT_COLUMNS, COCKPIT_ROWS } from './cockpit.js';
import { layout } from './layout.js';
import { COCKPIT_COMPOSER_DEMO, COCKPIT_PICKER_DEMO } from './cockpit-demo.js';

/** The dock's own columns. The dock is the **work area's** full width (P6) — the diff pane keeps its own height
 *  beside it, because a change is a document and the conversation is not about it — so a whole-row reading
 *  would be reading the diff pane's border as if it were the dock's. */
const WORK = layout(COCKPIT_COLUMNS, COCKPIT_ROWS, { diff: true, dock: COCKPIT_COMPOSER_DEMO.geometry?.dock ?? 0 }).dock;
const inWork = (rows: readonly string[]): readonly string[] => rows.map((line) => line.slice(WORK.x, WORK.x + WORK.w));

describe('the one composer, inside the dock', () => {
  it('is the replies, the glass with the row to type into, and the bar — inside one box', () => {
    const screen = cockpitScreen(COCKPIT_COMPOSER_DEMO);
    const rows = inWork(rowTexts(screen));
    // Bottom up (§5, P6, the reference CLI's composer of 2026-09-16 on glass since 2026-10-13): the dock's bottom
    // border, the status line straight over it (the owner, 2026-11-26: the row of air under it "looks unnecessary"), the
    // glass's foot, the row you type into between its half-cell sides, the glass's lit top edge — on the rows the two
    // rules held — and Briefy's last reply above.
    expect(rows.at(-1) ?? '').toMatch(/└─+┘/u);
    expect(rows.at(-2) ?? '').toContain('⏸ manual');
    expect(rows.at(-3) ?? '').toMatch(/^│╰─+╯│$/u);
    expect(rows.at(-4) ?? '').toMatch(/^││❯ add a LICENSE.*││$/u);
    expect(rows.at(-5) ?? '').toMatch(/^│╭─+╮│$/u);
    // …and a quick turn ends on its answer, right over the glass (the glass chat, 2026-10-14): no `✳ … · done` line.
    expect(rows.at(-6) ?? '').toContain('I can file both as one task');
    expect(rows.some((row) => /✳ .* · done/u.test(row))).toBe(false);
    // The background fills the whole composer box, including its top, bottom and sides.
    // The status bar and dock border keep their own ground.
    const raised = (back: number): boolean => screen.rows.at(-back)?.cells.some((cell) => cell.surface === 'raise') === true;
    for (const back of [3, 4, 5]) expect(raised(back)).toBe(true);
    for (const back of [1, 2]) expect(raised(back)).toBe(false);
  });

  it('is under every pane, so a worker’s own terminal reaches the pane’s own border', () => {
    const rows = inWork(rowTexts(cockpitScreen(COCKPIT_COMPOSER_DEMO)));
    // The work panes' bottom border is above the dock's top border, and the line you type on is below both:
    // nothing of Briefy's is inside a worker's pane (§2, P6).
    const typed = rows.findIndex((line) => line.includes('❯ add a LICENSE'));
    const top = rows.findIndex((line) => line.startsWith('┌') && line.includes('alpha'));
    expect(top).toBeGreaterThan(0);
    expect(typed).toBeGreaterThan(top);
  });

  it('a picker takes the composer’s rows in place — it never draws over a pane', () => {
    const rows = inWork(rowTexts(cockpitScreen(COCKPIT_PICKER_DEMO)));
    // Two items take the composer's own two rows, and the dock's own border stays exactly where it is (§1).
    expect(rows.at(-5) ?? '').toContain('❯ /status');
    expect(rows.at(-4) ?? '').toContain('/diff');
    expect(rows.at(-1) ?? '').toMatch(/└─+┘/u);
    // and the panes above it still show their own content
    expect(rows.slice(0, -(COCKPIT_PICKER_DEMO.geometry?.dock ?? 0)).join('\n')).toContain('building the index');
  });

  it('the frame marks exactly one row as the composer', () => {
    const marked = planFrame(wideFrame()).filter((r) => r.composer === true);
    expect(marked).toHaveLength(1);
  });
});
