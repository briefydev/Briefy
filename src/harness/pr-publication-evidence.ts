// Publication uses the original complete receipt validation, never mutable headers alone.
import { z } from 'zod';
import type { Stamped } from '../core/events.js';
import { attempt, type Result } from '../core/result.js';
import { ACCEPTED_OVER, acceptedOverRed, OWNER_ACCEPTED, passedApartFromBase, SCOPED_PASSED, SET_ASIDE } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { completionBasis, latestCompletion } from '../memory/task-completion.js';
import { goalCompletionBasis } from '../memory/goal-completion.js';
import { fixesIn } from './fix-line.js';
import type { CompletionRef } from '../core/completion.js';

/** A resume runs the finished task's worker and its checks again, recording new evidence. */
const reverify = (workId: string): string => ` — /resume ${workId} has it verified again, then /pr ${workId}`;
type PublicationProof = { readonly key: string; readonly disposition: CompletionRef['disposition'] };
type Verified = PublicationProof & { readonly head: string; readonly current: boolean };
/** The newest completion a task committed: the receipt its `task.done` names, the commit it verified, and whether the request it answered is still the task's. */
const verifiedAt = (store: Store, row: TaskRow, expectedHead?: string): Verified | null => {
  const ref = latestCompletion(store, row.id);
  if (ref === undefined) return null;
  if (expectedHead !== undefined && ref.head !== expectedHead) return null;
  const proof = completionBasis(store, ref, row);
  if (!proof.ok) throw new Error(`the completion evidence no longer matches its request, report or revision; no publication was attempted${reverify(row.id)}`, { cause: proof.error });
  return { key: ref.receipt, disposition: ref.disposition, head: ref.head, current: (row.state === 'done' || row.state === 'merged') && freeToPublish(row) };
};
/** A goal's checked branch is bound to the exact request, crew, report and recorded judgment. */
const goalEvidence = (store: Store, workId: string, sha: string): PublicationProof => {
  const row = store.goal(workId), done = store.goalDone(workId);
  if (!row.ok) throw row.error;
  if (!done.ok) throw done.error;
  const event = done.value;
  if (row.value === null || event === null) throw new Error(`goal completion evidence is missing; verify the planned work again before /pr ${workId}`);
  if (!freeGoalCrew(store, workId)) throw new Error('planned work has unresolved native execution ownership or stopped children; no publication was attempted');
  const { repo, ...doneEvent } = event;
  const proof = goalCompletionBasis(store, row.value, { ...doneEvent, ...(repo === undefined ? {} : { repo }) });
  if (!proof.ok) throw proof.error;
  if (proof.value.head !== sha) throw new Error('the goal publication artifact differs from its completion evidence');
  return { key: proof.value.key, disposition: 'passing' };
};
const freeToPublish = (row: TaskRow): boolean => (row.ownerToken ?? '') === '' && (row.stopReason ?? '') === '';
const freeGoalCrew = (store: Store, id: string): boolean => {
  const crew = store.goalTasks(id);
  if (!crew.ok) throw crew.error;
  return crew.value.every(freeToPublish);
};
const matchingFix = (store: Store, fixes: readonly TaskRow[], sha: string): Verified | null => {
  for (const fix of fixes) {
    const proof = attempt(() => verifiedAt(store, fix, sha));
    if (proof.ok && proof.value?.current === true) return proof.value;
  }
  return null;
};
const taskEvidence = (store: Store, workId: string, sha: string): PublicationProof => {
  const rows = taskRows(store), own = rows.find((row) => row.id === workId);
  if (own === undefined) throw new Error('publication work is missing');
  if (!freeToPublish(own)) throw new Error('native execution ownership or stopped work is unresolved; no publication was attempted');
  const mine = verifiedAt(store, own);
  if (mine === null) throw new Error(`completion evidence is missing; no publication was attempted${reverify(workId)}`);
  if (!mine.current) throw new Error(`the request changed after its completion evidence was recorded; no publication was attempted${reverify(workId)}`);
  if (mine.head === sha) return mine;
  const verified = matchingFix(store, fixesIn(rows, workId), sha);
  if (verified === null) throw new Error(`the publication artifact is not the commit its completion evidence verified; no publication was attempted${reverify(workId)}`);
  return verified;
};
/** Legacy/missing proofs are unknown. A matching header or task state alone cannot authorize publication. */
export const publicationEvidence = (store: Store, workId: string, sha: string): Result<PublicationProof, Error> => attempt(() =>
  workId.startsWith('g') ? goalEvidence(store, workId, sha) : taskEvidence(store, workId, sha));
/** The newest events of one task, or cards answered, a read for who accepted goes back; past it nobody is named. */
const READ = 200;
const NOT_RECORDED = 'accepted; who accepted is not recorded';
/** Whose word the alert of a taken refusal names (`recourse.ts acted`), in the words the pull request says it. */
const RULES = [['judge', 'its judge took the report'], ['verifier', 'its failing tests failed the same way before the task began'], ['throw-probe', 'its throw-probe found the failing tests unrelated to the change']] as const;
type Decided = Extract<Stamped, { readonly type: 'supervisor.decided' }>;
const read = <T>(r: Result<T, Error>): T => {
  if (!r.ok) throw r.error;
  return r.value;
};
/** The events from the refusal a completion was taken over to its done event: its last verdict on, and nothing earlier. */
const acceptedRound = (store: Store, receipt: string): { readonly taskId: string; readonly events: readonly Stamped[] } => {
  const { taskId } = z.object({ taskId: z.string() }).parse(JSON.parse(read(store.findReceipt(receipt))?.body ?? ''));
  const done = read(store.events(taskId, READ, ['task.done'])).findLast((e) => e.type === 'task.done' && e.completion?.receipt === receipt);
  if (done === undefined) return { taskId, events: [] };
  const before = read(store.events(taskId, READ, ['task.verified', 'question.asked', 'supervisor.decided', 'task.alert'], done.seq));
  const verdict = before.findLastIndex((e) => e.type === 'task.verified');
  return { taskId, events: verdict === -1 ? [] : before.slice(verdict + 1) };
};
/** Whether the owner's own door answered `accept` on one of the round's refusal cards (`recourse.ts cardOf`, `timedOut`). */
const ownerAnswered = (store: Store, round: ReturnType<typeof acceptedRound>, before: number): boolean => {
  const cards = new Set(round.events.flatMap((e) => e.type === 'question.asked' && [`verify-${round.taskId}-`, `timed-${round.taskId}-`].some((id) => e.questionId.startsWith(id)) ? [e.questionId] : []));
  const first = round.events[0];
  return cards.size > 0 && first !== undefined && read(store.recent(['question.answered'], READ, undefined, { seq: first.seq - 1, before }))
    .some((e) => e.type === 'question.answered' && e.by === 'owner' && e.answer === 'accept' && cards.has(e.questionId));
};
/** The rule Briefy took the report by: the alert beside the decision names it, and only where the two say the same. A
 *  reason is a model's own words, so neither is read by a word found in it. */
const ruleOf = (decided: Decided, after: readonly Stamped[]): string | undefined => {
  const alerts = after.flatMap((e) => (e.type === 'task.alert' ? [e] : []));
  const named = RULES.find(([by]) => alerts.some(({ detail, onBase }) => {
    const [lead = '', ...rest] = detail.split(` — the ${by}: `), why = rest.join(` — the ${by}: `), head = acceptedOverRed([]);
    if (rest.length === 0) return false;
    // A take whose only red was already red on the base is said as a pass apart from it (`recourse.ts answered`).
    if (onBase !== undefined) return lead === passedApartFromBase(onBase) && decided.what.startsWith(`${ACCEPTED_OVER} `) && decided.what.endsWith(` failing — ${why}`);
    return lead.startsWith(head) && decided.what === `${ACCEPTED_OVER} ${lead.slice(head.length)} failing — ${why}`;
  }));
  return named?.[1] ?? (decided.what.endsWith(` timed out — ${SCOPED_PASSED}`) ? SCOPED_PASSED : undefined);
};
const acceptorOf = (store: Store, receipt: string): string => {
  const round = acceptedRound(store, receipt), { events } = round;
  const at = events.findLastIndex((e) => e.type === 'supervisor.decided' && e.outcome === 'allowed' && e.what.startsWith(`${ACCEPTED_OVER} `));
  const decided = events[at];
  if (decided?.type !== 'supervisor.decided') return NOT_RECORDED;
  if (ownerAnswered(store, round, decided.seq)) {
    const aside = events.some((e) => e.type === 'supervisor.decided' && e.what.startsWith('set ') && e.what.includes(` ${SET_ASIDE} — `));
    return aside ? `accepted by the owner, and Briefy’s throw-probe set failing tests ${SET_ASIDE}` : 'accepted by the owner';
  }
  if (decided.what.endsWith(` — ${OWNER_ACCEPTED}`)) return NOT_RECORDED;
  return `accepted by Briefy: ${ruleOf(decided, events.slice(at + 1)) ?? 'by which rule is not recorded'}`;
};
/** Who accepted a red check, from the recorded events alone: the owner only by their own answer on its card. */
const acceptedBy = (store: Store, receipt: string | undefined): string => {
  const said = attempt(() => receipt === undefined ? NOT_RECORDED : acceptorOf(store, receipt));
  return said.ok ? said.value : NOT_RECORDED;
};
/** Accepted red or ungated work may be published, never represented as passing verification. */
export const publicationBody = (store: Store, body: string, proof: { readonly evidence?: string | undefined; readonly evidenceDisposition?: CompletionRef['disposition'] | undefined }): string => {
  if (proof.evidenceDisposition === 'passing') return body;
  const status = proof.evidenceDisposition === 'accepted' ? `${acceptedBy(store, proof.evidence)}; checks did not pass` : 'ungated; no gated verification is claimed';
  return `${body}\n\nCompletion evidence: ${status}.`;
};
