import { readFile, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { editDraft } from './draft-edit.js';
import { err, ok, type Result } from '../core/result.js';
import type { Program } from './handover.js';

describe('^E: the draft in your editor (T19 row 3)', () => {
  it('hands the draft to $EDITOR as a file and takes back what was saved, its trailing newline off', async () => {
    const opened: Program[] = [];
    const io = {
      handOver: async (p: Program): Promise<Result<number, string>> => {
        opened.push(p);
        const file = p.args.at(-1) ?? '';
        expect(await readFile(file, 'utf8')).toBe('fix the limiter');
        await writeFile(file, 'fix the limiter\nand test it\n', 'utf8');
        return ok(0);
      },
    };
    const said: string[] = [];
    expect(await editDraft({ io, env: { EDITOR: 'nano -w' }, say: (t) => said.push(t) }, 'fix the limiter')).toBe('fix the limiter\nand test it');
    expect(opened[0]?.command).toBe('nano');
    expect(opened[0]?.args.slice(0, -1)).toEqual(['-w']);
    expect(opened[0]?.args.at(-1)?.endsWith('draft.md')).toBe(true);
    expect(said).toEqual([]);
  });
  it('keeps the draft when nothing was saved, and says so when the editor could not run', async () => {
    const untouched = { handOver: (): Promise<Result<number, string>> => Promise.resolve(ok(0)) };
    expect(await editDraft({ io: untouched, env: {}, say: () => undefined }, 'as it was')).toBeNull();
    const said: string[] = [];
    const broken = { handOver: (): Promise<Result<number, string>> => Promise.resolve(err('spawn nope ENOENT')) };
    expect(await editDraft({ io: broken, env: { VISUAL: 'nope' }, say: (t) => said.push(t) }, 'as it was')).toBeNull();
    expect(said).toEqual(['could not open your editor: spawn nope ENOENT']);
  });
});
