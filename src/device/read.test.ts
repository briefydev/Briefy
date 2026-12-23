// A phone screen was read as its first 40 lines, and nothing took a request for the rest: a list's later rows were never seen.
import { expect, it } from 'vitest';
import { scripted } from './fixture.js';
import { READ_LINES } from './protocol.js';
import { readScreen } from './read.js';
import type { Node } from './tree.js';

const rows = (n: number): Node[] => Array.from({ length: n }, (_, i) => ({ role: 'cell', name: `Row ${String(i)}`, box: { x: 0, y: i, w: 10, h: 1 } }));
const readOf = async (n: number): Promise<readonly string[]> => {
  const s = scripted();
  s.screen = rows(n);
  const read = await readScreen(s.platform);
  return read.ok ? read.value.lines : [];
};

it('reads a long screen whole', async () => {
  expect(await readOf(150)).toEqual(rows(150).map((n) => `cell "${n.name}"`));
});

it('says how much more there is of a web view that lists a whole page', async () => {
  const lines = await readOf(READ_LINES + 100);
  expect([lines.length, lines.at(-1)]).toEqual([READ_LINES, '… 101 more']);
});
