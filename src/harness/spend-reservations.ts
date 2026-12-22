// Financial settlement requires a closed, fenced producer and its exact durable invocation evidence, or, for a route
// whose own process books its usage (`proof: 'ledger'`), the rows its leg booked under its dispatch (v66). A ledger claim
// with none closes as unknown and stays counted: a lost worker or a missing usage report is not a refund (the plan).
import { attempt, ok, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import type { SpendIdentity, SpendReservation, Store, UsageRow } from '../memory/store.js';
import type { InvocationRecord, ReservedCall } from '../memory/invocation-usage.js';
import { taskRequest } from '../memory/task-completion.js';
import type { Usage } from '../providers/types.js';
import { SDK_RETRIES } from '../providers/fetch-observation.js';
import { cachedInputRatio, outputRoom } from '../providers/models.js';
import { dayStart, dayTokens, keyLine, spentOf, type KeyLine } from './spend.js';
import { billedAKey, unpricedOnKey, workerOnAKey } from './key-spend.js';
import { humanTokens } from './front-format.js';

/** `proof: 'ledger'`: the route's own process books its usage, so the claim is settled by the leg's rows, not by
 *  invocations Briefy observed (`worker-invocation.ts workerDispatch`). Absent: invocations, as before. `call`: not a new leg but one call of a
 *  running one, at its most tokens, asked of the leg's claim (`callFit`). */
export type SpendDispatch = Pick<SpendIdentity, 'dispatchId' | 'requestHash'> & { readonly adapter: string; readonly billed: boolean; readonly proof?: 'ledger'; readonly unreported?: true; readonly call?: number };
type Ask = SpendIdentity & { readonly proof?: 'ledger' };
/** What a dispatch asks of its claim (`gate.ts reserveToday`). */
export const askOf = (identity: SpendIdentity, dispatch: SpendDispatch): Ask => ({ ...identity, ...(dispatch.proof === undefined ? {} : { proof: dispatch.proof }) });
const matches = (row: SpendIdentity, claim: SpendIdentity): boolean => row.taskId === claim.taskId && row.workerId === claim.workerId && row.dispatchId === claim.dispatchId && row.requestHash === claim.requestHash;
const sourceUsage = (store: Store, claim: SpendReservation) => {
  const found = store.invocationsForDispatch(claim.dispatchId);
  if (!found.ok) throw found.error;
  if (found.value.some((row) => row.taskId !== claim.taskId || row.workerId !== claim.workerId || row.requestHash !== claim.requestHash)) throw new Error('reservation invocation identity changed');
  return found.value;
};
const complete = (row: InvocationRecord): row is InvocationRecord & { readonly usage: Usage } => row.coverage === 'single-observed-fetch' && row.usageState === 'complete' && row.usage !== null && row.terminal && row.ledgerId !== null && row.consumerOutcome !== null && row.issue === '';
/** A ledger claim's rows: what its leg booked under its dispatch, each once. An unreadable ledger is the error. */
const booked = (store: Store, claim: SpendReservation): readonly UsageRow[] => {
  const rows = store.dispatchUsage(claim.dispatchId);
  if (!rows.ok) throw rows.error;
  return rows.value;
};
const weighed = (usages: readonly Usage[]): number => usages.reduce((total, usage) => total + spentOf(usage, cachedInputRatio(null)).weighted, 0);
/** What a claim may still spend that the ledger does not hold yet: its slice less the usage proven under it, never below
 *  none. A row booked under a claim closed as unknown, however late, lowers it the same way, so no token counts twice. */
const outstanding = (store: Store, claim: SpendReservation): number =>
  Math.max(0, claim.tokens - weighed(claim.proof === 'ledger' ? booked(store, claim) : sourceUsage(store, claim).filter(complete).map((row) => row.usage)));
/** The unknown claims a balance counts: what a lost leg may have spent, which no proof will settle. */
const lostTokens = (store: Store, lost: readonly SpendReservation[]): number => lost.reduce((total, row) => total + outstanding(store, row), 0);
type Claims = { readonly open: readonly SpendReservation[]; readonly lost: readonly SpendReservation[]; readonly current?: SpendReservation | undefined };

/** **The tries of a call after its first, which no count will cover**: the ones its retries said
 *  (`invocation-usage.ts invocationRetried`). One on a key that a start closed before its end is held for every try its
 *  SDK may have made unseen (`fetch-observation.ts SDK_RETRIES`): their count lived in the process that is gone. */
const triesAfterFirst = (call: ReservedCall): number => (call.cut && billedAKey(call) ? Math.max(call.retries, SDK_RETRIES) : call.retries);
/** The most tokens one try of a call may spend: what it reserved. A row on a key from before its dollars were kept (v69)
 *  reserved the output cap it asked, not the larger one sent, so the room its model is given to reason is added: the cap
 *  sent never passed the two together (`models.ts roomToReason`). */
const mostTokens = (call: ReservedCall): number => call.reserved + (call.usd === null && billedAKey(call) ? outputRoom(call.model) ?? 0 : 0);
/** **What a call still holds of `most`, one try's worth** (`invocation-usage.ts reservedCalls`): one not settled holds it
 *  less what it has `proven`; one whose usage never came back holds it for good (the plan: a missing report is not a
 *  refund); and each try after its first holds it once more, whatever the last try proved. Read, never booked: a
 *  second start, or a second reading, counts the same reservation the same once. */
const stillHeld = (call: ReservedCall, most: number, proven: number): number => (call.usageState === 'complete' ? 0 : Math.max(0, most - proven)) + triesAfterFirst(call) * most;
const tokensHeld = (call: ReservedCall): number => stillHeld(call, mostTokens(call), weighed(call.usage === null ? [] : [call.usage]));
/** **What the day a call began in holds for it, on a key**, once it no longer runs here and its usage is not whole: its
 *  tokens, as its request holds them, never a guess at its dollars. Like a lost leg's claim and a ledger row, it leaves
 *  the day a day after it began. A plan's call bills no key and is in no day's line. */
export const callsToday = (store: Store, now: number): number => {
  const calls = store.lostCalls(dayStart(now));
  if (!calls.ok) throw calls.error;
  return calls.value.filter(billedAKey).reduce((total, call) => total + tokensHeld(call), 0);
};
/** One leg's slice of its day, above the p90 leg measured (`estimate.ts budgetCap`): a leg may spend past it, its rows
 *  count, but one leg never holds a whole day while its siblings wait. A day's lift leaves room for it, so its calls fit. */
const LEG_SLICE = 250_000;
type Day = { readonly dayUsd: number; readonly now: number };
/** What holds the day's tokens on a key beside what it spent: every claim on a key not yet settled but `current`, the
 *  claim of the task asking, the lost claims made that day, and every lost call. */
const claimedOn = (store: Store, claims: Claims, now: number): number =>
  lostTokens(store, [...claims.open.filter((row) => row.id !== claims.current?.id), ...claims.lost.filter((row) => row.at >= dayStart(now))].filter((row) => workerOnAKey(row.workerId))) + callsToday(store, now);
/** The day's line on a key for work asking `ask`, its lift sized for `want` (`spend.ts keyLine`), and what it has left. */
const LEG = { ask: 1, want: LEG_SLICE };
const roomFor = (store: Store, claims: Claims, at: Day, need: { readonly ask: number; readonly want: number }): { readonly line: KeyLine; readonly left: number } => {
  const rows = store.usage({ since: dayStart(at.now) });
  if (!rows.ok) throw rows.error;
  const day = { spent: rows.value.filter(unpricedOnKey).reduce((sum, row) => sum + spentOf(row, cachedInputRatio(null)).weighted, 0), claimed: claimedOn(store, claims, at.now) };
  return { line: keyLine(day, need.ask, at.dayUsd, need.want), left: dayTokens(at.dayUsd) - day.spent - day.claimed };
};
/** The same line read outside a claim, for the spawn gate (`spend.ts dayHeld`), as the claim of the task `taskId` would read it. */
export const keyDayOf = (store: Store, at: Day, taskId: string): KeyLine => {
  const open = store.spendReservations(), lost = store.unknownReservations();
  if (!open.ok) throw open.error;
  if (!lost.ok) throw lost.error;
  return roomFor(store, { open: open.value, lost: lost.value, current: open.value.find((row) => row.taskId === taskId) }, at, LEG).line;
};
/** A claim's answer: `held` '' where it was granted; `needUsd` only where the day's room refused it, the ceiling past
 *  which the day holds every open claim and this one too (`gate.ts dayRule`). Any other refusal no ceiling lifts. */
type Claimed<Id> = { readonly held: string; readonly id: Id; readonly needUsd?: number };
const answered = <Id>(saved: Result<SpendReservation | string, Error>, needUsd: number | undefined, id: (claim: SpendReservation) => Id): Result<Claimed<Id | null>, Error> =>
  !saved.ok ? saved : ok(typeof saved.value !== 'string' ? { held: '', id: id(saved.value) } : needUsd === undefined ? { held: saved.value, id: null } : { held: saved.value, id: null, needUsd });

/** Every unresolved claim stays in the balance, irrespective of its age. Exact source receipts alone credit it. A claim
 *  closed as unknown stays in the day it was made. */
export const reserveDayTokens = (store: Store, ask: Ask, dayUsd: number, now: number): Result<Claimed<number | null>, Error> => {
  // A claim this task's last leg left open is settled first, or closed as unknown where nothing can prove it any more.
  const prior = store.spendReservations();
  for (const row of prior.ok ? prior.value.filter((r) => r.taskId === ask.taskId && r.dispatchId !== ask.dispatchId) : []) settleReservation(store, row);
  let needUsd: number | undefined;
  const saved = store.reserveSpend(ask, (open, current, lost) => {
    const request = taskRequest(store, ask.taskId);
    if (!request.ok) throw request.error;
    if (request.value !== ask.requestHash) throw new Error('spend request authority changed before dispatch');
    const room = roomFor(store, { open, lost, current }, { dayUsd, now }, LEG);
    if (room.line.over === '') return Math.min(room.left, current === undefined ? LEG_SLICE : outstanding(store, current));
    needUsd = room.line.needUsd;
    return room.line.over;
  });
  return answered(saved, needUsd, (claim) => claim.id);
};

/** **One call of a running leg, on a route that bounds each call** (`workers/raw.ts`): `call`, its most input and output,
 *  must fit what the day has left beside every other leg and call, its own leg's claim aside, or it is not sent. The
 *  claim is raised to hold it, so every other leg and call counts it until its usage is proven. */
export const callFit = (store: Store, ask: Ask, call: number, at: Day): Result<Claimed<null>, Error> => {
  let needUsd: number | undefined;
  const saved = store.growSpend(ask, (open, current, lost) => {
    const room = roomFor(store, { open, lost, current }, at, { ask: call, want: call });
    if (room.line.over === '') return current.tokens - outstanding(store, current) + call;
    needUsd = room.line.needUsd;
    return room.line.over;
  });
  return answered(saved, needUsd, () => null);
};

/** **A ledger claim closes when its leg ends**: settled where the leg booked rows under its dispatch, each with its cache
 *  counts, and its task's native usage is whole; else closed as unknown, its slice less what was booked still counted. */
const closeLedger = (store: Store, claim: SpendReservation, how?: 'unknown'): 'settled' | 'unknown' => {
  const rows = booked(store, claim), issues = store.nativeUsageIssues({ taskId: claim.taskId });
  if (!issues.ok) throw issues.error;
  const proven = how === undefined && rows.length > 0 && rows.every((row) => row.cacheKnown !== false) && issues.value.length === 0;
  const closed = store.closeSpend(claim, proven ? 'settled' : 'unknown');
  if (!closed.ok) throw closed.error;
  if (closed.value !== 1) throw new Error('the claim was closed by another writer');
  return proven ? 'settled' : 'unknown';
};

/** Close a claim as unknown: what it may have spent stays counted in its day, and its task may go on. */
const closeUnknown = (store: Store, claim: SpendReservation): true => {
  const closed = store.closeSpend(claim, 'unknown');
  if (!closed.ok) throw closed.error;
  return true;
};

/** A raw claim, settled where its dispatch ended and every call under it proved its usage, none where no producer, which
 *  a call installs before it opens (`raw.ts sendRaw`), was; else unknown once no call under it is still open, or once the
 *  process that could prove one is gone. A dispatch not ended may still begin a call, so it stays open. */
const closeRaw = (store: Store, claim: SpendReservation, o: { readonly gone: boolean }): boolean => {
  const calls = claim.producer === null ? [] : sourceUsage(store, claim);
  if ((claim.producer === null || claim.producer === 'raw-openai-invocation') && claim.endedAt !== null && calls.every(complete)) {
    const closed = store.settleSpend(claim);
    if (!closed.ok) throw closed.error;
    return closed.value === 1;
  }
  return (o.gone || (claim.endedAt !== null && calls.every((row) => row.consumerOutcome !== null))) && closeUnknown(store, claim);
};

/** A raw claim whose leg ended, or whose process died with no producer: its dispatch fenced, so no call opens under it. */
const fenced = (store: Store, claim: SpendReservation): SpendReservation => { const ended = claim.endedAt === null ? store.endSpendDispatch(claim) : ok(undefined); if (!ended.ok) throw ended.error; return { ...claim, endedAt: claim.endedAt ?? Date.now() }; };

/** A raw OpenAI producer is durably installed before any call and fenced closed before any refund. A ledger claim is
 *  closed by its leg's end, settled or as unknown (`closeLedger`). A raw claim no proof can settle any more — its
 *  dispatch ended and every call under it ended, one cut off without its usage — closes as unknown: true where it is
 *  no longer open. `gone`: the process that could prove it has stopped, so a call still open never will; `ended`: its leg. */
export const settleReservation = (store: Store, identity: SpendIdentity, o: { readonly gone?: boolean; readonly ended?: boolean } = {}): boolean => {
  const settled = store.transaction(() => attempt(() => {
    const open = store.spendReservations();
    if (!open.ok) throw open.error;
    const claim = open.value.find((row) => matches(row, identity)), gone = o.gone === true;
    if (claim === undefined) return false;
    if (claim.proof === 'ledger') { closeLedger(store, claim, gone ? 'unknown' : undefined); return true; }
    return closeRaw(store, o.ended === true || (gone && claim.producer === null) ? fenced(store, claim) : claim, { gone });
  }));
  return settled.ok && settled.value;
};

/** Whether this dispatch's claim was closed as unknown: its usage never came back, and what it may have spent is kept. */
export const closedUnknown = (store: Store, identity: SpendIdentity): boolean => {
  const lost = store.unknownReservations();
  return lost.ok && lost.value.some((row) => matches(row, identity));
};

/** What a call was, in the words its log line says. */
const WHAT: Readonly<Record<string, string>> = { front: 'a chat answer', event: 'a news line' };
/** **A start closes every call a process that is gone left open** (`invocation-usage.ts abandonInvocations`; the owner,
 *  2026-11-25): a chat answer or a side call cut off by a crash held every new task for good. Closed, it holds none; what
 *  it reserved stays counted as used, on a key in its day's tokens and dollars
 *  (`tokensHeld`, `callsToday`). Each that still holds anything is said once, in the daemon's log, by the start that
 *  closes it, with the tokens held for it: "up to" where they are an older row's conservative size (`mostTokens`). One
 *  whose usage was whole before the stop holds nothing, and is closed without a word. */
const closeLostCalls = (store: Store, say: (line: string) => void): void => {
  const closed = store.abandonInvocations();
  if (!closed.ok) { say(`calls cut off when Briefy stopped could not be closed, and still hold new work: ${closed.error.message}`); return; }
  for (const call of closed.value.filter((one) => tokensHeld(one) > 0)) {
    const tries = 1 + triesAfterFirst(call), each = tries === 1 ? '' : `, for the ${String(tries)} tries it may have made`;
    const held = `${mostTokens(call) === call.reserved ? '' : 'up to '}${humanTokens(tokensHeld(call))}`;
    say(`${WHAT[call.role] ?? 'a side call'} was cut off when Briefy stopped; ${held} tokens it reserved and did not report are counted as used${each} (call ${call.id})`);
  }
};

/** Recovery reads the same proof as runtime. Process-local absence and elapsed time grant no authority, and no refund: a
 *  claim a leg left open is settled where its proof is whole, else closed as unknown — no leg of this daemon can spend
 *  under it again, and what it reported before the stop may not be all it spent — and stays counted. A call left open
 *  is closed the same way (`closeLostCalls`), `say` its line in the log. */
export const reconcileReservations = (store: Store, say: (line: string) => void = log): readonly number[] => {
  closeLostCalls(store, say);
  const open = store.spendReservations();
  return open.ok ? open.value.filter((row) => settleReservation(store, row, { gone: true })).map((row) => row.id) : [];
};
