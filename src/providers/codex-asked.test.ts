import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { isThere as there } from '../workers/own-links.js';
import { codexAsked } from './codex-asked.js';

type Seen = { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv; readonly there: boolean };
/** A stand-in for the CLI that keeps what it was started with, and whether its home was there while it ran. */
const recorder = (seen: Seen[]) => async (_file: string, _args: readonly string[], o: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv }): Promise<{ readonly stdout: string }> => {
  seen.push({ ...(o.cwd === undefined ? {} : { cwd: o.cwd }), ...(o.env === undefined ? {} : { env: o.env }), there: o.env?.['CODEX_HOME'] === undefined ? true : await there(o.env['CODEX_HOME']) });
  return { stdout: '{"models":[]}' };
};

// Briefy asks the Codex CLI for its models at every start, also where the user has no Codex: it must not make them a
// Codex home, and must not take their own Codex's cache from them where they have one.
describe('a question for the Codex CLI', () => {
  it('runs in the user’s Codex home, as it stands, where that home exists', async () => {
    const seen: Seen[] = [];
    expect(await codexAsked('codex', ['debug', 'models'], { maxBuffer: 1, run: recorder(seen), home: await tempDir() })).toBe('{"models":[]}');
    expect(seen).toEqual([{ there: true }]);
  });

  it('runs in one empty home of its own where the user has none, gone after, and makes theirs nowhere', async () => {
    const seen: Seen[] = [], home = join(await tempDir(), '.codex');
    await codexAsked('codex', ['debug', 'models'], { maxBuffer: 1, run: recorder(seen), home });
    const [ran] = seen, empty = ran?.env?.['CODEX_HOME'] ?? '';
    expect([seen.length, empty !== '', ran?.env?.['HOME'], ran?.cwd, ran?.there]).toEqual([1, true, empty, empty, true]);
    expect([await there(empty), await there(home)]).toEqual([false, false]);
  });

  it('removes the empty home when the CLI fails too', async () => {
    const homes: string[] = [];
    const failing = (_f: string, _a: readonly string[], o: { readonly env?: NodeJS.ProcessEnv }): Promise<{ readonly stdout: string }> => { homes.push(o.env?.['CODEX_HOME'] ?? ''); return Promise.reject(new Error('codex failed')); };
    await expect(codexAsked('codex', ['debug', 'models'], { maxBuffer: 1, run: failing, home: join(await tempDir(), 'none') })).rejects.toThrow('codex failed');
    expect(await Promise.all(homes.map(there))).toEqual([false]);
  });
});
