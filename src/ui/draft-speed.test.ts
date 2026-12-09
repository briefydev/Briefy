// **A key costs no more on a long draft than the draft's own length** (row 41). A one-line paste of 32,000 characters
// made every key in the composer cost half a second: the wrap measured what was left of the line before every row it
// cut — the square of the line — and one keystroke asks for the wrap a dozen times. Each key here goes through the
// client's own loop, from the bytes a terminal sends to the frame painted for them, on drafts as long as a paste and
// shaped like the ones that break a reader; the menus that read the draft are timed with it, and so are the two
// dialogs that take a line. A step is a key and the one that takes it back, so one stand serves every try of it.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mount, sgrReport } from '../engine/loop-fixture.js';
import { fill, slowShapes, type Read } from '../harness/speed-fixture.js';

// The stands are live clients, and a ladder holds their loop by design: what their stall watch says about that goes
// to a home of this file's own — beside the run's, never made, so it is dropped — and never into the client.log
// another test is reading its own stall back from. Set before anything here reads the home.
const runHome = vi.hoisted(() => {
  const was = process.env['BRIEFY_HOME'];
  process.env['BRIEFY_HOME'] = `${was ?? ''}-draft-speed`;
  return was;
});
afterAll(() => {
  if (runHome === undefined) delete process.env['BRIEFY_HOME'];
  else process.env['BRIEFY_HOME'] = runHome;
});

const ESC = '\u001b';
const DEL = '\u007f';
const pasted = (text: string): string => `${ESC}[200~${text}${ESC}[201~`;
const UP = `${ESC}[A`;
const DOWN = `${ESC}[B`;
/** `^_`, undo, as the kitty keyboard protocol sends it. */
const UNDO = `${ESC}[95;5u`;
/** The ladder's foot for a draft, so it stands on 32k and on 128k — the paste a room was measured lagging at. */
const PASTE_LADDER = { first: 2048 } as const;

type Shapes = Readonly<Record<string, (chars: number) => string>>;
type Stand = ReturnType<typeof mount>;
type Step = (line: string) => readonly string[];

/** The drafts, by the shape that breaks a reader: what the wrap cuts, what a word jump crosses, what a menu reads. */
const DRAFTS: Shapes = {
  'one long word': (n) => fill('a', n),
  'words': (n) => fill('ab ', n),
  'wide glyphs': (n) => fill('世界 ', n),
  'joined emoji and marks': (n) => fill('\u{1F468}\u200d\u{1F469}\u200d\u{1F467} e\u0301 ', n),
  'short lines': (n) => fill('abc\n', n),
  'a run of spaces': (n) => `a${fill(' ', n)}b`,
};
/** …and a draft the `/` menu reads, on every key. */
const COMMANDS: Shapes = { 'a command and one long word': (n) => `/${fill('a', n)}`, 'a command and words': (n) => `/${fill('ab ', n)}` };

/** A dialog the stand has to be in before its line is pasted: one it missed would time the composer under it. */
const into = (s: Stand, mark: string): void => {
  s.app.flush();
  if (!s.app.frame().join('\n').includes(mark)) throw new Error(`the stand never reached ${mark}`);
};

/** Where a long line is typed, each stood up the way a person gets one there: the composer's draft pasted, sent and
 *  brought back with ↑ — the history — the `+` box opened with its own click and pasted into, the settings search too. */
const PLACES = {
  composer: (s: Stand, line: string): void => {
    s.term.feed(pasted(line));
    s.term.feed('\r');
    s.app.flush();
    s.term.feed(UP);
  },
  box: (s: Stand, line: string): void => {
    s.app.flush();
    const plus = (s.app.frame()[0] ?? '').lastIndexOf('+');
    s.term.feed(`${sgrReport(0, plus, 0)}${sgrReport(0, plus, 0, 'm')}`);
    into(s, 'Briefy ⌄');
    s.term.feed(pasted(line));
  },
  search: (s: Stand, line: string): void => {
    s.term.feed('/settings');
    s.term.feed('\r');
    s.app.flush();
    s.term.feed('/');
    into(s, '⌕');
    s.term.feed(pasted(line));
  },
} as const;
type Place = keyof typeof PLACES;

/** The stands of one shape, one a size, newest first: every step on a shape climbs the same four, and the next
 *  shape never reads them again. */
const KEPT = 4;
let stands: readonly { readonly key: string; readonly stand: Stand }[] = [];
afterAll(() => {
  for (const { stand } of stands) stand.app.quit();
});

const standOn = (place: Place, line: string): Stand => {
  const key = `${place}\u0000${line}`;
  const kept = stands.find((s) => s.key === key);
  if (kept !== undefined) return kept.stand;
  const stand = mount();
  PLACES[place](stand, line);
  stand.app.flush();
  for (const old of stands.slice(KEPT - 1)) old.stand.app.quit();
  stands = [{ key, stand }, ...stands.slice(0, KEPT - 1)];
  return stand;
};

/** A step timed from its first byte to the frame painted for its last, on the stand for this line. */
const stepping =
  (place: Place, step: Step) =>
  (line: string): Read => {
    const s = standOn(place, line);
    return () => {
      for (const bytes of step(line)) {
        s.term.feed(bytes);
        s.app.flush();
      }
    };
  };

/** What each place is pressed with — a key and what takes it back, so the stand is the same for the next try. */
const STEPS: Readonly<Record<Place, Readonly<Record<string, Step>>>> = {
  composer: {
    'a character typed and rubbed out': () => ['x', DEL],
    '↑ and ↓, a row of the draft': () => [UP, DOWN],
    '↓ out of the history and ↑ back into it': () => [DOWN, UP],
    'Home and End, the line': () => [`${ESC}[H`, `${ESC}[F`],
    'a word back and on again': () => [`${ESC}b`, `${ESC}f`],
    'a word killed and yanked back': () => ['\u0017', '\u0019'],
    'the : emoji menu, opened and taken back': () => [' :sm', UNDO],
    'the @ file menu, opened and taken back': () => [' @sr', UNDO],
    'the line pasted again and taken back': (line) => [pasted(line), UNDO],
  },
  box: {
    'a character typed and rubbed out': () => ['x', DEL],
    'a line broken and joined again': () => [`${ESC}[13;2u`, DEL],
    'the line cleared and pasted back': (line) => ['\u0003', pasted(line)],
  },
  search: { 'a character typed and rubbed out': () => ['x', DEL] },
};

/** Every step a place has, on one shape: said as the step and what it cost, empty where each keeps up. */
const slowSteps = (place: Place, of: (chars: number) => string): readonly string[] =>
  Object.entries(STEPS[place]).flatMap(([step, keys]) => slowShapes(stepping(place, keys), { [step]: of }, PASTE_LADDER));

describe('a key on a long draft costs time in proportion to it (row 41)', () => {
  for (const [shape, of] of Object.entries({ ...DRAFTS, ...COMMANDS })) {
    it(`in the composer, on ${shape}`, () => {
      expect(slowSteps('composer', of)).toEqual([]);
    }, 300_000);
  }

  for (const [shape, of] of Object.entries(DRAFTS)) {
    it(`in the + box and the settings search, on ${shape}`, () => {
      expect([...slowSteps('box', of), ...slowSteps('search', of)]).toEqual([]);
    }, 300_000);
  }
});
