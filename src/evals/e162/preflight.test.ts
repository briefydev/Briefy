import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { Check } from '../../harness/verify.js';
import { writeBenchDeclaration } from './history.js';
import { wallTestHome } from './jail-ready.js';
import { repairTestRoot } from './preparation.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** run.ts as BENCH_PREFLIGHT=only starts it, on a fresh module graph so each case runs it again; the self-check stubbed
 *  with `faults`, and every way past it watched. */
const preflightWith = async (faults: readonly string[]) => {
  vi.resetModules();
  for (const [key, value] of Object.entries({ BENCH_BANK: 'ladder', BENCH_PREFLIGHT: 'only', BENCH_TOOL: 'cli' })) vi.stubEnv(key, value);
  const [ladder, runner, arms, kit] = await Promise.all([import('./ladder-run.js'), import('../runner.js'), import('./arms.js'), import('../kit.js')]);
  const check = vi.spyOn(ladder, 'selfCheck').mockResolvedValue(faults);
  const race = vi.spyOn(runner, 'runEval');
  const arm = vi.spyOn(arms, 'armOf');
  const said: string[] = [];
  vi.spyOn(kit, 'write').mockImplementation((line: string) => { said.push(line); });
  return { run: import('./run.js'), check, race, arm, said };
};

describe('BENCH_PREFLIGHT=only: the bench’s own pre-flight, and nothing after it', () => {
  it('runs the self-check, says it passed, and starts no arm and no race', async () => {
    const { run, check, race, arm, said } = await preflightWith([]);
    await run;
    expect(check).toHaveBeenCalledOnce();
    expect([race, arm].map((f) => f.mock.calls.length)).toEqual([0, 0]);
    expect(said.at(-1)).toBe('pre-flight passed: the ladder’s oracles are sound; no arm ran and no model was called');
  });

  it('stops on the self-check’s faults the way the race does, still before any arm', async () => {
    const { run, race, arm } = await preflightWith(['h-7f106085: preparation changed more than it may: src/a.ts is neither the historical test root nor a test file']);
    await expect(run).rejects.toThrow("the ladder's oracles are not sound:\nh-7f106085: preparation changed more than it may");
    expect([race, arm].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  });
});

type Run = (line: string) => Promise<Check>;
const redCheck = (evidence: string): Check => ({ name: 'test', ok: false, evidence });
/** h-d5b431b4 (16 November): its commit changes `src/cli.ts` and adds `src/revive.ts` with the hidden `src/revive.test.ts`. */
const COMMIT = ['src/cli.ts', 'src/revive.test.ts', 'src/revive.ts'];

/** `ladder-run.ts baseCheckFault` on a base declared as `history.ts historyRepo` declares one, holding what h-d5b431b4's
 *  base held of its commit's files, with `run` standing in for the jailed check runner. What it said, and its fault. */
const onBase = async (touched: readonly string[], run: Run): Promise<{ readonly said: readonly string[]; readonly fault: string }> => {
  const { baseCheckFault } = await import('./ladder-run.js');
  const cwd = await mkdtemp(join(tmpdir(), 'e162-base-'));
  try {
    await mkdir(join(cwd, 'src'));
    for (const f of ['src/cli.ts', 'src/cli.test.ts']) await writeFile(join(cwd, f), '');
    writeBenchDeclaration(cwd, {});
    const said: string[] = [];
    const fault = await baseCheckFault({ cwd, id: 'h-d5b431b4', touched, hidden: ['src/revive.test.ts'] }, run, (line) => { said.push(line); });
    return { said, fault };
  } finally { await rm(cwd, { recursive: true, force: true }); }
};

describe('the pre-flight runs each prepared base’s declared test check before any model', () => {
  it('faults a red base, naming the task and the red file, after one run of the tests the task’s commit reaches', async () => {
    const run = vi.fn<Run>(() => Promise.resolve(redCheck(' FAIL  src/cli.test.ts > stops doctor promising a daemon that starts itself\nAssertionError: expected \'sign in first: …\' to match /daemon/')));
    const { said, fault } = await onBase(COMMIT, run);
    expect(run).toHaveBeenCalledExactlyOnceWith("bun --bun node_modules/vitest/vitest.mjs run --configLoader runner 'src/cli.test.ts'");
    expect(said).toEqual(['h-d5b431b4: declared test check on the base: src/cli.test.ts']);
    expect(fault.split('\n')[0]).toBe("h-d5b431b4: the prepared base's declared test check is red before any change, in src/cli.test.ts: the arm's gate would meet a red no change made");
    const { run: preflight, race, arm } = await preflightWith([fault]);
    await expect(preflight).rejects.toThrow("the ladder's oracles are not sound:\nh-d5b431b4: the prepared base's declared test check is red before any change, in src/cli.test.ts");
    expect([race, arm].map((f) => f.mock.calls.length)).toEqual([0, 0]);
    run.mockResolvedValue({ name: 'test', ok: true, evidence: '' });
    expect((await onBase(COMMIT, run)).fault).toBe('');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs nothing where the commit reaches only its own hidden tests: the start proof runs those', async () => {
    const run = vi.fn<Run>(() => Promise.resolve(redCheck('')));
    expect(await onBase(COMMIT.slice(1), run)).toEqual({ said: ['h-d5b431b4: declared test check on the base: no test beyond the hidden ones'], fault: '' });
    expect(run).not.toHaveBeenCalled();
  });

  // h-d5b431b4's base was red in the jail alone: its `doctor` found no login under the walled HOME and printed the
  // sign-in hint, whose last line holds " daemon ", above the daemon row its `src/cli.test.ts` looks for.
  it('gives the jailed run of a prepared base a login its code counts, as the host’s HOME has, holding no token', async () => {
    const dir = await mkdtemp(join(process.cwd(), '.e162-config-'));
    const root = join('/tmp', `.briefy-test.${String(process.pid)}`);
    const fresh = !existsSync(root);
    const prepared = wallTestHome(repairTestRoot(await readFile(new URL('./history-fixtures/h-7f106085-vitest.config.ts.txt', import.meta.url), 'utf8')));
    /** The prepared config loaded as vitest loads it, under this process's environment: its test env. */
    const load = async (name: string): Promise<Readonly<Record<string, string>>> => {
      await writeFile(join(dir, name), prepared);
      const config: unknown = await import(pathToFileURL(join(dir, name)).href);
      return z.object({ default: z.object({ test: z.object({ env: z.record(z.string(), z.string()) }) }) }).parse(config).default.test.env;
    };
    try {
      vi.stubEnv('BRIEFY_JAILED', 'seatbelt');
      const home = (await load('jailed.config.ts'))['HOME'] ?? '';
      expect(home).toBe(join(root, 'placeholder-login'));
      expect((await readdir(home, { recursive: true })).sort()).toEqual(['.codex', join('.codex', 'auth.json')]);
      // What every L3 base's `providers/auth.ts readCodexAuth` reads: `~/.codex/auth.json`, a login where
      // `tokens.access_token` is a string. An empty one is no token.
      const kept: unknown = JSON.parse(await readFile(join(home, '.codex', 'auth.json'), 'utf8'));
      expect(kept).toEqual({ tokens: { access_token: '' } });
      vi.stubEnv('BRIEFY_JAILED', '');
      expect(await load('host.config.ts')).not.toHaveProperty('HOME');
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(fresh ? root : join(root, 'placeholder-login'), { recursive: true, force: true });
    }
  });
});
