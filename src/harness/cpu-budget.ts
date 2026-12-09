// **One worker never takes the machine** (the owner, 2026-10-28: "CPU budget + pause"). Task #2300's worker started a
// local model server in its checkout at 02:21, and the machine sat at a load of 13 to 48 for hours: every check and the
// merge queue's runs went red on time, and nothing said why. Once a minute each process's CPU is read (`workers/cpu.ts`);
// one that spent half a core or more since the last look is weighed to the running task whose checkout it runs in, where
// it carries this daemon's mark (`owned.ts`), alone or with a worker's leg after it — a process the worker started and
// let go of included, which a tree from the worker's own process misses. A task over its `workerCores` (a limit: half
// the cores unless set) at ten looks in a row is paused at its checkpoint, said with what ran; `/resume` takes it up, and
// the limit is a repo's `.briefy.json` or the daemon's to raise. A task you drive yourself is not paused: a room, or a
// worker whose terminal you opened. **It pauses only.** It stops no process itself, and that stays off until the owner
// says so: what is over half a core may be the worker's own CLI, in the middle of its checkpoint. The pause, once it lands,
// ends what the worker left running, as `/pause` does (`pool.ts closeLeg`); its files and branch stay.
import { realpath } from 'node:fs/promises';
import { tryCatch, type Result } from '../core/result.js';
import { taskRows, type TaskRow } from '../memory/store.js';
import { marksOf, spentTable, type Spent } from '../workers/cpu.js';
import { markOf, ownerOf, SAME_OWNER_S, thisOwner } from '../workers/owned.js';
import { cwdsOf } from '../workers/weigh.js';
import type { EventBus } from '../core/events.js';
import type { Store } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';

/** A minute between looks: a test run is minutes of many cores and ends; a model server is hours and does not. */
const EVERY_MS = 60_000;
/** Looks in a row over the budget before the task is paused: ten minutes. */
export const LOOKS = 10;
/** Looks a refused pause is asked again at, the first included; then not until the task has been under its budget. */
const ASKS = LOOKS;
/** What a process must have spent since the last look to count toward the existing per-task pause. */
const HEAVY = 0.5;
const MS = 1000;

/** What the watch reads of an attached repo (`booted.ts Booted`): its rows, its tasks' pause, where a refused one is
 *  said, and a worker's terminal, which a pool's worker has only while you have it open. */
export type Repo = { readonly repo: string; readonly store: Pick<Store, 'tasks'>; readonly tasks: Pick<TaskControls, 'pause'>; readonly bus: Pick<EventBus, 'emit'>; readonly runner: { readonly screen: (taskId: string) => Result<{ readonly live: () => boolean }, string> } | null };
/** How the machine is read; the real one in production, a played one in a test. */
export type CpuMachine = {
  readonly table: () => Promise<Result<readonly Spent[], string>>;
  readonly cwds: (pids: readonly number[]) => Promise<ReadonlyMap<number, string>>;
  readonly marks: (pids: readonly number[]) => Promise<ReadonlyMap<number, string>>;
  readonly now: () => number;
  /** The mark this daemon's processes carry. */
  readonly mark: string;
};
const THIS_MACHINE: CpuMachine = { table: spentTable, cwds: cwdsOf, marks: marksOf, now: () => Date.now(), mark: markOf(thisOwner()) };

type Measured = Spent & { readonly cores: number };
/** `worker`: what a pool's worker started carries its leg's mark; what the daemon ran there itself carries its own. */
type Seen = Measured & { readonly worker: boolean };
type Charged = { readonly repo: Repo; readonly task: TaskRow; readonly procs: readonly Seen[] };

/** A path with its links followed, read off the loop (design §4.1), or as it is where it is not there. */
const resolved = async (path: string): Promise<string> => {
  const r = await tryCatch(() => realpath(path));
  return r.ok ? r.value : path;
};
/** This daemon's own, or a leg's it runs: both name the same owner. */
const ours = (mark: string, mine: string): boolean => {
  const owner = ownerOf(mark);
  return owner !== null && markOf(owner) === mine;
};
const inside = (cwd: string, checkout: string): boolean => cwd === checkout || cwd.startsWith(`${checkout}/`);

/** A task you drive yourself: a room's CLI, or a worker whose terminal you opened. */
const driven = (repo: Repo, task: TaskRow): boolean => {
  const screen = repo.runner?.screen(task.id);
  return task.room !== '' || (screen?.ok === true && screen.value.live());
};

/** Each measured process of this daemon's, weighed to the running task whose checkout it runs in. */
const chargeTo = async (measured: readonly Measured[], repos: readonly Repo[], m: CpuMachine): Promise<ReadonlyMap<string, Charged>> => {
  const live = repos.flatMap((repo) => taskRows(repo.store).filter((t) => (t.state === 'running' || t.state === 'verifying') && (t.worktree ?? '') !== '').map((task) => ({ repo, task })));
  if (measured.length === 0 || live.length === 0) return new Map();
  const running = await Promise.all(live.map(async (r) => ({ ...r, at: await resolved(r.task.worktree ?? '') })));
  const pids = measured.map((p) => p.pid);
  const [cwds, marks] = await Promise.all([m.cwds(pids), m.marks(pids)]);
  const charged = new Map<string, Charged>();
  const seen = measured.filter((h) => ours(marks.get(h.pid) ?? '', m.mark)).map((h): Seen => ({ ...h, worker: marks.get(h.pid) !== m.mark }));
  for (const p of seen) {
    const cwd = cwds.get(p.pid);
    const at = cwd === undefined ? null : await resolved(cwd);
    const owner = at === null ? undefined : running.find((r) => inside(at, r.at));
    if (owner === undefined) continue;
    const was = charged.get(owner.task.id);
    charged.set(owner.task.id, { repo: owner.repo, task: owner.task, procs: [...(was?.procs ?? []), p] });
  }
  return charged;
};

const coresOf = (procs: readonly Measured[]): number => procs.reduce((sum, p) => sum + p.cores, 0);

/** What a paused task says ran: its heaviest processes by name, and how much of the machine they held. */
const overLine = (cores: number, budget: number, procs: readonly Measured[]): string => {
  const names = [...new Set(procs.toSorted((a, b) => b.cores - a.cores).map((p) => p.name))].join(', ');
  return `it held ${cores.toFixed(1)} cores for ${String(LOOKS)} min (${names}), over its budget of ${String(budget)}`;
};

export type CpuWatch = { readonly tick: () => Promise<void>; readonly stop: () => void };

/** CPU since the preceding sample, including idle and fractional cores: those are measurements too. The same process is
 *  its pid and its start, read a little apart as an owner's is (`owned.ts`). */
const spentIn = (table: readonly Spent[], last: ReadonlyMap<number, Spent>, seconds: number): readonly Measured[] =>
  seconds <= 0 ? [] : table.flatMap((p): Measured[] => {
    const was = last.get(p.pid);
    if (was === undefined || Math.abs(p.start - was.start) > SAME_OWNER_S) return [];
    const cores = (p.cpu - was.cpu) / seconds;
    return Number.isFinite(cores) && cores >= 0 ? [{ ...p, cores }] : [];
  });

export const watchCpu = (d: { readonly all: () => readonly Repo[]; readonly cores: (repo: string) => number; readonly weigh?: (adapter: string, cores: number) => void; readonly machine?: CpuMachine; readonly everyMs?: number }): CpuWatch => {
  const m = d.machine ?? THIS_MACHINE;
  let last = new Map<number, Spent>();
  let lastAt: number | null = null;
  const over = new Map<string, number>();
  /** One task's look: one more in a row over its budget, or none; a pause asked for at `LOOKS`, and where it is refused at
   *  the next ones, said once. */
  const weigh = (id: string, c: Charged): void => {
    const cores = coresOf(c.procs);
    const budget = d.cores(c.repo.repo);
    const looks = cores >= budget && !driven(c.repo, c.task) ? (over.get(id) ?? 0) + 1 : 0;
    if (looks === 0) over.delete(id);
    else over.set(id, looks);
    if (looks < LOOKS || looks >= LOOKS + ASKS) return;
    const held = overLine(cores, budget, c.procs);
    const asked = c.repo.tasks.pause(id, `${held} — /resume goes on, or raise workerCores in limits`);
    if (asked.ok) over.delete(id);
    else if (looks === LOOKS) c.repo.bus.emit({ type: 'task.alert', taskId: id, kind: 'declared', detail: `${held}, and could not be paused: ${asked.error}` });
  };
  const tick = async (): Promise<void> => {
    const table = await m.table();
    if (!table.ok) return;
    const now = m.now();
    const measured = spentIn(table.value, last, lastAt === null ? 0 : (now - lastAt) / MS);
    last = new Map(table.value.map((p) => [p.pid, p]));
    lastAt = now;
    const charged = await chargeTo(measured, d.all(), m);
    for (const id of [...over.keys()]) if (!charged.has(id)) over.delete(id);
    for (const [id, c] of charged) {
      // Start admission reads only what carries the daemon's own mark, as it did before a worker's leg was seen here: its
      // highest reading is kept until a restart (`limits.ts weighCpu`), so one worker's test run would hold every start.
      const own = c.procs.filter((p) => !p.worker);
      if (own.length > 0 && c.task.state === 'running' && c.task.adapter !== null) d.weigh?.(c.task.adapter, coresOf(own));
      weigh(id, { ...c, procs: c.procs.filter((p) => p.cores >= HEAVY) });
    }
  };
  const timer = setInterval(() => { void tick(); }, d.everyMs ?? EVERY_MS);
  timer.unref();
  return { tick, stop: () => { clearInterval(timer); } };
};
