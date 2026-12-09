// E22 — start (R1): the daemon answers on its socket long before any worker CLI has booted, so the client is
// never blank. A real daemon process on a throwaway home and repo; the pool warms behind it.
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sleep } from '../../core/time.js';
import { connect } from '../../ui/client.js';
import { tempRepo } from '../../workers/fixture.js';
import { OK_COLUMN, allPass, runEval, sampleOf, summarize, type Sample, write } from '../kit.js';

type Metrics = { readonly listenMs: number; readonly statusMs: number };

const LISTEN_MAX_MS = 3000;
const POLL_MS = 25;
const GIVE_UP_MS = 30_000;
const LOG_TAIL = 600;
/** **How many daemons are started, because one launch is one sample** (1.46, §25.77). This gate is a promise
 *  about what a person waits for, so it is measured in wall-clock and cannot be moved to CPU time — but a single
 *  reading is whatever the machine was doing during that one second, and at load average 20 it read 3,380 ms
 *  against this 3,000 ms budget while nothing about the daemon had changed. Three launches, and the middle one
 *  is gated: one stalled start cannot be the median, and a daemon that is genuinely slower to listen makes every
 *  start slower and moves it. The budget is untouched; what changed is which number it is applied to. Three and
 *  not five because each launch is a real process — the cost is stated in the note. */
const LAUNCHES = 3;
/** How long a stopped daemon has to exit before it is killed outright. */
const EXIT_GRACE_MS = 5000;

type Launch = { readonly listenMs: number; readonly statusMs: number; readonly log: string };

/** One daemon, started and asked for its status, then stopped **and gone before the next launch**: how long until
 *  the socket answered, how long until it answered a call, and its log for the line that failed. The next launch
 *  used to start while this one was still shutting down, so each later sample shared the machine with the last
 *  one's exit. A daemon that exits before it listens ends the wait there: its log already says why. */
const launch = async (repo: string): Promise<Launch> => {
  const home = await mkdtemp(join(tmpdir(), 'briefy-home-'));
  const socket = join(home, 'briefy.sock');
  const started = performance.now();
  // The same flags this bun runs with, as the CLI starts the daemon.
  const logPath = join(home, 'daemon.log');
  const fd = openSync(logPath, 'a');
  const daemon = spawn(process.execPath, [...process.execArgv, join(process.cwd(), 'src', 'daemon.ts')], { cwd: repo, env: { ...process.env, BRIEFY_HOME: home }, stdio: ['ignore', fd, fd] });
  const exited = new Promise<true>((resolve) => {
    daemon.once('exit', () => {
      resolve(true);
    });
  });
  let listenMs = Number.POSITIVE_INFINITY;
  let statusMs = Number.POSITIVE_INFINITY;
  while (daemon.exitCode === null && daemon.signalCode === null && performance.now() - started < GIVE_UP_MS) {
    const c = await connect(socket);
    if (c.ok) {
      listenMs = performance.now() - started;
      const s = await c.value.call('status');
      statusMs = performance.now() - started;
      c.value.close();
      if (!s.ok) write(`  status failed: ${s.error}`);
      break;
    }
    await sleep(POLL_MS);
  }
  // Read before the stop, so the tail is what the daemon did while it was waited on, not its shutdown.
  const log = (await readFile(logPath, 'utf8').catch(() => '')).slice(-LOG_TAIL);
  daemon.kill('SIGTERM');
  if (!(await Promise.race([exited, sleep(EXIT_GRACE_MS).then(() => false)]))) {
    daemon.kill('SIGKILL');
    await exited;
  }
  closeSync(fd);
  return { listenMs, statusMs, log };
};

await runEval<Metrics>({
  id: 'e22',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'listen', label: 'socket answers after (ms)', align: 'right' },
  ],
  footer: `gate: the socket answers within ${String(LISTEN_MAX_MS)} ms of launch, before the pool has warmed (median of ${String(LAUNCHES)})`,
  run: async () => {
    const repo = await tempRepo();
    const starts: Launch[] = [];
    for (let i = 0; i < LAUNCHES; i += 1) starts.push(await launch(repo));
    const listenMs = summarize(starts.map((s) => s.listenMs)).p50;
    const statusMs = summarize(starts.map((s) => s.statusMs)).p50;
    const ok = listenMs <= LISTEN_MAX_MS;
    // **The log of every launch that missed, never the last one's**: two launches that never listened and a third
    // that did made a red that printed `listening on …` — the log of the one launch that was fine.
    if (!ok) starts.forEach((s, i) => { if (s.listenMs > LISTEN_MAX_MS) write(`  daemon log, launch ${String(i + 1)} of ${String(LAUNCHES)} (socket after ${s.listenMs.toFixed(0)} ms): ${s.log}`); });
    write(`  ${ok ? 'ok ' : 'BAD'} socket after ${listenMs.toFixed(0)} ms · status after ${statusMs.toFixed(0)} ms · median of ${String(LAUNCHES)}: ${starts.map((s) => s.listenMs.toFixed(0)).join(' ')}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e22', candidate: 'daemon', caseId: 'start', ok, metrics: { listenMs, statusMs } })];
    return [allPass('daemon', samples, { listen: listenMs.toFixed(0) })];
  },
});
