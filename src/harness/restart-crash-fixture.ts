// The controller shared by the restart-daemon tests and scripts/restart.mts crash. Only its own spawn handles are killed.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { toError } from '../core/result.js';
import { markOf, OWNER, thisOwner } from '../workers/owner-mark.js';
import { PROCESS_CUTS, processProof, invariantCounts, stepsOf, type Step } from './restart-proof-fixture.js';

type Proof = z.infer<typeof processProof>;
const HANDSHAKE_MS = 30_000;
export const RESTARTS = 100;
const INITIAL_SEED = 288;
const PROGRESS_EVERY = 25;
// Two pairs at a time (2026-11-19): a full run's CI machine has two processors and one test worker, so one pair after
// another left a processor idle, took 12-14 of the case's 15 minutes and met that limit on a slow machine.
const LANES = 2;
const XOR_LEFT = 13, XOR_RIGHT = 17, XOR_LAST = 5;
export const restartRandom = (initial: number): (() => number) => {
  let seed = initial;
  return () => { seed ^= seed << XOR_LEFT; seed ^= seed >>> XOR_RIGHT; seed ^= seed << XOR_LAST; return seed >>> 0; };
};

/** Await close even on a failed handshake, so failed proof leaves no fake daemon or open pipe behind. A daemon `held` at a
 *  step never leaves it, so its handshake times out as that step begins. */
export const daemonRound = async (phase: Proof['phase'], at: { readonly path: string; readonly home: string; readonly held?: Step }, cut: Proof['cut'], seed: number): Promise<Proof> => {
  const { path, home, held } = at, owner = markOf(thisOwner()), from = Date.now();
  const child = spawn(process.execPath, [fileURLToPath(new URL('./restart-process-fixture.ts', import.meta.url)), phase, path, cut, String(seed), held ?? ''], {
    env: { ...process.env, BRIEFY_HOME: home, [OWNER]: owner }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', error = '', proof: Proof | undefined, failure: Error | undefined;
  const closed = new Promise<void>((resolve) => {
    child.once('error', (cause) => { failure = cause; });
    child.once('close', (code, signal) => {
      if (phase === 'kill' ? signal !== 'SIGKILL' : code !== 0) failure ??= new Error(`exit ${String(code)}/${String(signal)}\n${error}`);
      resolve();
    });
  });
  const timedOut = (): void => {
    failure ??= new Error(`handshake timed out ${stepsOf(error, from, Date.now())}`);
    child.kill('SIGKILL');
  };
  const timeout = setTimeout(timedOut, HANDSHAKE_MS);
  child.stderr.on('data', (chunk: Buffer) => {
    error += chunk.toString();
    if (held !== undefined && error.includes(` ${held}\n`)) timedOut();
  });
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    if (!output.includes('\n') || proof !== undefined || failure !== undefined) return;
    try {
      proof = processProof.parse(JSON.parse(output.trim()));
      if (proof.phase !== phase || proof.seed !== seed || proof.cut !== cut || proof.owner !== owner) throw new Error('wrong daemon handshake');
      if (phase === 'kill') {
        writeFileSync(`${path}.expected`, JSON.stringify(proof));
        child.kill('SIGKILL');
      }
    } catch (cause) { failure = toError(cause); child.kill('SIGKILL'); }
  });
  try {
    await closed;
    if (failure !== undefined) throw failure;
    if (proof === undefined) throw new Error(`no completion proof\n${error}\n${output}`);
    if (violations(proof.counts) !== 0) throw new Error(`${JSON.stringify(proof.counts)}\n${error}`);
    return proof;
  } catch (cause) { throw new Error(`seed ${String(seed)} ${cut} ${phase}: ${toError(cause).message}`); }
  finally { clearTimeout(timeout); }
};

type Run = { readonly seed: number; readonly cut: Proof['cut'] };
export type RestartProof = {
  readonly initialSeed: number; readonly completedRestarts: number;
  readonly cuts: Readonly<Record<string, number>>;
  readonly counts: z.infer<typeof invariantCounts>;
  readonly runs: readonly Run[];
};
const violations = (counts: RestartProof['counts']): number =>
  counts.unownedRequests + counts.duplicatePrimaryOwners + counts.lostRecordedStates + counts.completionEvidenceViolations;
const shuffledCuts = (random: () => number): Proof['cut'][] => {
  const order = [...PROCESS_CUTS];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = random() % (i + 1), left = order[i], right = order[j];
    if (left !== undefined && right !== undefined) { order[i] = right; order[j] = left; }
  }
  return order;
};

/** Each kill/restart pair shares a short isolated home, including its inherited worktrees. */
const daemonPair = async (path: string, cut: Proof['cut'], seed: number): Promise<readonly [Proof, Proof]> => {
  const home = mkdtempSync('/tmp/briefy-owned-');
  try { return [await daemonRound('kill', { path, home }, cut, seed), await daemonRound('restarted', { path, home }, cut, seed)]; }
  finally { rmSync(home, { recursive: true, force: true }); }
};

/** The whole seeded order, drawn before a daemon starts: the same seeds and cuts however the pairs overlap. */
const plannedRuns = (): Run[] => {
  const random = restartRandom(INITIAL_SEED);
  const runs: Run[] = [];
  while (runs.length < RESTARTS) {
    for (const cut of shuffledCuts(random).slice(0, RESTARTS - runs.length)) runs.push({ seed: random(), cut });
  }
  return runs;
};

/** One of `of` equal cuts of the seeded order: a test file each, so CI's jobs run them side by side. */
export type Part = { readonly part: number; readonly of: number };
export const runsIn = ({ part, of }: Part): readonly Run[] => plannedRuns().slice(((part - 1) * RESTARTS) / of, (part * RESTARTS) / of);

/** Exactly 100 SIGKILL/reboot/awaited-close pairs, with a balanced, seeded order of transition boundaries, or one part of them.
 *
 *  `LANES` pairs run side by side, each on a store, repo and home of its own, so the order they end in changes no
 *  count. After a failure no lane takes another pair, and a pair under way is awaited before the failure is thrown. */
export const proveRestarts = async (root: string, part: Part = { part: 1, of: 1 }): Promise<RestartProof> => {
  const runs = runsIn(part);
  const counts = invariantCounts.parse(Object.fromEntries(Object.keys(invariantCounts.shape).map((key) => [key, 0])));
  const cuts = Object.fromEntries(PROCESS_CUTS.map((cut) => [cut, 0]));
  let next = 0, completedRestarts = 0, failure: Error | undefined;
  const pair = async (index: number, { seed, cut }: Run): Promise<void> => {
    const [killed, restarted] = await daemonPair(join(root, `owned-${String(index)}.sqlite`), cut, seed);
    if (restarted.recorded !== 'closed') throw new Error('restart returned before shutdown drained');
    for (const key of invariantCounts.keyof().options) counts[key] += killed.counts[key] + restarted.counts[key];
    completedRestarts += 1;
    cuts[cut] = (cuts[cut] ?? 0) + 1;
    if (violations(counts) !== 0) throw new Error(JSON.stringify({ seed, cut, completedRestarts, counts }));
    if (completedRestarts % PROGRESS_EVERY === 0) process.stdout.write(`owned restart harness: ${String(completedRestarts)}/${String(runs.length)} completed\n`);
  };
  const lane = async (): Promise<void> => {
    while (failure === undefined && next < runs.length) {
      const index = next, run = runs[index];
      next += 1;
      if (run !== undefined) await pair(index, run).catch((cause: unknown) => { failure ??= toError(cause); });
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  if (failure !== undefined) throw failure;
  return { initialSeed: INITIAL_SEED, completedRestarts, cuts, counts, runs };
};
