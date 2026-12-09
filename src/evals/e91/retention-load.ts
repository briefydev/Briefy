// E91's seeded many-task source lives in the daemon, never in the measured client's heap. It uses the
// existing E171 history, real store notifications and real event bus; only diff data is a scripted answer.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { EventBus } from '../../core/events.js';
import { WORKER } from '../../core/budgets.js';
import { hunksParams } from '../../core/rpc.js';
import { err, ok, type Result } from '../../core/result.js';
import type { Booted } from '../../harness/booted.js';
import { taking, type Handler } from '../../harness/taking.js';
import { fakeDone } from '../../harness/completion-fixture.js';
import { seed } from '../e171/workload.js';

const PROJECTS = 2;
const ACTIVE = 2;
const MAX_TASKS = 20_000;
const MAX_SEED = 0xffff_ffff;
const HISTORY_EVENTS = 32;
const VISIT_SUBJECTS = 64;
/** Four thousand streamed events per active subject, beyond its seeded history. */
const SATURATED_TURNS = 8;
const SWITCH_TURNS = 8;
const FILES = 8;
const FILE_LINES = 64;
export const RETENTION_ENV = 'BRIEFY_E91_RETENTION';
const configSchema = z.object({ seed: z.number().int().min(0).max(MAX_SEED), tasks: z.number().int().min(ACTIVE + 1).max(MAX_TASKS) }).strict();
/** An attached client sends its folder as `repo` on every call (client.ts withRepo); the step ignores it. */
const stepSchema = z.object({ repo: z.string().optional(), turn: z.number().int().nonnegative() }).strict();
type Attachment = Pick<Booted, 'store' | 'bus' | 'repo'>;
type Event = Parameters<EventBus['emit']>[0];
export type RetentionLoad = z.infer<typeof configSchema>;
export const retentionStepSchema = z.object({
  turn: z.number().int().nonnegative(), project: z.number().int().min(0).max(PROJECTS - 1),
  taskId: z.string().min(1), visitTaskId: z.string().min(1), token: z.string().regex(/^[a-f\d]{64}$/u),
  phase: z.enum(['visits', 'saturated', 'switches']), phaseTurn: z.number().int().nonnegative(),
  emitted: z.number().int().nonnegative(),
  /** Counts completed streamed steps, excluding seeded history; through is an actual bus sequence, not a count. */
  prefix: z.object({ turns: z.number().int().nonnegative(), events: z.number().int().nonnegative(), through: z.number().nonnegative() }).strict(),
}).strict();
export type RetentionStep = z.infer<typeof retentionStepSchema>;

export const retentionLoad = (env: NodeJS.ProcessEnv): RetentionLoad | null => {
  const raw = env[RETENTION_ENV];
  if (raw === undefined || raw === '') return null;
  try {
    return configSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error(`${RETENTION_ENV} needs JSON with an unsigned 32-bit seed and 3–20000 tasks`);
  }
};

/** Bounded phases keep one attachment for many visits and live-history saturation before switching.
 *  Subsequent cycles advance the historical rotation rather than repeating only its first 64 subjects. */
export const retentionTurn = (o: RetentionLoad, turn: number): Omit<RetentionStep, 'emitted' | 'prefix'> => {
  const visits = Math.min(VISIT_SUBJECTS, o.tasks - ACTIVE);
  const phases = [
    { phase: 'visits', turns: visits * PROJECTS, width: visits },
    { phase: 'saturated', turns: SATURATED_TURNS * PROJECTS, width: SATURATED_TURNS },
    { phase: 'switches', turns: SWITCH_TURNS, width: 1 },
  ] as const;
  const cycle = phases.reduce((n, phase) => n + phase.turns, 0);
  let at = turn % cycle;
  for (const p of phases) {
    if (at >= p.turns) { at -= p.turns; continue; }
    const project = Math.floor(at / p.width) % PROJECTS;
    const round = p.phase === 'switches' ? Math.floor(at / PROJECTS) : at % p.width;
    const offset = project * o.tasks;
    const visit = Math.floor(turn / cycle) * visits + round;
    return {
      turn, project, phase: p.phase, phaseTurn: at, taskId: String(offset + round % ACTIVE + 1),
      visitTaskId: String(offset + ACTIVE + 1 + (visit + o.seed % (o.tasks - ACTIVE)) % (o.tasks - ACTIVE)),
      token: createHash('sha256').update(`${String(o.seed)}:${String(turn)}`).digest('hex'),
    };
  }
  throw new Error('retention: invalid phase turn');
};

const insist = <T>(result: Result<T, Error>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};
const worker = (taskId: string): string => `retention-w${taskId}`;
const start = (taskId: string): Event => ({
  type: 'task.started', taskId, workerId: worker(taskId), adapter: 'scripted', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false,
});
const say = (b: Attachment, e: Event): void => {
  if (b.bus.emit(e) === null) throw new Error('retention: event store is closed');
};

const populate = (attachments: readonly Attachment[], o: RetentionLoad): void => {
  for (const [project, b] of attachments.entries()) {
    seed(b, project, o.tasks);
    for (let i = 0; i < o.tasks; i += 1) {
      const taskId = String(project * o.tasks + i + 1);
      const summary = `retention seed ${String(o.seed)} task ${taskId}`;
      insist(b.store.updateTask(taskId, { state: 'queued', workerId: worker(taskId),
        adapter: 'scripted', branch: `retention/${taskId}`, summary, lastAction: summary }));
      if (i < ACTIVE) insist(b.store.updateTask(taskId, { state: 'running' }));
      say(b, start(taskId));
      for (let event = 0; event < HISTORY_EVENTS; event += 1) {
        say(b, { type: 'worker.text', taskId, workerId: worker(taskId), text: `${summary} history ${String(event)}\n` });
      }
      if (i >= ACTIVE) insist(fakeDone(b.store, taskId, { summary }, b.bus));
    }
  }
};

/** Two eval routes on the ordinary daemon socket. No extra server or client-state inspection hook. */
export const retentionSource = (attachments: readonly Attachment[], input: RetentionLoad): ReadonlyMap<string, Handler> => {
  const o = configSchema.parse(input);
  if (attachments.length !== PROJECTS) throw new Error('retention: exactly two project attachments are required');
  populate(attachments, o);
  let next = 0;
  let busy = false;
  let completedEvents = 0;
  const revisions = new Map<string, number>();
  const step = taking(stepSchema, 'retention step needs a nonnegative integer turn', async ({ turn }) => {
    if (turn !== next) return err(`retention: expected turn ${String(next)}, received ${String(turn)}`);
    if (busy) return err('retention: a step is still completing');
    const t = retentionTurn(o, turn);
    const b = attachments[t.project];
    if (b === undefined) return err('retention: project attachment missing');
    busy = true;
    // Seeding also queues row notifications; let those finish before observing this step.
    await Promise.resolve();
    let emitted = 0, through = 0;
    const off = b.bus.subscribe((e) => { emitted += 1; through = e.seq; });
    try {
      const action = `retention ${String(turn)} ${t.token}`;
      insist(b.store.updateTask(t.taskId, { lastAction: action }));
      say(b, { type: 'worker.tool', taskId: t.taskId, workerId: worker(t.taskId), id: action, name: 'Read',
        input: { path: `src/retention-${t.taskId}.ts` }, parent: null });
      say(b, { type: 'worker.result', taskId: t.taskId, workerId: worker(t.taskId), id: action, tail: t.token, ok: true, lines: [action] });
      say(b, { type: 'worker.text', taskId: t.taskId, workerId: worker(t.taskId), text: `${action}\n` });
      const burst = t.phase === 'saturated' ? WORKER.timelineEvents : 0;
      for (let event = 0; event < burst; event += 1) {
        say(b, { type: 'worker.text', taskId: t.taskId, workerId: worker(t.taskId), text: `${action} saturated ${String(event)}\n` });
      }
      insist(fakeDone(b.store, t.visitTaskId, { summary: action }, b.bus));
      revisions.set(t.taskId, turn + 1);
      revisions.set(t.visitTaskId, turn + 1);
      // rowNews coalesces store writes in a microtask; the completed prefix includes those notifications.
      await Promise.resolve();
      next += 1;
      completedEvents += emitted;
      return ok({ ...t, emitted, prefix: { turns: next, events: completedEvents, through } });
    } finally { off(); busy = false; }
  });
  const hunks = taking(hunksParams, 'retention hunks need a taskId and optional file', ({ taskId, file, all }) => {
    const id = Number(taskId);
    if (!Number.isSafeInteger(id) || id < 1 || id > PROJECTS * o.tasks || String(id) !== taskId) return err('retention: unknown task');
    const files = Array.from({ length: FILES }, (_, i) => ({ file: `src/task-${taskId}/file-${String(i)}.ts`, added: FILE_LINES, removed: FILE_LINES }));
    if (file !== undefined && !files.some((f) => f.file === file)) return err('retention: unknown file');
    const shown = file === undefined ? all === true ? files : files.slice(0, 1) : files.filter((f) => f.file === file);
    const token = createHash('sha256').update(`${String(o.seed)}:${taskId}:${String(revisions.get(taskId) ?? 0)}`).digest('hex');
    return ok({ files, hunks: shown.map((f) => ({
      ...f, index: files.indexOf(f), at: 1,
      lines: Array.from({ length: FILE_LINES }, (_, line) => [`-${f.file}:${String(line)}:before`, `+${f.file}:${String(line)}:${token}`]).flat(),
    })) });
  });
  return new Map([['eval.retention.step', step], ['task.hunks', hunks]]);
};
