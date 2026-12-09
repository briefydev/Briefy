// Measure the existing verifier on this checkout without changing its commands or jail.
// Run on a committed tree: bun scripts/verify-profile.mts <base> <label> [--inner-jail=off]
// It verifies twice: once fresh, then again on the same tree, as a fix round, review or merge would, to count reuse.
// A jailed run records attempted commands, never a successful performance baseline.
// --inner-jail=off runs the checks without the verifier's own jail (inside a worker, its seatbelt still holds):
// real check seconds where a nested seatbelt is refused, labelled as such, never the production boundary.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { ok } from '../src/core/result.js';
import { useReceipts } from '../src/harness/receipts.js';
import { verifyWorktree } from '../src/harness/verify.js';
import type { ReceiptStore } from '../src/memory/store-receipts.js';
import { detectJailBackend, jailForCheckout, unjailed, type Jail } from '../src/workers/jail.js';
import { JAILED } from '../src/workers/jail-backend.js';
import { gitWritableOf } from '../src/workers/worktree.js';
import type { Report } from '../src/workers/report.js';

const cwd = process.cwd();
const git = (...args: readonly string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const [base, label, flag] = process.argv.slice(2);
if (base === undefined || label === undefined || !/^[\w-]+$/u.test(label) || (flag !== undefined && flag !== '--inner-jail=off')) {
  throw new Error('usage: bun scripts/verify-profile.mts <base> <label: letters, digits, _ or -> [--inner-jail=off]');
}
const innerJail = flag === undefined;
if (git('status', '--porcelain') !== '') throw new Error('commit the work first: profiling requires a clean tree');
const backend = detectJailBackend();
if (!backend.ok) throw new Error(backend.error);
const from = git('rev-parse', '--verify', `${base}^{commit}`);
const head = git('rev-parse', 'HEAD');
const tree = git('rev-parse', 'HEAD^{tree}');
const directory = join(cwd, '.verify-measure', label);
await mkdir(directory, { recursive: true });

type Attempt = { readonly command: string; readonly timing: string };
const attempts: Attempt[] = [];
const measured = (jail: Jail): Jail => ({
  ...jail,
  forChecks: () => measured(jail.forChecks()),
  wrap: (file, args) => {
    const wrapped = jail.wrap(file, args);
    const timing = join(directory, `${String(attempts.length + 1)}.time`);
    attempts.push({ command: args.at(-1) ?? file, timing });
    // Timing goes to a separate file: adding stderr would change ranNothing's verdict.
    return { file: '/usr/bin/time', args: ['-p', '-o', timing, wrapped.file, ...wrapped.args] };
  },
});
// The verifier's jail marks what it runs (jail.ts MARKED) and checks get a sanitized env, so without it a check
// inside a worker would lose the mark: vitest would put its test home under $HOME, and onHost cases would run.
const mark = process.env[JAILED] ?? '';
const marked = (jail: Jail): Jail => (mark === '' ? jail : {
  ...jail,
  forChecks: () => marked(jail.forChecks()),
  wrap: (file, args) => ({ file: '/usr/bin/env', args: [`${JAILED}=${mark}`, file, ...args] }),
});
const changed = git('diff', '--name-only', `${from}..HEAD`).split('\n').filter((path) => path !== '');
const report: Report = {
  kind: 'report', summary: 'verification profile',
  changes: changed.map((path) => ({ path, kind: 'modified', note: 'profiled committed change' })),
  decisions: [], open_questions: [], lessons: [], confidence: null, done_when: [], findings: [],
};
// An in-memory receipt book stands in for the daemon's store: the first verification finds none and keeps its passes,
// the second, on the same tree and contract, is what a fix round, review or merge would run (`receipts.ts`).
const receipts = new Map<string, Parameters<ReceiptStore['keepReceipt']>[0]>();
useReceipts({ findReceipt: (key) => ok(receipts.get(key) ?? null), keepReceipt: (r) => ok(void receipts.set(r.key, r)) });
const jail = measured(innerJail ? jailForCheckout(backend.value, cwd, gitWritableOf(cwd)) : marked(unjailed()));
const verified = async (): Promise<{ readonly verdict: Awaited<ReturnType<typeof verifyWorktree>>; readonly elapsedSeconds: number; readonly from: number }> => {
  const at = attempts.length;
  const started = performance.now();
  const verdict = await verifyWorktree({ cwd, base: from, checksRef: from, mode: 'implement', report, jail });
  return { verdict, elapsedSeconds: (performance.now() - started) / 1000, from: at };
};
const first = await verified();
const again = await verified();
const commands = await Promise.all(attempts.map(async (attempt) => {
  const text = await readFile(attempt.timing, 'utf8').catch(() => '');
  const seconds = /^real\s+([\d.]+)$/mu.exec(text)?.[1];
  return { command: attempt.command, seconds: seconds === undefined ? null : Number(seconds) };
}));
const hostOnly = innerJail && mark !== '';
const reused = (v: typeof first.verdict): readonly string[] => v.checks.filter((c) => c.reused === true).map((c) => c.name);
const result = {
  head, tree, base: from, backend: backend.value, innerJail, hostOnly,
  elapsedSeconds: first.elapsedSeconds, commandCount: again.from, commands: commands.slice(0, again.from), verdict: first.verdict,
  sameTree: { elapsedSeconds: again.elapsedSeconds, commandCount: commands.length - again.from, commands: commands.slice(again.from), reused: reused(again.verdict), verdict: again.verdict },
};
const output = join(directory, 'profile.json');
await writeFile(output, `${JSON.stringify(result, null, 2)}\n`);
for (const c of result.commands) console.log(`${c.seconds === null ? 'unmeasured' : `${String(c.seconds)}s`}\t${c.command}`);
console.log(`${String(result.commandCount)} command attempts; verifier ${first.elapsedSeconds.toFixed(3)}s; passed=${String(first.verdict.passed)}; ungated=${String(first.verdict.ungated === true)}`);
for (const c of result.sameTree.commands) console.log(`same tree: ${c.seconds === null ? 'unmeasured' : `${String(c.seconds)}s`}\t${c.command}`);
console.log(`same tree again: ${String(result.sameTree.commandCount)} command attempts; verifier ${again.elapsedSeconds.toFixed(3)}s; passed=${String(again.verdict.passed)}; reused ${result.sameTree.reused.join(', ') || 'none'}`);
const kind = hostOnly ? 'HOST-ONLY: jailed attempts are not a performance baseline' : innerJail ? 'host measurement' : 'checks without the verifier jail: not the production boundary';
console.log(`${kind}; ${output}`);
if (hostOnly || !first.verdict.passed || first.verdict.ungated === true || !again.verdict.passed) process.exitCode = 1;
