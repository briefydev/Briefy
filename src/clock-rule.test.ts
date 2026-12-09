// g53 B3 and B4 (AGENTS.md "Tests and evals", rule 3): every test is linted against a stopwatch, as the batches whose
// stopwatches became counts were. Read from the repo's own eslint.config.js, as `npm run lint` reads it, and run on a
// line of each kind.
import { describe, expect, it } from 'vitest';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { z } from 'zod';

const Restricted = z.object({
  rules: z.object({ 'no-restricted-syntax': z.tuple([z.union([z.literal(2), z.literal('error')])]).rest(z.object({ selector: z.string(), message: z.string() })) }),
});

/** What `no-restricted-syntax` says of `code` as the config has it for `file`. */
const refusals = async (file: string, code: string): Promise<readonly string[]> => {
  const { rules } = Restricted.parse(await new ESLint({ cwd: process.cwd() }).calculateConfigForFile(file));
  const config = { files: ['**/*.ts', '**/*.tsx'], languageOptions: { parser: tseslint.parser }, rules: { 'no-restricted-syntax': rules['no-restricted-syntax'] } };
  return new Linter({ configType: 'flat' }).verify(code, [config], file).map((m) => m.message);
};

const STOPWATCHES = [
  'const t = performance.now(); run(); expect(performance.now() - t).toBeLessThan(5);',
  'const started = Date.now(); run(); expect(Date.now() - started).toBeLessThan(1000);',
  'const t = process.hrtime.bigint();',
  'while (deadline - Date.now() > 0) run();',
];
const COUNTS = [
  'expect(weighed(() => read(line(4 * n)))).toBeLessThan(8 * weighed(() => read(line(n))));',
  'const call = { id: "k1", at: Date.now() };',
  'const past = new Date(Date.now() - 60_000); const before = Date.now() - MIN; seen(Date.now() - o.hours * HOUR_MS);',
];

describe('the clock rule on every test', () => {
  it('refuses a stopwatch, a fresh one in any of its spellings, in a test and in the fixture they weigh with', async () => {
    for (const file of ['src/harness/floors.test.ts', 'src/engine/timing.test.ts', 'src/ui/screens/diff.test.ts', 'src/providers/retry.test.ts', 'src/harness/speed-fixture.ts']) {
      for (const code of STOPWATCHES) expect([file, code, (await refusals(file, code)).some((m) => m.startsWith('Rule 3'))]).toEqual([file, code, true]);
    }
  });

  it('lets a count through, a time handed on as a message’s, a time a duration back from now, and a provider test’s `as`', async () => {
    for (const code of COUNTS) expect([code, await refusals('src/tools/shell.test.ts', code)]).toEqual([code, []]);
    expect(await refusals('src/providers/retry.test.ts', 'const event = JSON.parse(line) as Event;')).toEqual([]);
  });

  it('refuses pid 0 fallbacks and every direct process signal, allowing only the shared helper', async () => {
    for (const file of ['src/harness/hosted.test.ts', 'src/workers/weigh.test.ts', 'src/providers/retry.test.ts', 'src/ui/screens/diff.test.tsx']) {
      for (const code of ["process.kill(pid ?? 0, 'SIGKILL');", "process.kill(-(pid ?? 0), 'SIGTERM');", "process.kill(-(shell.pid ?? 0), 'SIGTERM');", 'const pid = sh.pid ?? 0;']) {
        expect([file, code, await refusals(file, code)]).toEqual([file, code, expect.arrayContaining([expect.stringContaining('pid 0 signals the whole process group')])]);
      }
      for (const code of ['process.kill(0, "SIGKILL");', 'process.kill(1);', 'process.kill(NaN);', 'process.kill(-pid);', "process.kill(Number(stdout.trim()), 'SIGKILL');", 'process.kill(sh.pid);', 'const pid = 123; process.kill(pid, 0);', 'process.kill(pid ?? 0, 0);', 'process.kill(-(pid ?? 0), 0);', 'process["kill"](pid, 0);']) {
        expect([file, code, await refusals(file, code)]).toEqual([file, code, [expect.stringContaining('S247')]]);
      }
      for (const code of ['signalPid(pid, "SIGKILL");', 'signalPid(sh.pid, 0);', "const { pid } = sh; if (pid === undefined) throw new Error('no pid');"]) {
        expect([file, code, await refusals(file, code)]).toEqual([file, code, []]);
      }
    }
    expect(await refusals('src/workers/keeper-fixture.ts', 'process.kill(pid);')).toEqual([expect.stringContaining('S247')]);
    expect(await refusals('src/workers/jail-fixture.ts', 'process.kill(pid, signal);')).toEqual([]);
  });
});
