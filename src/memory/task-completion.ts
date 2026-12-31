// The existing receipt book also keeps a task's completion. Its namespace never supplies reusable check proof.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { acceptedPartRef, completionRef, noneRed, type AcceptedPartRef, type CompletionRef } from '../core/completion.js';
import { attempt, type Result } from '../core/result.js';
import type { ReceiptStore } from './store-receipts.js';
import type { Store, TaskRow } from './store.js';
import type { CompletionPolicy } from './store-transitions.js';
import type { EventLog } from './store-events.js';

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
type Book = ReceiptStore & Pick<EventLog, 'events'>;
/** The original creation annotation is immutable scope for this task incarnation. */
export const taskAcceptedPart = (book: Pick<EventLog, 'events'>, row: TaskRow): AcceptedPartRef | undefined => {
  const events = book.events(row.id, Number.MAX_SAFE_INTEGER, ['task.created']);
  if (!events.ok) throw events.error;
  const parts = events.value.flatMap((event) => event.type === 'task.created' && event.at >= row.at && event.acceptedPart !== undefined ? [event.acceptedPart] : []);
  const first = parts[0];
  if (parts.some((part) => JSON.stringify(part) !== JSON.stringify(first))) throw new Error('accepted task part changed after its creation');
  return first;
};
/** Include mutable request inputs as well as the original identity. A compiled brief or a tell changes the request. */
export const completionRequest = (book: Pick<EventLog, 'events'>, row: TaskRow): string => {
  const told = book.events(row.id, 1, ['task.told']);
  if (!told.ok) throw told.error;
  return requestOf(row, told.value[0]?.seq ?? 0, taskAcceptedPart(book, row));
};
/** The request's hash with `told`, the seq of the newest tell it includes, in the place a tell takes. */
const requestOf = (row: TaskRow, told: number, accepted: AcceptedPartRef | undefined): string => hash(JSON.stringify([
  row.id, row.repo, row.brief, row.mode, row.taskHash, row.base, row.branch, row.tested,
  row.rulesHash, row.cardHash, row.goalId, row.reviewOf, row.dependsOn,
  row.shortRequest ?? null, told, ...(accepted === undefined ? [] : [accepted]),
]));
/** Where the order's hash holds a tell's seq: none is negative. */
const NO_TELL = -1;
/** **What a native assignment may act under**: the request without its tells. A tell is the user's own line, which the
 *  worker reads at its next checkpoint, and the completion proof (`completionRequest`) still holds it. With `captured`,
 *  a request handed to the worker, it must be this order with any of its tells or none: a changed brief, goal, rules,
 *  card or accepted part refuses. */
export const actionRequest = (book: Pick<Store, 'task' | 'events'>, id: string, captured?: string): Result<string, Error> => attempt(() => {
  const row = requiredTask(book, id), accepted = taskAcceptedPart(book, row);
  if (captured !== undefined) {
    const tells = book.events(row.id, Number.MAX_SAFE_INTEGER, ['task.told']);
    if (!tells.ok) throw tells.error;
    if (![0, ...tells.value.map((e) => e.seq)].some((seq) => requestOf(row, seq, accepted) === captured)) throw new Error('the task’s order changed after it was handed to its worker');
  }
  return requestOf(row, NO_TELL, accepted);
});
/** A required row distinguishes failed reads from absent task identities. */
export const requiredTask = (store: Pick<Store, 'task'>, id: string): TaskRow => {
  const row = store.task(id);
  if (!row.ok) throw row.error;
  if (row.value === null) throw new Error(`no task #${id}`);
  return row.value;
};
/** A trusted caller captures the durable request before handing input to a worker. */
export const taskRequest = (store: Pick<Store, 'task' | 'events'>, id: string): Result<string, Error> => attempt(() => {
  return completionRequest(store, requiredTask(store, id));
});
/** **What a dispatch is paid for under** (walk 8, item 31). A checkpoint keeps the basis its session was handed, so its
 *  report is read against that; but a tell since then changed the task's request, and a claim made under the old one was
 *  refused as a changed authority: `/tell` to a working task paused it. So a checkpoint is paid for under the request as
 *  it stands, and any other turn under the one it was just handed. */
export const paidRequest = (store: Pick<Store, 'task' | 'events'>, id: string, handed: string, checkpoint: boolean | undefined): string => {
  const now = checkpoint === true ? taskRequest(store, id) : null;
  return now?.ok === true ? now.value : handed;
};
/** Read the newest committed completion reference; callers still validate the receipt and current request. */
export const latestCompletion = (book: Pick<EventLog, 'events'>, taskId: string): CompletionRef | undefined => {
  const done = book.events(taskId, 1, ['task.done']);
  if (!done.ok) throw done.error;
  const event = done.value[0];
  return event?.type === 'task.done' ? event.completion : undefined;
};
/** The receipt a committed done event names. One that cannot be read vouches for nothing, and nothing is delivered on it. */
const keptEvidence = (book: Pick<ReceiptStore, 'findReceipt'>, key: string): { readonly key: string; readonly head: string; readonly body: string } => {
  const kept = book.findReceipt(key);
  if (!kept.ok) throw kept.error;
  if (kept.value === null) throw new Error('the completion evidence cannot be read; nothing was delivered');
  return kept.value;
};
/** The newest completion a task committed: the receipt its `task.done` names, the commit it verified, and whether the
 *  request it answered is still the task's. Null where the task recorded none. Delivery reads this before it acts. */
export const completionEvidence = (book: Pick<Store, 'events' | 'findReceipt'>, row: TaskRow): { readonly key: string; readonly head: string; readonly current: boolean } | null => {
  const ref = latestCompletion(book, row.id);
  if (ref === undefined) return null;
  const kept = keptEvidence(book, ref.receipt);
  const proof = z.object({ request: z.string() }).loose().parse(JSON.parse(kept.body));
  return { key: kept.key, head: kept.head, current: proof.request === completionRequest(book, row) };
};
const evidence = completionRef.omit({ receipt: true }).extend({
  request: z.string(), acceptedPart: acceptedPartRef.optional(), report: z.string(), workerId: z.string(),
  verification: z.object({
    passed: z.boolean(), ungated: z.boolean().optional(),
    checks: z.array(z.object({ name: z.string(), ok: z.boolean(), evidence: z.string() }).loose()),
  }),
});
type Evidence = z.infer<typeof evidence>;
type TaskCompletion = Extract<Parameters<CompletionPolicy>[0], { readonly kind: 'task' }>;
const keyOf = (body: string): string => `task-completion:${hash(body)}`;

/** A save error is a refusal, never a passing observation. Individual check receipts are left intact. */
export const keepCompletion = (book: Book, row: TaskRow, proof: Evidence): Result<CompletionRef, Error> => attempt(() => {
  const part = taskAcceptedPart(book, row);
  const parsed = evidence.parse({ ...proof, ...(part === undefined ? {} : { acceptedPart: part }) });
  const body = JSON.stringify({ ...parsed, taskId: row.id }), key = keyOf(body);
  const kept = book.keepReceipt({ key, repo: row.repo ?? '', tree: parsed.tree, head: parsed.head, name: 'task-completion', at: Date.now(), body });
  if (!kept.ok) throw kept.error;
  return { receipt: key, head: parsed.head, tree: parsed.tree, disposition: parsed.disposition };
});

const consistent = (proof: Evidence, mode: TaskRow['mode']): boolean => {
  if (proof.verification.checks.some((c) => c.name === 'brief' && !c.ok)) return false;
  const passed = proof.verification.passed && (mode === 'run' || noneRed(proof.verification.checks));
  if (proof.disposition === 'accepted') return !proof.verification.passed;
  return passed && (proof.disposition === 'ungated') === (proof.verification.ungated === true);
};

const receiptAt = (book: Book, ref: CompletionRef, row: TaskRow): string => {
  const found = book.findReceipt(ref.receipt);
  if (!found.ok) throw found.error;
  const receipt = found.value;
  if (receipt === null) throw new Error('task completion receipt not saved');
  if (receipt.name !== 'task-completion' || receipt.key !== keyOf(receipt.body) || receipt.repo !== (row.repo ?? '') ||
      receipt.head !== ref.head || receipt.tree !== ref.tree) throw new Error('task completion receipt does not match its revision');
  return receipt.body;
};
const readProof = (book: Book, ref: CompletionRef, row: TaskRow): Evidence => {
  const proof = evidence.parse(JSON.parse(receiptAt(book, ref, row)));
  if (proof.head !== ref.head || proof.tree !== ref.tree || proof.disposition !== ref.disposition || !consistent(proof, row.mode)) {
    throw new Error('task completion verdict does not match its revision or disposition');
  }
  if (JSON.stringify(proof.acceptedPart) !== JSON.stringify(taskAcceptedPart(book, row))) throw new Error('task completion lost its accepted part binding');
  return proof;
};
/** Re-read the original artifact/check evidence; it does not certify a report's semantic lessons. */
export const completionBasis = (book: Book, ref: CompletionRef, row: TaskRow): Result<string, Error> => attempt(() => {
  const identity = z.object({ taskId: z.string() }).parse(JSON.parse(receiptAt(book, ref, row)));
  const proof = readProof(book, ref, row);
  if (identity.taskId !== row.id || proof.request !== completionRequest(book, row) || proof.report !== row.report || proof.workerId !== row.workerId) {
    throw new Error('learning completion no longer matches its request or report');
  }
  return proof.request;
});
const checkClaim = (book: Book, c: TaskCompletion, proof: Evidence): void => {
  const row = { ...c.before, ...c.patch };
  if (proof.request !== completionRequest(book, c.before) || proof.workerId !== c.before.workerId ||
      proof.request !== completionRequest(book, row) || proof.report !== row.report || proof.workerId !== row.workerId) {
    throw new Error('task completion evidence does not match its request or primary worker');
  }
};
const checkEvent = (c: TaskCompletion, event: Extract<TaskCompletion['event'], { readonly type: 'task.done' }>, proof: Evidence): void => {
  const row = { ...c.before, ...c.patch };
  if (proof.workerId !== event.workerId || event.taskId !== c.id || (event.repo ?? '') !== (row.repo ?? '') ||
      event.summary !== row.summary || event.branch !== (row.branch ?? '')) throw new Error('task completion event does not match its row or primary worker');
};

const completionEvent = (c: TaskCompletion): Extract<TaskCompletion['event'], { readonly type: 'task.done' | 'task.reverted' }> => {
  if (c.event.type === 'task.done') return c.event;
  if (c.event.type === 'task.reverted' && c.before.state === 'merged') return c.event;
  throw new Error('task completion requires task.done evidence');
};
const checkReversal = (c: TaskCompletion, event: Extract<TaskCompletion['event'], { readonly type: 'task.reverted' }>): void => {
  if (event.taskId !== c.id || (event.repo ?? '') !== (c.before.repo ?? '') || event.branch !== (c.before.branch ?? '') || event.summary !== c.before.summary) throw new Error('task reversal event does not match its row');
};

/** Runs inside the row/event transaction. Read evidence back from disk; an in-memory verdict is insufficient. */
export const taskCompletionPolicy = (book: Book, extra?: CompletionPolicy): CompletionPolicy => (c) => {
  const checked = attempt(() => {
    if (c.kind !== 'task' || c.patch.state !== 'done') return;
    const event = completionEvent(c);
    const ref = event.completion;
    if (ref === undefined) throw new Error('task completion receipt required');
    const proof = readProof(book, ref, { ...c.before, ...c.patch });
    checkClaim(book, c, proof);
    if (event.type === 'task.done') checkEvent(c, event, proof);
    else checkReversal(c, event);
  });
  return checked.ok ? (extra?.(c) ?? checked) : checked;
};
