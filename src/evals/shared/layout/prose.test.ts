import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../../workers/fixture.js';
import { b9 } from './prose.js';

/** The hexes B9 reads in one source file, by the rule each breaks. */
const hexesIn = async (source: string): Promise<readonly string[]> => {
  const root = await tempDir();
  await writeFile(join(root, 'paints.ts'), source);
  return b9(root, []).flatMap((f) => f.failures.map((x) => x.rule));
};

describe('B9 — a task number in a comment is not a colour (S181)', () => {
  // F-e76 ledger: run.ts + sets/e76.jsonl e76-source ("source", design system §8/§9)
  // moves here with the same src/ui walk and exact exemptions: palette definitions and
  // the worker terminal's vendor ink. The zero-failure source predicate survives;
  // the existing five S181 task-number/colour positive and negative cases all stay.
  it('e76-source — uses only theme tokens in UI source', () => {
    expect(b9('src/ui', ['paint/palettes.ts', 'screens/vendor-ink.ts'])).toEqual([]);
  });

  it('passes a task number right after "task"', async () => {
    expect(await hexesIn("// rejected: task #145 is already failed\n/** the event read \"Task #496 is not started\" */\nexport const a = 1;\n")).toEqual([]);
  });

  it('passes a task number right after an opening parenthesis', async () => {
    expect(await hexesIn('// Typing lately, the frame is asked for (#496).\n/** **A part built once** (#496): kept.\n *  walked the plan again (#123456). */\nexport const a = 1;\n')).toEqual([]);
  });

  it('passes a task number in numbered-label form, a label word and its number', async () => {
    expect(await hexesIn('// as row #145 and issue #496 and PR #110 found\nexport const a = 1;\n')).toEqual([]);
  });

  it('still reads a colour painted in code, whatever comment is beside it', async () => {
    expect(await hexesIn("export const a = { color: '#496' }; // task #145\nexport const b = c('(#123)', '#3fcdb0');\n")).toEqual(['B9 the hex #496', 'B9 the hex #123', 'B9 the hex #3fcdb0']);
  });

  it('still reads a colour a comment names: letters, or digits in no task form', async () => {
    expect(await hexesIn('// the old ground was #3fcdb0, and task #abc is no task number\n/* the accent #496 */\nexport const a = 1;\n')).toEqual(['B9 the hex #3fcdb0', 'B9 the hex #abc', 'B9 the hex #496']);
  });
});
