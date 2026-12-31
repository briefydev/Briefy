// **Every reader of a raw line costs time in proportion to it** (2026-10-01). One 200 KB chat line held the daemon's
// loop for 89 s, and every client of every repo read "disconnected": `front.ts run()` offers each line to readers
// that run before any model — the router, the self-answer filter, then the memory, task or
// chat turn's own — and one regex among them cost the square of the line. A paste is a line too, so each reader is
// weighed here on the shapes that broke one: a long word, many short ones, a run of spaces, the words a regex looks for.
import { describe, expect, it } from 'vitest';
import { compileIntent } from '../core/intent.js';
import { lastUndo } from '../core/undo.js';
import { noted } from '../ui/complete.js';
import { route } from '../core/router.js';
import { keep } from '../memory/keep.js';
import { bootHarness } from './fixture.js';
import { phoneRefusal } from './front-commands.js';
import { pictured } from './front-images.js';
import { fill, SIZES, slowShapes, weighedAsync, type Read } from './speed-fixture.js';
import { onHost } from '../workers/jail-fixture.js';

/** What a turn reads off the line before any model, by the turn that reads it. A fresh one per call: the memory
 *  turn's curator keeps what it read, and the second keep of a line is a cheaper path than the first. */
const READERS: Readonly<Record<string, () => Read>> = {
  'route (every line)': () => route,
  'phoneRefusal (a command from a phone)': () => phoneRefusal,
  'keep (a memory turn)': () => {
    const h = bootHarness();
    return (line) => keep(h.curator, { text: line, kind: 'feedback', source: 'turn:t1' });
  },
  'compileIntent (a task turn)': () => compileIntent,
  // A mention's quoted path is read to its closing quote: a line of quotes left open must not send each to the line's end.
  'the confirm of a line taken back': () => (line) => lastUndo([{ type: 'task.created', taskId: '1', brief: 'b', compiled: null, line: { id: 'r1:t1', text: line }, seq: 1, at: 1 }]),
  'the composer’s recent files': () => (line) => noted({}, line, 0),
};

/** The shapes, and what each one caught on 2026-10-01. */
const SHAPES: Readonly<Record<string, (chars: number) => string>> = {
  'one long word': (n) => fill('a', n), // a grammar's `(\w+)\s*(.*?)` traded the word's letters
  'many short words': (n) => fill('ab ', n),
  'a run of spaces': (n) => `a${fill(' ', n)}b`, // the intent compiler's clause split: cubic
  'a run of newlines': (n) => `a${fill('\n', n)}b`, // a goal's list test
  'only when': (n) => fill('only when ', n),
  'is': (n) => fill('a is ', n),
  'and': (n) => fill('a and ', n),
  '#1': (n) => fill('#1 ', n),
  'slashes': (n) => fill('/', n),
  'never': (n) => fill('never ', n),
  'first': (n) => fill('first ', n), // a goal's "first … then"
  'unicode': (n) => fill('é日🙂 ', n),
  'newlines': (n) => fill('a\n', n),
  "don't and a long word": (n) => `don't ${fill('a', n)}`, // the router's memory openers
  'remember and a run of spaces': (n) => `remember a${fill(' ', n)}b`, // a decision's "because"
  'never and dots': (n) => `never ${fill('.', n)}x`, // the curator's trailing stops
  'never and commas': (n) => `never ${fill(',', n)}x`, // the curator's bare word
  'an address and dots': (n) => `http://a${fill('.', n)}x`, // the address a page loads ahead
  'opening quotes': (n) => fill('“', n), // the intent compiler's quotations (row 41): each read to the line's end
  'opening brackets': (n) => fill('(a', n), // the intent compiler's brackets (row 41): a span from each one
  'a bracket left open': (n) => `(${fill('a ', n)}`, // …and one read to the line's end
  'dotted letters': (n) => fill('a.', n), // the intent compiler's abbreviations (row 41)
  'quoted mentions': (n) => fill('@"a ', n), // a quoted path, each closed by the next mention's quote
  'a quote never closed': (n) => `@"${fill('a @', n)}`, // …and one with no closing quote at all
};

describe('every reader of a raw line is linear in it (2026-10-01)', () => {
  for (const [name, make] of Object.entries(READERS)) {
    it(`${name} stays under the slow-loop ceiling on every shape`, () => {
      expect(slowShapes(make, SHAPES)).toEqual([]);
    }, 300_000);
  }

  // The picture reader looks each `@` mention up on disk, the shortest image-named run first: a line of hundreds of
  // them was the square of the mentions in lookups, and a turn that never reached its model.
  onHost('pictured (a chat turn) looks up a line of mentions in proportion to it', async () => {
    const first = SIZES[0] ?? 1;
    const top = SIZES.at(-1) ?? first;
    const slow: string[] = [];
    for (const unit of ['@a.png ', '@a ', '@"a ', '@"a.png ']) {
      const weigh = (size: number): Promise<number> => weighedAsync(() => pictured(fill(unit, size), '/nowhere'));
      const [small, large] = [await weigh(first), await weigh(top)];
      // Linear grows by the sizes' own ratio; the square of the mentions by that ratio squared.
      if (large > 2 * (top / first) * small) slow.push(`${unit.trim()}: ${String(large)} reads at ${String(top)} chars after ${String(small)} at ${String(first)}`);
    }
    expect(slow).toEqual([]);
  });
});
