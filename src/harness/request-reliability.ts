// A retained bound-work cohort, not all conversation turns or an inferred semantic success rate.
import type { Stamped } from '../core/events.js';
import { attempt, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { diagnosticKind, diagnosticParent, diagnosticSource, diagnosticWork, DIAGNOSTIC_SOURCES } from './request-diagnostics.js';

type Diagnostic = Extract<Stamped, { readonly type: 'request.diagnostic' }>;
const PAGE = 1000, PAGES = 20, PERCENT = 100;
const keyOf = (request: RequestIdentity): string => JSON.stringify([request.repo, request.ref, request.at]);
type Cohort = { readonly roots: ReadonlySet<string>; readonly work: ReadonlyMap<string, { readonly at: number; readonly root: string }>; readonly tasks: ReadonlyMap<string, { readonly row: TaskRow; readonly root: string }>; readonly excluded: number };
const cohortOf = (store: Store, repo: string): Cohort => {
  const tasks = store.tasks();
  if (!tasks.ok) throw tasks.error;
  const goals = store.goals();
  if (!goals.ok) throw goals.error;
  const roots = new Set<string>(), bound = new Map<string, { readonly row: TaskRow; readonly root: string }>();
  const retained = new Map<string, { readonly at: number; readonly root: string }>();
  let excluded = 0;
  const work = [...tasks.value.map((row) => ({ kind: 'task' as const, row })), ...goals.value.map((row) => ({ kind: 'goal' as const, row }))];
  for (const item of work.filter((entry) => (entry.row.repo ?? '') === repo)) {
    const parent = diagnosticParent(store, { kind: item.kind, id: item.row.id, at: item.row.at });
    if (parent === null) { excluded += 1; continue; }
    const root = keyOf(parent);
    roots.add(root);
    retained.set(`${item.kind}:${item.row.id}`, { at: item.row.at, root });
    if (item.kind === 'task') bound.set(item.row.id, { row: item.row, root });
  }
  return { roots, work: retained, tasks: bound, excluded };
};
const historyOf = (store: Store): readonly Stamped[] => {
  const out: Stamped[] = [];
  let seq = 0;
  for (let page = 0; page < PAGES; page += 1) {
    const read = store.recent([...DIAGNOSTIC_SOURCES, 'request.diagnostic'], PAGE, undefined, { seq, order: 'oldest' });
    if (!read.ok) throw read.error;
    out.push(...read.value);
    if (read.value.length < PAGE) return out;
    const last = read.value.at(-1);
    if (last === undefined) throw new Error('diagnostic history has no continuation');
    seq = last.seq + 1;
  }
  throw new Error('diagnostic history exceeds its read bound; coverage is unknown');
};
const sourcesOf = (history: readonly Stamped[], cohort: Cohort) => history.flatMap((event) => {
  const source = diagnosticSource(event);
  if (source === null || diagnosticKind(source) === null) return [];
  const work = diagnosticWork(source);
  const task = cohort.work.get(`${work.kind}:${work.id}`);
  if (task === undefined || source.at < task.at) return [];
  if (source.type === 'task.correction' && source.taskAt !== task.at) return [];
  return [{ event: source, task }];
});
type ObservedSource = ReturnType<typeof sourcesOf>[number];
const annotationMatches = (event: Diagnostic, source: ObservedSource): boolean => {
  const cause = source.event.type === 'task.correction' ? source.event.cause : 'unknown';
  const work = diagnosticWork(source.event);
  return keyOf(event.request) === source.task.root && event.work.at === source.task.at && event.work.id === work.id
    && event.work.kind === work.kind
    && event.source.type === source.event.type && event.kind === diagnosticKind(source.event) && event.cause === cause
    && event.classification === (cause === 'unknown' ? 'unknown' : 'rule');
};
const annotationsOf = (history: readonly Stamped[], sources: readonly ObservedSource[]): ReadonlyMap<number, Diagnostic> => {
  const bySeq = new Map(sources.map((source) => [source.event.seq, source]));
  const annotations = new Map<number, Diagnostic>();
  for (const event of history) {
    if (event.type !== 'request.diagnostic') continue;
    const source = bySeq.get(event.source.seq);
    if (source === undefined) continue;
    if (!annotationMatches(event, source)) throw new Error('request diagnostic differs from its source');
    annotations.set(event.source.seq, event);
  }
  return annotations;
};
const correctionGaps = (store: Store, cohort: Cohort, sources: readonly ObservedSource[]): number => {
  let gaps = 0;
  for (const [id] of cohort.tasks) {
    const read = store.taskRetries(id);
    if (!read.ok) throw read.error;
    const state = read.value.state;
    const minimum = state.retries + state.startup + Number(state.disputed) + Number(state.rewritten) + Number(state.reportRetried);
    const recorded = sources.filter((source) => source.event.type === 'task.correction' && source.event.taskId === id).length;
    if (!state.known || minimum > recorded) gaps += 1;
  }
  return gaps;
};
type RequestReliability = { readonly requests: number; readonly failed: number; readonly corrected: number; readonly ownerNeeded: number; readonly unknown: number; readonly falseComplete: null; readonly missingAnnotations: number; readonly correctionCoverageGaps: number; readonly excludedWork: number; readonly unattributedSources: number; readonly causes: Readonly<Record<string, number>> };
export const requestReliability = (store: Store, repo: string): Result<RequestReliability, Error> => store.transaction(() => attempt(() => {
  const cohort = cohortOf(store, repo), history = historyOf(store), sources = sourcesOf(history, cohort);
  const annotations = annotationsOf(history, sources);
  const attributed = new Set(sources.map((source) => source.event.seq));
  const failed = new Set<string>(), corrected = new Set<string>(), owner = new Set<string>();
  const causes = new Map<string, Set<string>>();
  for (const source of sources) {
    const kind = diagnosticKind(source.event), root = source.task.root;
    if (kind === 'failure') failed.add(root);
    if (kind === 'correction') corrected.add(root);
    if (kind === 'owner-needed') owner.add(root);
    const cause = annotations.get(source.event.seq)?.cause ?? 'unknown';
    const roots = causes.get(cause) ?? new Set<string>();
    roots.add(root); causes.set(cause, roots);
  }
  return { requests: cohort.roots.size, failed: failed.size, corrected: corrected.size, ownerNeeded: owner.size, unknown: cohort.roots.size, falseComplete: null,
    missingAnnotations: sources.filter((source) => !annotations.has(source.event.seq)).length, correctionCoverageGaps: correctionGaps(store, cohort, sources), excludedWork: cohort.excluded,
    unattributedSources: history.filter((event) => { const source = diagnosticSource(event); return source !== null && diagnosticKind(source) !== null && (source.repo ?? '') === repo && !attributed.has(source.seq); }).length,
    causes: Object.fromEntries([...causes].map(([cause, roots]) => [cause, roots.size])) };
}));
const rate = (count: number, total: number): string => total === 0 ? 'n/a' : (count * PERCENT / total).toFixed(1);
export const requestReliabilityText = (store: Store, repo: string): string => {
  const read = requestReliability(store, repo);
  if (!read.ok) return `request diagnostics unknown: ${read.error.message}`;
  const r = read.value;
  return [`retained bound-work cohort: ${String(r.requests)} unique original front requests; ${String(r.excludedWork)} legacy/unbound work rows excluded`,
    `per 100 cohort requests: observed failure ${rate(r.failed, r.requests)}; correction ${rate(r.corrected, r.requests)}; owner-needed ${rate(r.ownerNeeded, r.requests)} observed review holds (overlapping observations)`,
    `false completion not assessed; semantic outcomes unknown ${String(r.unknown)}/${String(r.requests)} — green checks and done rows are not assessments`,
    `diagnostic coverage: ${String(r.missingAnnotations)} source annotations missing; ${String(r.correctionCoverageGaps)} tasks with unknown correction history; ${String(r.unattributedSources)} unattributed source events`,
    `rule-derived cause observations (not human-validated): ${Object.entries(r.causes).map(([cause, count]) => `${cause} ${String(count)}`).join(' · ') || 'none observed'}`].join('\n');
};
