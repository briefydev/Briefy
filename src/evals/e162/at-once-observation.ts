// Cards and the stops they cause are one interruption. These are recorded signals, never human minutes.
import { z } from 'zod';
import type { Stamped } from '../../core/events.js';

const SECOND_MS = 1000;
const need = z.object({ id: z.string(), taskId: z.string(), kind: z.enum(['question', 'permission', 'resume', 'review', 'budget']), at: z.number() });
const wait = z.object({ taskId: z.string(), kind: z.string(), on: z.string(), from: z.number(), to: z.number(), seconds: z.number(), open: z.boolean() });
export const experienceSchema = z.object({
  state: z.enum(['settled', 'waiting', 'timed-out', 'failed']), filedAt: z.number(), endedAt: z.number(),
  needs: z.array(need), waits: z.array(wait), peak: z.number(), peakWorkers: z.number(),
});
export type Experience = z.infer<typeof experienceSchema>;
type Need = z.infer<typeof need>;
type Wait = z.infer<typeof wait>;
const keyOf = (e: Stamped, taskId: string): string => `${e.repo ?? ''}:${taskId}`;
const budgetWord = (line: string): boolean => /allowance|budget|(?:past|over|reached).*day|day.*(?:ceiling|limit)|request.*limit/iu.test(line);

type Kinds = { readonly reviews: ReadonlySet<string>; readonly permissions: ReadonlySet<string> };
const cardKind = (e: Extract<Stamped, { type: 'question.asked' }>, kinds: Kinds): Need['kind'] => {
  if (kinds.reviews.has(e.questionId)) return 'review';
  if (kinds.permissions.has(e.questionId) || e.kind === 'permission') return 'permission';
  return e.questionId.startsWith('request-') ? 'budget' : 'question';
};
const signalNeeds = (e: Stamped, kinds: Kinds): Need[] => {
  const at = e.at;
  if (e.type === 'permission.request') return [{ id: e.requestId, taskId: e.taskId, kind: 'permission', at }];
  if (e.type === 'question.asked') return [{ id: e.questionId, taskId: e.taskId ?? '', kind: cardKind(e, kinds), at }];
  if (e.type === 'task.review-decision' && e.choice === 'waiting') return [{ id: e.questionId, taskId: e.taskId, kind: 'review', at }];
  if (e.type === 'task.paused') return [{ id: `pause-${String(e.seq)}`, taskId: e.taskId, kind: budgetWord(e.why) ? 'budget' : 'resume', at }];
  return [];
};
const extraNeeds = (e: Stamped): Need[] => {
  if (e.type === 'supervisor.decided' && e.outcome === 'parked' && budgetWord(e.what)) return [{ id: `budget-${e.taskId}`, taskId: e.taskId, kind: 'budget', at: e.at }];
  if (e.type === 'task.done') return (e.needs ?? []).map((_, i) => ({ id: `report-${e.taskId}-${String(i)}`, taskId: e.taskId, kind: 'question', at: e.at }));
  return [];
};
const needKey = (e: Stamped, n: Need, episode: string): string => n.kind === 'budget' ? `${episode}:budget` : `${e.repo ?? ''}:${n.id}`;
const needsOf = (events: readonly Stamped[]): Need[] => {
  const out = new Map<string, Need>(), episodes = new Map<string, number>(), pending = new Set<string>();
  const kinds: Kinds = {
    reviews: new Set(events.flatMap((e) => e.type === 'task.review-decision' ? [e.questionId] : [])),
    permissions: new Set(events.flatMap((e) => e.type === 'permission.request' ? [e.requestId] : [])),
  };
  for (const e of events) {
    if (e.type === 'task.resumed') { const key = keyOf(e, e.taskId); episodes.set(key, (episodes.get(key) ?? 0) + 1); }
    for (const n of [...signalNeeds(e, kinds), ...extraNeeds(e)]) {
      const task = keyOf(e, n.taskId), episode = `${task}:${String(episodes.get(task) ?? 0)}`;
      if (n.kind === 'resume' && pending.has(episode)) continue;
      const key = needKey(e, n, episode);
      if (!out.has(key)) out.set(key, n);
      pending.add(episode);
    }
  }
  return [...out.values()];
};

type OpenWait = Pick<Wait, 'taskId' | 'kind' | 'on' | 'from'>;
const waitFor = (e: Stamped): OpenWait | null => {
  if (e.type !== 'task.alert' || e.wait === undefined) return null;
  const kind = e.wait.on === 'day' ? 'day' : e.wait.kind === 'vendor' && /429|rate.limit/iu.test(e.detail) ? 'rate-limit' : e.wait.kind;
  return { taskId: e.taskId, kind, on: e.wait.on, from: e.at };
};
const interval = (w: OpenWait, to: number): Omit<Wait, 'open'> => ({ ...w, to, seconds: Math.max(0, to - w.from) / SECOND_MS });
const waitsOf = (events: readonly Stamped[], ended: number): Wait[] => {
  const open = new Map<string, OpenWait>(), out: Wait[] = [];
  const close = (key: string, to: number): void => {
    const old = open.get(key);
    if (old !== undefined) { out.push({ ...interval(old, to), open: false }); open.delete(key); }
  };
  const changed = (key: string, next: OpenWait): void => {
    const old = open.get(key);
    if (old?.kind === next.kind && old.on === next.on) return;
    close(key, next.from); open.set(key, next);
  };
  for (const e of events) {
    const task = 'taskId' in e && typeof e.taskId === 'string' ? e.taskId : '', key = keyOf(e, task), next = waitFor(e);
    if (next !== null) changed(key, next);
    if (['task.started', 'task.resumed', 'task.done', 'worker.tool', 'worker.text'].includes(e.type)) close(key, e.at);
    if (e.type !== 'worker.quota') continue;
    const quotaKey = `quota:${e.adapter}:${e.window}`;
    if (e.status === 'rejected') changed(quotaKey, { taskId: '', kind: 'quota-signal', on: `${e.adapter}:${e.window}`, from: e.at });
    else close(quotaKey, e.at);
  }
  return [...out, ...[...open.values()].map((w) => ({ ...interval(w, ended), open: true }))];
};
const peaksOf = (events: readonly Stamped[]): Pick<Experience, 'peak' | 'peakWorkers'> => {
  const active = new Map<string, string>(); let peak = 0, peakWorkers = 0;
  for (const e of events) {
    if (e.type === 'task.started') active.set(keyOf(e, e.taskId), e.repo ?? '');
    if ('taskId' in e && typeof e.taskId === 'string' && ['task.done', 'task.failed', 'task.paused', 'task.verifying'].includes(e.type)) active.delete(keyOf(e, e.taskId));
    peakWorkers = Math.max(peakWorkers, active.size);
    peak = Math.max(peak, new Set(active.values()).size);
  }
  return { peak, peakWorkers };
};
/** Unanswered cards keep a batch alive; automatic answers are not a measured human action. */
export const awaitingAnswer = (seen: readonly Stamped[]): boolean => {
  const open = new Set<string>();
  for (const e of seen) {
    if (e.type === 'question.asked') open.add(e.questionId);
    if (e.type === 'question.answered') open.delete(e.questionId);
  }
  return open.size > 0;
};
/** One shared boot has globally ordered event ids. Repeat delivery must not inflate any count. */
export const experienceOf = (seen: readonly Stamped[], at: Pick<Experience, 'filedAt' | 'endedAt' | 'state'>): Experience => {
  const events = [...new Map(seen.map((e) => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  return { ...at, needs: needsOf(events), waits: waitsOf(events, at.endedAt), ...peaksOf(events) };
};
export const countsByKind = (rows: readonly { readonly kind: string }[]): Readonly<Record<string, number>> =>
  Object.fromEntries([...Map.groupBy(rows, (row) => row.kind)].map(([kind, list]) => [kind, list.length]));
