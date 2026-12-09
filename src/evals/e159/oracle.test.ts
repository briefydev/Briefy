// The capture oracle's calibration (rooms P2, task row 6): historical CLI captures replay in room-terminal.test.ts.
// Here it must see a difference and read colours, looks, widths and modes as the reference does, so its "none" is
// worth something.
import { describe, expect, it } from 'vitest';
import type { Capture } from '../../workers/captures.js';
import { differences } from './oracle.js';

const ESC = '\u001b';
const BEL = '\u0007';

const standIn = (bytes: string): Capture => ({ cli: 'a stand-in', version: '0', recorded: '', size: { cols: 12, rows: 3 }, steps: [{ after: 'its bytes', bytes }] });

describe('the capture oracle', () => {
  it('reads every colour depth in either form, the looks, wide glyphs, line drawing, the title and the modes a room reads as the reference does', async () => {
    const colours = `${ESC}[31mA${ESC}[91mB${ESC}[38;5;208mC${ESC}[48;2;1;2;3mD${ESC}[38:2::4:5:6;48:5:9mG${ESC}[0m`;
    const looks = `${ESC}[1;2;3;4;5;7mE${ESC}[22;23;24;25;27mF${ESC}[4:3mH${ESC}[4:0mI${ESC}[0m`;
    const lines = `${ESC}(0lqk${ESC}(B`;
    const modes = `${ESC}[?2004h${ESC}[?1004h${ESC}[?1002h${ESC}]0;✳ a title${BEL}`;
    expect(await differences(standIn(`${colours}${looks}\r\n😀漢x${lines}${modes}`))).toEqual([]);
  });

  it("says where the two part: a national set — the UK's, `#` as `£` — which Briefy's terminal does not draw", async () => {
    // No CLI a room opens draws with one (their captures part nowhere). DEC's line-drawing set was this case until
    // Briefy drew it; the day Briefy draws this one, the case moves to the next thing it does not.
    const c = standIn(`${ESC}(A#${ESC}(B`);
    // The final screen agrees again: checking only that screen would lose the intermediate difference.
    expect(await differences({ ...c, steps: [
      { after: 'a matching start', bytes: `${ESC}[?2004h` },
      ...c.steps,
      { after: 'erased', bytes: `${ESC}[2J${ESC}[H` },
    ] })).toEqual([
      'a stand-in 0 after its bytes: row 0 col 0: ours "#" fg default bg default · reference "£" fg default bg default — ours "#" · reference "£"',
    ]);
  });
});
