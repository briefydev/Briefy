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
import { cachedInputRatio, costUsd, outputRoom } from '../providers/models.js';
import { dayStart, dayTokens, spentOf } from './spend.js';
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
/** Every one of `tokens` at a model's dearest rate: what a row is priced at whose dollars nobody kept at its start. */
const dearest = (model: string, tokens: number): number => {
  const none = { input: 0, output: 0, cacheRead: 0 };
  return Math.max(costUsd(model, { ...none, output: tokens }) ?? 0, costUsd(model, { ...none, input: tokens }) ?? 0, costUsd(model, { ...none, cacheWrite: tokens }) ?? 0);
};
/** **What a call still holds of `most`, one try's worth** (`invocation-usage.ts reservedCalls`): one not settled holds it
 *  less what it has `proven`; one whose usage never came back holds it for good (the plan: a missing report is not a
 *  refund); and each try after its first holds it once more, whatever the last try proved. Read, never booked: a
 *  second start, or a second reading, counts the same reservation the same once. */
const stillHeld = (call: ReservedCall, most: number, proven: number): number => (call.usageState === 'complete' ? 0 : Math.max(0, most - proven)) + triesAfterFirst(call) * most;
const tokensHeld = (call: ReservedCall): number => stillHeld(call, mostTokens(call), weighed(call.usage === null ? [] : [call.usage]));
const usdHeld = (call: ReservedCall): number => stillHeld(call, call.usd ?? dearest(call.model, mostTokens(call)), call.booked);
/** **What the day a call began in holds for it, on a key**, once it no longer runs here and its usage is not whole: its
 *  tokens and its dollars, as its request holds its tokens. A lost leg's claim stays in its day the same way (`dayRoom`),
 *  and like a ledger row a call leaves the day a day after it began. A plan's call bills no key and is in no day's line. */
export const callsToday = (store: Store, now: number): { readonly tokens: number; readonly usd: number } => {
  const calls = store.lostCalls(dayStart(now));
  if (!calls.ok) throw calls.error;
  const onKey = calls.value.filter(billedAKey);
  return { tokens: onKey.reduce((total, call) => total + tokensHeld(call), 0), usd: onKey.reduce((total, call) => total + usdHeld(call), 0) };
};
type Room = { readonly room: number; readonly over: string };
/** One leg's slice of its day (250k weighted, above the p90 leg measured, 210,735 weighted, `estimate.ts budgetCap`,
 *  2026-11-03): a leg may spend past it — its rows count — but one leg never holds a whole day while its siblings wait
 *  (2026-12-13: on a key each leg claimed 3,000,000 tokens, and two of a goal's tasks never started). */
const LEG_SLICE = 250_000;
type Day = { readonly dayUsd: number; readonly now: number };
/** What the day's tokens that billed a key have left (S115), every other claim on a key and every lost call aside. */
const dayRoom = (store: Store, claims: Claims, at: Day): Room => {
  const rows = store.usage({ since: dayStart(at.now) });
  if (!rows.ok) throw rows.error;
  const spent = rows.value.filter(unpricedOnKey).reduce((total, row) => total + spentOf(row, cachedInputRatio(null)).weighted, 0);
  const others = lostTokens(store, [...claims.open.filter((row) => row.id !== claims.current?.id), ...claims.lost.filter((row) => row.at >= dayStart(at.now))].filter((row) => workerOnAKey(row.workerId))) + callsToday(store, at.now).tokens;
  return { room: dayTokens(at.dayUsd) - spent - others, over: `${String(spent)} tokens spent and ${String(others)} reserved by unresolved dispatches; nothing of the day's token limit on a key is left` };
};

/** Every unresolved claim stays in the balance, irrespective of its age. Exact source receipts alone credit it. A claim
 *  closed as unknown stays in the day it was made. */
export const reserveDayTokens = (store: Store, ask: Ask, dayUsd: number, now: number): Result<{ readonly held: string; readonly id: number | null }, Error> => {
  const saved = store.reserveSpend(ask, (open, current, lost) => {
    const request = taskRequest(store, ask.taskId);
    if (!request.ok) throw request.error;
    if (request.value !== ask.requestHash) throw new Error('spend request authority changed before dispatch');
    const day = dayRoom(store, { open, lost, current }, { dayUsd, now });
    return day.room < 1 ? day.over : Math.min(day.room, current === undefined ? LEG_SLICE : outstanding(store, current));
  });
  return saved.ok ? ok(typeof saved.value === 'string' ? { held: saved.value, id: null } : { held: '', id: saved.value.id }) : saved;
};

/** **One call of a running leg, on a route that bounds each call** (`workers/raw.ts`): `call`, its most input and output,
 *  must fit what the day has left beside every other leg and call, its own leg's claim aside, or it is not sent. The
 *  claim is raised to hold it, so every other leg and call counts it until its usage is proven. */
export const callFit = (store: Store, ask: Ask, call: number, at: Day): Result<{ readonly held: string; readonly id: null }, Error> => {
  const saved = store.growSpend(ask, (open, current, lost) => {
    const day = dayRoom(store, { open, lost, current }, at);
    return day.room < call ? day.over : current.tokens - outstanding(store, current) + call;
  });
  return saved.ok ? ok({ held: typeof saved.value === 'string' ? saved.value : '', id: null }) : saved;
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

/** A raw OpenAI producer is durably installed before any call and fenced closed before any refund. A ledger claim is
 *  closed by its leg's end, settled or as unknown (`closeLedger`): true either way, for it is no longer open. */
export const settleReservation = (store: Store, identity: SpendIdentity): boolean => {
  const settled = store.transaction(() => attempt(() => {
    const open = store.spendReservations();
    if (!open.ok) throw open.error;
    const claim = open.value.find((row) => matches(row, identity));
    if (claim?.proof === 'ledger') { closeLedger(store, claim); return true; }
    if (claim?.producer !== 'raw-openai-invocation' || claim.endedAt === null) return false;
    if (!sourceUsage(store, claim).every(complete)) return false;
    const closed = store.settleSpend(claim);
    if (!closed.ok) throw closed.error;
    return closed.value === 1;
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
 *  ledger claim a leg left open is closed as unknown — no leg of this daemon can book under it again, and the rows it
 *  booked before the stop may not be all it spent — and stays counted. A call left open is closed the same way
 *  (`closeLostCalls`), `say` its line in the log. */
export const reconcileReservations = (store: Store, say: (line: string) => void = log): readonly number[] => {
  closeLostCalls(store, say);
  const open = store.spendReservations();
  const lost = (row: SpendReservation): boolean => store.transaction(() => attempt(() => closeLedger(store, row, 'unknown'))).ok;
  return open.ok ? open.value.filter((row) => (row.proof === 'ledger' ? lost(row) : settleReservation(store, row))).map((row) => row.id) : [];
};
