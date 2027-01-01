import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import { leftOutSaid, type LeftOut } from './brief-rest.js';
import { tempDir } from './fixture.js';

const CONTEXT_CUT: LeftOut = [['project card', ['fact one', 'fact two']], ['siblings', ['- #4 adds a page']]];
const SHORT = { mode: 'review' as const, line: `Review the change.\n\n${SHORT_REVIEW} Read only the supplied evidence.` };
const FULL = { mode: 'review' as const, line: 'Review the change.' };
const textOf = async (...a: Parameters<typeof leftOutSaid>): Promise<string> => (await leftOutSaid(...a)).map((s) => s.text).join('\n');

describe('what a brief left out', () => {
  // A short reviewer reads only what it is handed: a path there was a file it would not open, carried on to the next reviewer.
  it('names a short reviewer’s cut context by part and count, with no path and no file', async () => {
    const scratch = await tempDir();
    const said = await textOf(scratch, CONTEXT_CUT, SHORT);
    expect(said).toBe('Context cut for size, not part of the change under review: project card (2), siblings (1).');
    expect(await readdir(scratch)).toEqual([]);
  });

  it('keeps a full reviewer’s cut in a file of its own scratch, there while its leg runs', async () => {
    const scratch = await tempDir();
    const said = await textOf(scratch, CONTEXT_CUT, FULL), file = join(scratch, 'brief-left-out.md');
    expect(said).toBe(`Context cut for size, not part of the change under review: project card (2), siblings (1). All of it is in ${file}: read it before you decide something it may settle.`);
    expect(existsSync(file)).toBe(true);
    expect(await readFile(file, 'utf8')).toContain('- #4 adds a page');
  });

  // Only the parts a review is not held to are called context. A short reviewer reads the rest from a file of its own, as
  // evidence: a saved rule cut in every brief would otherwise end each quick review unread.
  it('gives a short reviewer the cut parts it is held to in a file of its own, as evidence, and no context in it', async () => {
    const scratch = await tempDir(), file = join(scratch, 'brief-left-out.md');
    const cut: LeftOut = [['spec', ['Accept: the total shows']], ...CONTEXT_CUT];
    expect(await textOf(scratch, cut, SHORT)).toBe(`Cut for size, left out of this brief: spec (1). It is part of the evidence supplied to you, in ${file}: read it before you decide something it may settle. Context cut for size, not part of the change under review: project card (2), siblings (1).`);
    const kept = await readFile(file, 'utf8');
    expect([kept.includes('Accept: the total shows'), kept.includes('fact one'), kept.includes('#4 adds a page')]).toEqual([true, false, false]);
    expect(await textOf(await tempDir(), [['handoff', ['a']], ...CONTEXT_CUT], FULL)).toMatch(/^Cut for size, left out of this brief: handoff \(1\)\. Context cut for size, not part of the change under review: project card \(2\), siblings \(1\)\. All of it is in /u);
  });

  it('tells a worker what it told it before, every part alike', async () => {
    const scratch = await tempDir();
    expect(await textOf(scratch, CONTEXT_CUT, { mode: 'implement', line: SHORT.line })).toBe(`Cut for size, left out of this brief: project card (2), siblings (1). All of it is in ${join(scratch, 'brief-left-out.md')}: read it before you decide something it may settle.`);
    expect(await textOf(undefined, CONTEXT_CUT, { mode: 'implement', line: 'add a route' })).toBe('Cut for size, left out of this brief: project card (2), siblings (1). It could not be kept in a file.');
    expect(await leftOutSaid(scratch, [['siblings', []]], SHORT)).toEqual([]);
  });
});
