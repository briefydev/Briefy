// User flow: the daemon crashes with six tasks in flight, boots again, and every task is there to resume.
// E58 — crash recovery (plan §0f): a daemon that dies with six tasks in flight loses none of them. The rows were
// `running` in a store on disk; the next boot marks each one paused and resumable by id, the board tells the
// truth about what happened, and nothing is silently lost. In-process: the first boot is abandoned without stop,
// which is what a SIGKILL leaves behind — a store with running rows and no process — and the second boot is the
// recovery path itself (pauseInterrupted). The by-hand form is the same with a real `kill -9` on the daemon.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KILL } from '../../core/budgets.js';
import { sleep } from '../../core/time.js';
import { tempRepo } from '../../workers/fixture.js';
import type { Booted } from '../../harness/boot.js';
import { OK_COLUMN, allPass, bootOn, ratio, runEval, runningRows, sampleOf, slowWorker, type Sample, write } from '../kit.js';

type Metrics = { readonly inFlight: number; readonly recovered: number; readonly resumable: number; readonly lost: number };

/** Longer than the eval: these workers are still "running" when the daemon is abandoned. */
const LEG_MS = 60_000;
const SETTLE_MS = 200;
const POLLS = 100;

const stuck = slowWorker(LEG_MS, 'too late');

await runEval<Metrics>({
  id: 'e58',
  casesPath: 'src/evals/sets/e58.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'recovered', label: 'tasks recovered', align: 'right' }, { key: 'lost', label: 'lost', align: 'right' }],
  footer: 'gate: every task that was running when the daemon died is paused and resumable by id after the next boot; none lost, none still "running"',
  run: async () => {
    const repo = await tempRepo();
    const db = join(await mkdtemp(join(tmpdir(), 'briefy-e58-')), 'store.sqlite');
    // On a dial that asks: a folder nobody dialled is on full-auto, switched on (`shadow.ts DEFAULT_PROFILE`, the owner
    // 2026-12-04), and there a restart carries what it cut short on by itself (`restart.ts goOn`) — no pause is left to
    // read. Every other dial leaves the pause for the owner's `/resume`, which is what this gate reads.
    const boot = (): Promise<Booted> => bootOn(repo, db, [stuck], { dial: 'auto-edits' });
    const first = await boot();
    const ids = Array.from({ length: KILL.wipLimit }, (_, i) => String(i + 1));
    for (const id of ids) void first.runner?.run(id, `task ${id}`, 'implement');
    for (let i = 0; i < POLLS && runningRows(first) < ids.length; i += 1) await sleep(SETTLE_MS);
    const inFlight = runningRows(first);
    // The daemon dies here: no stop, no cleanup — the store is what a SIGKILL leaves.
    const second = await boot();
    const rows = second.store.tasks();
    const after = rows.ok ? rows.value.filter((r) => ids.includes(r.id)) : [];
    const recovered = after.filter((r) => r.state === 'paused' && r.summary.includes('/resume')).length;
    const resumable = after.filter((r) => second.runner?.resumable(r.id).ok === true).length;
    const lost = ids.length - after.length + after.filter((r) => r.state === 'running').length;
    await second.stop();
    await first.stop();
    const ok = inFlight === ids.length && recovered === ids.length && resumable === ids.length && lost === 0;
    write(`  ${ok ? 'ok ' : 'BAD'} in flight ${String(inFlight)} · recovered ${String(recovered)} · resumable ${String(resumable)} · lost ${String(lost)}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e58', candidate: 'restart', caseId: 'e58-01', ok, metrics: { inFlight, recovered, resumable, lost } })];
    return [allPass('restart', samples, { recovered: ratio(recovered, ids.length), lost: String(lost) })];
  },
});
