// The kitty keyboard protocol, the terminal's half (rooms task row 2): a program's push, pop and set are kept per
// screen, the flags this terminal does not keep are dropped from a push, and the query says what is in force —
// which is what a program reads before it sends its keys as the protocol's.
import { describe, expect, it } from 'vitest';
import { createTerminal, type Terminal } from './vt.js';
import { DARK_GROUND } from './vt-talk.js';

const E = '\u001b';

const talking = (): { readonly t: Terminal; readonly heard: string[] } => {
  const heard: string[] = [];
  return { t: createTerminal({ cols: 20, rows: 5 }, null, { reply: (b) => heard.push(b), ground: DARK_GROUND }), heard };
};

describe('a program’s keyboard flags', () => {
  it('keeps the flag this terminal speaks from a push, and says so when asked', () => {
    const { t, heard } = talking();
    // What a CLI pushes: disambiguate, event types and alternate keys. Only the first is this terminal's.
    t.write(`${E}[>7u${E}[?u`);
    expect(heard).toEqual([`${E}[?1u`]);
    expect(t.said().keys).toBe(1);
  });

  it('pops back to what was in force before, and to none', () => {
    const { t } = talking();
    t.write(`${E}[>1u${E}[>0u`);
    expect(t.said().keys).toBe(0);
    t.write(`${E}[<u`);
    expect(t.said().keys).toBe(1);
    t.write(`${E}[<5u`);
    expect(t.said().keys).toBe(0);
  });

  it('sets, adds and takes away flags on the top of the stack', () => {
    const { t } = talking();
    t.write(`${E}[=1u`);
    expect(t.said().keys).toBe(1);
    t.write(`${E}[=1;3u`);
    expect(t.said().keys).toBe(0);
    t.write(`${E}[=1;2u`);
    expect(t.said().keys).toBe(1);
  });

  it('keeps a stack per screen: the other screen starts with none and leaves none behind', () => {
    const { t } = talking();
    t.write(`${E}[>1u${E}[?1049h`);
    expect(t.said().keys).toBe(0);
    t.write(`${E}[>1u${E}[?1049l`);
    expect(t.said().keys).toBe(1);
    t.write(`${E}[?1049h`);
    expect(t.said().keys).toBe(0);
  });

  it('is not a cursor restore: `CSI u` alone still is, and a push moves nothing', () => {
    const { t } = talking();
    t.write(`${E}[2;3H${E}[s${E}[4;5H${E}[>1u`);
    expect(t.cursor()).toMatchObject({ row: 3, col: 4 });
    t.write(`${E}[u`);
    expect(t.cursor()).toMatchObject({ row: 1, col: 2 });
  });

  it('reports focus and bracketed paste as the program set them', () => {
    const { t } = talking();
    t.write(`${E}[?1004h${E}[?2004h`);
    expect(t.said()).toMatchObject({ focus: true, paste: true });
    t.write(`${E}[?1004l`);
    expect(t.said().focus).toBe(false);
  });
});
