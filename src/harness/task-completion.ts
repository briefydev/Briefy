// Keep the verification's request and revision before any checks or acceptance decision can await.
import type { WorkerEvent } from '../workers/adapter.js';
import type { CompletionRef } from '../core/completion.js';
import { createBus, type PendingEvent, type Stamped } from '../core/events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { guardLifecycle } from '../core/lifecycle.js';
import type { Store, TaskRow, TaskPatch } from '../memory/store.js';
import { taskAcceptedPart, completionRequest, rebriefedRequest, requiredTask, keepCompletion, taskCompletionPolicy } from '../memory/task-completion.js';
import { daemonGit } from '../workers/daemon-git.js';
import type { Report } from '../workers/report.js';
import { clean, type Verification } from './verify.js';
import { pausedBy, type Leg, type Progress, type TaskRunnerOptions } from './legs.js';
import { rowSaved } from './row-news.js';
import { OWNERS_READ, steeringAtInput } from './answers.js';
import { DONE_STATES } from './landing.js';
import { readersBrief, readersSpec, splitSpec } from './spec.js';
import { CLOSING_TELLS, keptOn } from './kept-session.js';
import { SPEC_HANDOVER } from './spec-beside.js';

type Revision = Pick<CompletionRef, 'head' | 'tree'>;
type At = { readonly row: TaskRow; readonly revision: Revision; readonly request: string };

export const completionRevision = async (cwd: string): Promise<Result<Revision, string>> => {
  const read = await daemonGit(cwd, ['rev-parse', 'HEAD', 'HEAD^{tree}']);
  if (!read.ok) return err('completion revision could not be read');
  const [head, tree] = read.value.trim().split('\n');
  return head === undefined || tree === undefined ? err('completion revision is missing') : ok({ head, tree });
};

export type RequestBasis = { readonly request: string; readonly told: number; readonly brief: string };
/** Capture before a trusted renderer starts preparing a new worker input. */
export const inputBasis = (store: Store, id: string): RequestBasis => {
  const saved = store.transaction(() => attempt(() => {
    const row = requiredTask(store, id);
    return { request: completionRequest(store, row), told: 0, brief: row.brief };
  }));
  if (!saved.ok) throw saved.error;
  return saved.value;
};

/** A report whose own spec was `kept` in the row after it (`spec-beside.ts Beside.kept`): bound to the request as that
 *  spec left it, rather than sent back as a report for an earlier one. Anything else that moved still sends it back. */
export const rebriefed = <P extends { readonly taskId: string; readonly request?: string; readonly requestBrief?: string }>(store: Store, p: P, o: { readonly kept: boolean }): P => {
  const now = o.kept && p.request !== undefined && p.requestBrief !== undefined ? rebriefedRequest(store, p.taskId, { request: p.request, brief: p.requestBrief }) : null;
  return now === null ? p : { ...p, request: now.request, requestBrief: now.brief };
};

/** Only the saved close-time pause proves a rewritten tell was queued but never delivered. Other sessions get
 *  the current brief and owner history, not an old session's transient instructions. */
const closingCursor = (row: TaskRow): number | null => {
  const kept = keptOn(row.reopen ?? '');
  return kept?.basis?.request && kept.cwd === row.worktree && pausedBy(kept.why) === CLOSING_TELLS ? kept.basis.told : null;
};
const steeringLine = (event: Stamped, input: string, pending: number | null): string => {
  if (event.type !== 'task.told' || event.by !== 'briefy') return steeringAtInput(event, input);
  if (pending === null || event.seq <= pending || event.text.startsWith(SPEC_HANDOVER) || input.includes(event.text)) return '';
  // A queued tell keeps its original bytes, like live delivery. It is not clipped owner history, and its author
  // is never asked to resend Briefy's own words. The spec hand-over instead travels through the current brief.
  return `Briefy passed on:\n${event.text}`;
};
/** Read all new tells within the existing owner-history bound, never silently dropping older constraints. */
const steeringSnapshot = (store: Store, row: TaskRow, input: string, since: number): { readonly words: string; readonly told: number } => {
  const history = store.events(row.id, OWNERS_READ + 1, ['task.told']);
  if (!history.ok) throw history.error;
  if (history.value.length > OWNERS_READ && (history.value[0]?.seq ?? 0) > since) throw new Error('request steering history exceeds the replay bound; a fresh complete request is required');
  const pending = closingCursor(row);
  const words = history.value.filter((event) => event.seq > since).map((event) => steeringLine(event, input, pending)).filter((line) => line !== '').join('\n');
  return { words, told: history.value.at(-1)?.seq ?? 0 };
};
/** The spec as the row has it, or as a worker is handed it (`spec.ts readersSpec`). */
const carriesSpec = (input: string, spec: string): boolean => [spec, readersSpec(spec)].some((copy) => copy !== '' && input.includes(copy));
/** A task's brief sent again: without what only Briefy's own sizing reads, as the first hand-over was. A review's is its own copy. */
export const resentBrief = (row: Pick<TaskRow, 'brief' | 'reviewOf'>): string => (row.reviewOf === null ? readersBrief(row.brief) : row.brief);
/** **Whether the session already holds the task's request**, so it is not sent again. `known` is a basis this very
 *  session was shown (a new or replaced one has none, and gets the request whole). Shown this brief, or handed it in the
 *  input, it holds it. And a correction sent back into the writer's own session (decision 22) holds it too where the
 *  session was shown the same request words and the input carries the spec Briefy compiled beside it since
 *  (`fix-line.ts fixLineOf`): bench task #4's correction re-sent the request and so carried its spec twice (decision 26). */
const holdsRequest = (known: RequestBasis | undefined, brief: string, input: string): boolean => {
  if (known?.brief === brief || input.includes(brief)) return true;
  const { line, spec } = splitSpec(brief);
  return known !== undefined && carriesSpec(input, spec) && splitSpec(known.brief).line === line;
};
/** The fingerprint and the requirements actually handed over share one store snapshot. */
export const dispatchRequest = (store: Store, id: string, input: string, known?: RequestBasis): Result<{ readonly request: string; readonly told: number; readonly brief: string; readonly input: string }, Error> => store.transaction(() => attempt(() => {
  const row = requiredTask(store, id);
  const request = completionRequest(store, row);
  const part = taskAcceptedPart(store, row);
  const protectedPart = part === undefined ? '' : `Protected accepted part ${part.receipt}:${String(part.index)}. Current explicit owner steering wins; a worker plan cannot narrow these words:\n${part.text}`;
  const steering = steeringSnapshot(store, row, input, known?.told ?? 0);
  const brief = holdsRequest(known, row.brief, input) ? '' : `Current task request:\n${resentBrief(row)}`;
  return { request, told: steering.told, brief: row.brief, input: [input, protectedPart, brief, steering.words].filter((part) => part !== '').join('\n\n') };
}));

const INPUT_RESPONSE: ReadonlySet<WorkerEvent['type']> = new Set(['text', 'thinking', 'calling', 'tool', 'output']);
export const inputResponded = (event: WorkerEvent): boolean => INPUT_RESPONSE.has(event.type);
export const progressAfterTurn = (p: Progress, turn: Leg): Progress => turn.requestDelivered === true ? { ...p, request: turn.request ?? '', requestLease: p.lease, preparedLease: p.lease, prepared: { request: turn.request ?? '', told: turn.requestTold ?? 0, brief: turn.requestBrief ?? p.line }, requestTold: turn.requestTold ?? 0, requestBrief: turn.requestBrief ?? p.line } : { ...p, prepared: undefined, preparedLease: undefined };
export const reportedBasis = (p: Progress): RequestBasis | undefined => p.requestLease !== p.lease || p.request === undefined ? undefined : { request: p.request, told: p.requestTold ?? 0, brief: p.requestBrief ?? p.line };
export const trustedBasis = (basis?: RequestBasis): RequestBasis | undefined => basis?.request ? basis : undefined;
const knownBasis = (p: Progress): RequestBasis | undefined => trustedBasis(p.preparedLease === p.lease ? p.prepared : reportedBasis(p));
const checkpointRequest = (p: Progress, input: string): RequestBasis & { readonly input: string } => ({ request: '', told: 0, brief: p.line, ...trustedBasis(reportedBasis(p)), input });
/** A checkpoint is protocol control, not delivery of changed requirements; keep its preceding basis. */
export const turnRequest = (store: Store, p: Progress, input: string, checkpoint: boolean | undefined): ReturnType<typeof dispatchRequest> => checkpoint === true ? ok(checkpointRequest(p, input)) : dispatchRequest(store, p.taskId, input, knownBasis(p));
/** A saved same-session basis, else the task's own input basis. */
const preparedBasis = (store: Store, id: string, kept?: { readonly basis?: RequestBasis | undefined }): RequestBasis => trustedBasis(kept?.basis) ?? inputBasis(store, id);
export const needsFreshInput = (kept?: { readonly basis?: RequestBasis | undefined }): boolean => trustedBasis(kept?.basis) === undefined;
/** Trusted derived context starts from the captured durable brief, before any enrichment runs. */
export const projectedProgress = (store: Store, p: Progress, project: (brief: string) => string): Progress => {
  const prepared = inputBasis(store, p.taskId);
  // **A spec its worker writes is in the row only once kept** (`spec-beside.ts compiledSpec`), so until then the progress
  // runs on the row's brief with that spec after it, and the projection keeps it. Read off the row alone, the first
  // builder after a tester was handed the bare request: no spec, so no tests-first line to tell it the tests are held
  // (tester.test.ts red on main's full CI, 2026-11-17, once own calls were the default).
  const base = splitSpec(p.line).line === prepared.brief ? p.line : prepared.brief;
  return { ...p, line: project(base), prepared, preparedLease: p.lease };
};
/** Carry a projection only across this caller's intentional, synchronous identity metadata update. */
export const projectionAfterMetadata = <T>(store: Store, id: string, at: { readonly source?: RequestBasis | undefined; readonly update: () => T }): Result<{ readonly value: T; readonly current: RequestBasis; readonly basis: RequestBasis | undefined }, Error> => store.transaction(() => attempt(() => {
  const matches = at.source?.request === inputBasis(store, id).request;
  const value = at.update();
  const current = inputBasis(store, id);
  return { value, current, basis: matches ? current : undefined };
}));
export const projectionLine = (at: { readonly current: RequestBasis; readonly basis: RequestBasis | undefined }, line: string): string => at.basis !== undefined && splitSpec(line).line === at.current.brief ? line : at.current.brief;
export const preparedProgress = (store: Store, p: Progress, kept?: { readonly basis?: RequestBasis | undefined }): Progress => {
  const prepared = preparedBasis(store, p.taskId, kept);
  const matching = p.preparedLease === p.lease && p.prepared?.request === prepared.request;
  return { ...p, line: needsFreshInput(kept) && !matching ? prepared.brief : p.line, prepared, preparedLease: p.lease };
};

export const beforeCompletion = async (store: Store, id: string, cwd: string, expectedRequest?: string): Promise<Result<At, string>> => {
  const row = store.task(id);
  if (!row.ok) return err(row.error.message);
  if (row.value === null) return err(`no task #${id}`);
  const request = completionRequest(store, row.value);
  if (expectedRequest !== undefined && request !== expectedRequest) return err('worker report belongs to an earlier request');
  const revision = await completionRevision(cwd);
  return revision.ok ? ok({ row: row.value, revision: revision.value, request }) : revision;
};

const unchanged = (before: Revision, now: Revision): boolean => before.head === now.head && before.tree === now.tree;
/** Run and investigation modes may produce uncommitted output; only implementation claims a clean committed tree. */
export const completionTidy = async (cwd: string, row: Pick<TaskRow, 'mode' | 'repo'>): Promise<boolean> =>
  row.mode !== 'implement' || (await clean(cwd, row.repo ?? undefined)).ok;
const sameRequest = (store: Store, at: At): boolean => {
  const row = store.task(at.row.id);
  if (!row.ok) throw row.error;
  return row.value !== null && completionRequest(store, row.value) === at.request && row.value.workerId === at.row.workerId;
};
const dispositionOf = (v: Verification): CompletionRef['disposition'] => !v.passed ? 'accepted' : v.ungated === true ? 'ungated' : 'passing';
/** The primary worker's report stays whole. A tester, browser or judge supplies evidence, never a replacement claim. */
export const recordCompletion = async (o: { readonly store: Store; readonly cwd: string; readonly at: At }, report: Report, verification: Verification): Promise<Result<CompletionRef, string>> => {
  if (!(await completionTidy(o.cwd, o.at.row))) return err('completion revision changed during verification');
  const now = await completionRevision(o.cwd);
  if (!now.ok) return now;
  if (!unchanged(o.at.revision, now.value)) {
    return err('completion revision changed during verification');
  }
  if (!sameRequest(o.store, o.at)) {
    return err('completion request or primary worker changed during verification');
  }
  const kept = keepCompletion(o.store, o.at.row, {
    ...o.at.revision, request: o.at.request, workerId: o.at.row.workerId ?? '',
    report: JSON.stringify(report), verification: { ...verification, checks: [...verification.checks] },
    disposition: dispositionOf(verification),
  });
  return kept.ok ? kept : err(`completion receipt could not be saved: ${kept.error.message}`);
};

type Announcer = Pick<TaskRunnerOptions, 'store' | 'bus' | 'curator' | 'repo'> & { readonly session?: Pick<TaskPatch, 'reopen'> | null; readonly completion?: CompletionRef };
/** Done is committed before learning; memory and its counts commit before either is delivered. */
const learnedDone = (o: Announcer, event: Extract<Stamped, { readonly type: 'task.done' }>, report: Report): void => {
  const pending: Stamped[] = [];
  const publisher = createBus((e) => o.store.nextSeq(e)).forRepo(event.repo ?? o.repo);
  publisher.subscribe((e) => pending.push(e));
  const saved = o.store.learnTaskDone(event, () => o.curator.ingest(event.taskId, report, publisher), (learned) => {
    // Deliver done first: learning allocated later sequences and a connecting client must not tail past done.
    o.bus.inject(learned);
    for (const memory of pending) o.bus.inject(memory);
  });
  if (!rowSaved(o.bus, event.taskId, saved)) o.bus.inject(event);
};
/** Both the durable done event and the board move commit together, before clients can react. */
export const announceDone = (o: Announcer, taskId: string, report: Report, workerId: string): Result<void, Error> => {
  const saved = attempt(() => {
    const row = o.store.task(taskId);
    if (!row.ok) throw row.error;
    if (row.value === null) throw new Error(`no task #${taskId}`);
    const before = row.value;
    const patch: TaskPatch = { ...o.session, state: 'done', fromStates: ['queued', 'running', 'verifying'], summary: report.summary, report: JSON.stringify(report), lastAction: '' };
    const rows = o.store.tasks(); if (!rows.ok) throw rows.error;
    const firstDone = rows.value.every((r) => r.id === taskId || r.repo !== o.repo || !DONE_STATES.has(r.state));
    const event = { type: 'task.done', taskId, summary: report.summary, confidence: report.confidence, workerId, kept: { facts: 0, decisions: 0 }, branch: before.branch ?? '', firstDone, reviewOf: before.reviewOf, needs: report.open_questions, ...(o.completion === undefined ? {} : { completion: o.completion }), repo: before.repo ?? o.repo, at: Date.now() } as const;
    guardLifecycle('task', before.state, patch.state, patch.fromStates);
    const allowed = taskCompletionPolicy(o.store)({ kind: 'task', id: taskId, before, patch, event });
    if (!allowed.ok) throw allowed.error;
    const written = o.store.writeRowEvent({ kind: 'task', id: taskId, expectedState: before.state, patch }, event, (committed) => {
      // The publisher runs only after the outermost commit, even when completion is nested.
      if (committed.type === 'task.done') learnedDone(o, committed, report);
    });
    if (!written.ok) throw written.error;
  });
  rowSaved(o.bus, taskId, saved);
  return saved;
};

/** Undo reuses the original primary claim's durable proof; it cannot invent a fresh completion. */
const reversalOf = (store: Store, id: string, repo: string): { readonly row: TaskRow; readonly event: PendingEvent } => {
  const read = store.task(id), history = store.events(id, 1, ['task.done']);
  if (!read.ok) throw read.error;
  if (!history.ok) throw history.error;
  const row = read.value; if (row === null) throw new Error(`no task #${id}`);
  const last = history.value.find((event) => event.type === 'task.done');
  const completion = last?.type === 'task.done' ? last.completion : undefined;
  return { row, event: { type: 'task.reverted', taskId: id, branch: row.branch ?? '', summary: row.summary, ...(completion === undefined ? {} : { completion }), repo, at: Date.now() } };
};
const reversalPatch = (row: TaskRow): TaskPatch => ({ state: 'done', fromStates: ['merged'], summary: `merge undone: ${row.summary}`, landed: '' });
export const checkTaskReversal = (store: Store, id: string, repo: string): Result<void, Error> => attempt(() => {
  const { row, event } = reversalOf(store, id, repo);
  const checked = store.checkRowEvent({ kind: 'task', id, expectedState: 'merged', patch: reversalPatch(row) }, event);
  if (!checked.ok) throw checked.error;
});
export const restoreTaskCompletion = (o: Pick<Announcer, 'store' | 'bus'>, id: string, repo: string): Result<void, Error> => attempt(() => {
  const { row, event } = reversalOf(o.store, id, repo);
  const saved = o.store.writeRowEvent({ kind: 'task', id, expectedState: 'merged', patch: reversalPatch(row) }, event, o.bus.inject);
  if (!saved.ok) throw saved.error;
});
