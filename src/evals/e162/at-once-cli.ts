// Independent CLI worktrees share only the batch clock and observed-token stop, not a Briefy boot.
import { arm } from './arm-cli.js';
import type { Job, Outcome } from './arms.js';
import type { BatchRun } from './at-once-briefy.js';
import { batchWindow } from './at-once-window.js';
import type { Experience } from './at-once-observation.js';
import { numberTotal } from './at-once-summary.js';

const SECOND_MS = 1000;
type Options = { readonly timeoutMs: number; readonly tokenLimit: number | null; readonly run?: typeof arm.run };
const unavailable = (error: unknown): Outcome => ({ done: false, branch: null, seconds: 0, result: null, tokens: null, usd: null, touches: 0, models: [], error: String(error) });
const sumKnown = (outcomes: readonly Outcome[]): number | null => numberTotal(outcomes.map((o) => o.tokens));
const cliExperience = (o: Outcome, at: { readonly filedAt: number; readonly endedAt: number; readonly state: Experience['state'] }): Experience => ({
  ...at, needs: [], peak: 1, peakWorkers: 1,
  waits: (o.cliObservation?.waits ?? []).map((w) => ({ ...w, taskId: '', on: 'CLI quota signal' })),
});
const cliState = (out: Outcome, to: number | undefined, cut: number): Experience['state'] => {
  if (out.cliObservation?.waits.some((w) => w.open) === true) return 'waiting';
  if (to === undefined || to > cut) return 'timed-out';
  return out.done ? 'settled' : 'failed';
};
export const cliTogether = async (jobs: readonly Job[], options: Options): Promise<BatchRun> => {
  const controller = new AbortController(), outcomes = new Map<string, Outcome>();
  const spans = new Map<string, { from: number; to?: number }>();
  let active = 0, peak = 0;
  const session = (id: string, phase: 'start' | 'end', at: number): void => {
    if (phase === 'start') { spans.set(id, { from: at }); active += 1; peak = Math.max(peak, active); }
    else { const span = spans.get(id); if (span !== undefined) span.to = at; active -= 1; }
  };
  let running: readonly Promise<void>[] = [];
  const end = await batchWindow(() => {
    running = jobs.map(async (job) => {
      const out = await (options.run ?? arm.run)({ ...job, signal: controller.signal, onSession: (phase, at) => { session(job.id, phase, at); } }).catch(unavailable);
      outcomes.set(job.id, out);
    });
    return running;
  }, { timeoutMs: options.timeoutMs, over: () => options.tokenLimit !== null && (sumKnown([...outcomes.values()]) ?? 0) >= options.tokenLimit,
    stop: async () => { controller.abort(); await Promise.allSettled(running); } });
  const rows = jobs.map((job) => {
    const out = outcomes.get(job.id) ?? unavailable('no outcome after stop'), span = spans.get(job.id);
    const filedAt = span?.from ?? end.filedAt, endedAt = Math.min(span?.to ?? end.endedAt, end.endedAt);
    const state = cliState(out, span?.to, end.endedAt);
    return { ...out, seconds: Math.max(0, endedAt - filedAt) / SECOND_MS, experience: cliExperience(out, { filedAt, endedAt, state }) };
  });
  return { end, outcomes: rows, events: [], limits: { sessions: jobs.length, peak, sessionsStarted: spans.size, worktreesMade: spans.size, resultsToMerge: jobs.length, resultsMerged: 0 },
    knownTokens: sumKnown(rows), usageIssues: rows.filter((o) => o.tokens === null).map((_, i) => `CLI result ${String(i + 1)} did not report usage`) };
};
