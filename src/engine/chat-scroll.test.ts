// T62 — **the chat pane scrolls from the keyboard**, driven the way the defect was found: a real client on a
// fake terminal, and the keys replayed out of an input trace (`trace.ts`) rather than typed into a reducer.
//
// The developer drive of 2026-09-21 asked `/models` and `/status` and got twelve to twenty lines into six.
// PgUp, PgDn, `^L` and `^End` moved nothing at all, and only the wheel scrolled — because the page keys move
// *the region the keys are in* and the keys opened on a work pane that holds nothing until a worker is put in
// it (P6 docked the conversation; the focus stayed where the conversation used to be). Then `/status`'s answer
// arrived under a view still on `/models`, with nothing saying it had.
//
// So: the bytes a terminal really sends for PgUp and `^End`, written by the trace writer and read back by its
// reader, fed into a client whose last answer is thirty lines. Each case fails on a one-line revert.
import { describe, expect, it } from 'vitest';
import { askedLong, boot, dockLines, LONG_ANSWER_LINES, saidTo, typedKeys, type Booted } from '../evals/shared/cockpit-stand.js';
import { tracedKeys } from './trace-fixture.js';

const ESC = String.fromCharCode(27);
/** What a terminal sends for the three keys `keys.ts:47` promises, and for readline's redraw. */
const PGUP = `${ESC}[5~`;
const PGDN = `${ESC}[6~`;
const CTRL_END = `${ESC}[1;5F`;
const CTRL_L = String.fromCharCode(12);
const dockText = (stand: Booted): string => dockLines(stand).join('\n');
/** The whole screen, for a stand whose dock is not where the forty-row stand keeps it. */
const screenText = (stand: Booted): string => stand.app.frame().join('\n');

/** The keys, through the writer and the reader a real trace goes through, at the pace a hand presses them. */
const replay = async (stand: Booted, ...keys: readonly string[]): Promise<void> => {
  await typedKeys(stand, ...tracedKeys(keys));
};


describe('the page keys reach the conversation, as the keys sheet says (T62 row 1)', () => {
  it('PgUp over a thirty-line answer shows rows that were off the top, and PgDn brings them back', async () => {
    const stand = await askedLong();
    const end = dockText(stand);
    expect(end).toContain(`model-${String(LONG_ANSWER_LINES - 1)}`);
    await replay(stand, PGUP);
    const up = dockText(stand);
    expect(up).not.toBe(end);
    // A page is the rows the region shows less one, so a thirty-line answer is more than one page back.
    expect(up).not.toContain(`model-${String(LONG_ANSWER_LINES - 1)}`);
    await replay(stand, PGDN);
    expect(dockText(stand)).toBe(end);
    stand.app.quit();
  });

  it('`^End` and `^L` both come back to the live end from wherever the reader is', async () => {
    for (const home of [CTRL_END, CTRL_L]) {
      const stand = await askedLong();
      const end = dockText(stand);
      await replay(stand, PGUP, PGUP);
      expect(dockText(stand)).not.toBe(end);
      await replay(stand, home);
      expect(dockText(stand)).toBe(end);
      stand.app.quit();
    }
  });
});

describe('what arrives behind a reader is marked, and the mark goes when they come back (T62 row 2)', () => {
  it('a turn answered while the reader is paged up raises `▼ n new`, and `^End` clears it', async () => {
    const stand = await askedLong();
    await replay(stand, PGUP);
    expect(dockText(stand)).not.toContain('▼');
    await saidTo(stand, 'status', { input: '/status', text: 'daemon up · 2 workers · 1 repo' });
    const mark = dockLines(stand).find((r) => r.includes('▼')) ?? '';
    expect(mark).toMatch(/▼ \d+ new/u);
    expect(mark).toContain('ctrl+end');
    // The mark stands over the line you type on, whatever the reader scrolled to, and never on it.
    expect(dockLines(stand).indexOf(mark)).toBeLessThan(dockLines(stand).findIndex((r) => r.includes('Ask Briefy')));
    await replay(stand, CTRL_END);
    expect(dockText(stand)).not.toContain('▼');
    expect(dockText(stand)).toContain('daemon up');
    stand.app.quit();
  });

  it('nothing arriving raises no mark: paged up in a quiet conversation says nothing', async () => {
    const stand = await askedLong();
    await replay(stand, PGUP, PGUP, PGDN);
    expect(dockText(stand)).not.toContain('▼');
    stand.app.quit();
  });
});

describe('a long answer says how long it is (T62 row 3)', () => {
  it('the thirty-line answer carries its own count where the dock cannot show it whole, and a short one carries none', async () => {
    const stand = await boot({ crew: false, rows: 24 });
    await saidTo(stand, 'models', { input: '/models', text: Array.from({ length: LONG_ANSWER_LINES }, (_, i) => `model-${String(i)}  ready`).join('\n') });
    expect(screenText(stand)).toContain(`${String(LONG_ANSWER_LINES)} lines — scroll up for the start`);
    expect(screenText(stand)).not.toContain('model-0  ready');
    await saidTo(stand, 'short', { input: '/status', text: 'daemon up' });
    expect(screenText(stand)).not.toMatch(/\d+ lines/u);
    stand.app.quit();
  });

  // The first-time walk, 2026-11-28: the Briefy tab's dock is the whole work area, the whole answer was in view, and a
  // bare `22 lines` stood under it. Measured against the dock as it stands, the count is said only where it is so.
  it('says no count where the dock shows the whole answer', async () => {
    const stand = await askedLong();
    expect(screenText(stand)).toContain('model-0  ready');
    expect(screenText(stand)).not.toMatch(/\d+ lines/u);
    stand.app.quit();
  });
});
