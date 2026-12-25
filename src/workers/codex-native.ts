import { nativeRequestBinding } from './native-request.js';
// Briefy's private Codex login: one renewing owner, one jailed executor per worker, the existing worker contract.
import { join } from 'node:path';
import { err, ok, toError, tryCatch, type Result } from '../core/result.js';
import { withAbort } from '../core/abort.js';
import { nativeSession, type NativeSession } from '../providers/native-session.js';
import { NO_TOKENS, type Breakdown } from '../providers/codex-heard.js';
import { nativeSandbox, nativeUnasked } from './native-open.js';
import { NOT_FOR_SENDER, openNativeLease, retireNativeLease, type NativeLease } from './native-lease.js';
import { nativeTurn, type NativeTurn } from './native-turn.js';
import { nativeMeter, type NativeMeter } from './native-meter.js';
import { nativeAdmission, nativeProblem, nativeUsage } from '../providers/native-control.js';
import { movedAside } from '../providers/native-profile.js';
import { nativeWeeklyQuota } from '../providers/native-limits.js';
import { codexApproval, codexCapability } from './codex.js';
import { codexSetup, codexShares } from './codex-skills.js';
import { denialOf, type RouteControls, type SendOptions, type Worker, type WorkerAdapter, type WorkerEvent } from './adapter.js';
import { answerAsk, FACTS_DIR, watchAsks } from './browser-asks.js';
import { CODEX_MODELS } from './roles.js';
import { discovered, mergeModels, newestOf } from '../providers/catalog.js';
import { causeIn, withCause, type Cause } from '../core/fault.js';
import { NO_REPORT } from './report.js';
import { serverStarts } from './server-starts.js';
import { saidFirst } from './setup-said.js';
import { NATIVE_REFUSED } from '../core/words.js';
import type { NativeAssignmentRecorder } from '../core/native-assignment.js';
import type { NativeUsageSink } from '../core/native-usage.js';

const NOT_OPENED = 'Codex has not opened a session yet.';
/** Its asks are the one sight Briefy has of its calls, so every call asks, and no sandbox of Codex's is behind a yes. */
const OWN_SETTINGS = 'the sandbox and approval settings of your own Codex are not used on this route: Briefy’s permissions decide each call, and this worker starts no sub-agents';
const reportProblem = ({ message: error, cause }: { readonly message: string; readonly cause?: Cause }, options?: SendOptions): void => { if (![NATIVE_REFUSED.authority, NOT_FOR_SENDER].some((held) => error.startsWith(held)) && cause?.kind !== 'capacity' && cause?.kind !== 'sandbox' && (error !== NO_REPORT || options?.noReport !== 'defer')) nativeProblem(error); };
const turnError = (cause: unknown, signal: AbortSignal): WorkerEvent => ({ type: 'error', message: signal.aborted ? 'interrupted' : toError(cause).message });
const capacityRetry = (reason: string, prior: { readonly interrupted: boolean } | null): { readonly reason: string; interrupted: boolean } => ({ reason, interrupted: prior?.interrupted ?? false });

const assignmentIntent = (recorder: NativeAssignmentRecorder | undefined, request: string | undefined): Result<string | null, string> => {
  if (recorder === undefined) return ok(null);
  const saved = recorder.begin(request);
  return saved.ok ? saved : err(`${NATIVE_REFUSED.authority} ${saved.error}`);
};
const assignmentObserved = (recorder: NativeAssignmentRecorder | undefined, attempt: string | null, at: { readonly session: NativeSession; readonly lease: NativeLease; readonly workerHome: string | null }): Result<NativeLease, string> => {
  const { session, lease, workerHome } = at;
  if (recorder === undefined || attempt === null) return ok(lease);
  const saved = recorder.observed(attempt, { profile: session.profile, workerHome, owner: session.owner ?? null, environmentId: lease.slot.environment.environmentId, threadId: lease.id });
  return saved.ok ? ok(lease) : err(`${NATIVE_REFUSED.authority} ${saved.error}`);
};

async function* withQuota(events: AsyncIterable<WorkerEvent>, reported: () => boolean, signal: AbortSignal): AsyncGenerator<WorkerEvent> {
  yield* events;
  if (reported() || signal.aborted) return;
  // Admission already used the native login's permitted rate-limit read; reuse its metadata only.
  const fallback = await tryCatch(() => nativeUsage());
  const usage = fallback.ok ? fallback.value : null;
  if (usage?.accountUsed === undefined || usage.accountUsed === null || usage.weekReset === null || usage.observed === null || usage.weekReset <= Date.now()) return;
  yield { type: 'quota', ...nativeWeeklyQuota(usage.accountUsed, usage.weekReset) };
}

export const codexNativeAdapterFor = (defaultModel: string | null): WorkerAdapter => {
  // Its own declaration, never the exec route's by inheritance: `interrupt` cancels the remote turn; each act asks the
  // never-rules (`native-asks.ts`), the one card is the session's (`codexApproval`), or each act's where the worker has no jail; the turn's usage event follows its end —
  // usage notices are booked as they arrive, and when the vendor sends them inside a turn is not established here.
  // Its tools run in the jailed executor, which starts without a jail for an open worker alone (`native-executor.ts`); the shared
  // server that holds the login and talks to the model runs outside it (`codex-app.ts warmServer`).
  const controls: RouteControls = { stop: 'turn', steer: 'none', permissions: 'at-spawn', usage: 'after-turn', spendCap: 'advisory', confinement: 'commands', egress: 'commands' };
  const capability = { ...codexCapability(defaultModel, { mayOpen: 'account' }), id: 'codex-native' as const, controls, bin: () => null, get models() { const found = discovered('codex-native-thread'); return mergeModels(newestOf(CODEX_MODELS, found), found); } };
  // Your own Codex skills, read where they live, as the exec route's are.
  // Its profile's tool servers run in the worker's sandbox with their credentials, and that sandbox closes the profile.
  return { capability, noTaskPort: true, unasked: nativeUnasked, ownSandbox: nativeSandbox, shares: codexShares, setup: codexSetup, spawn: (o) => {
    let lease: NativeLease | null = null;
    const resume = o.resume ?? (o.kept?.cwd === o.cwd ? o.kept.session : undefined);
    let sessionId = resume ?? null;
    let home: string | null = null;
    let before: Breakdown | null = sessionId === null ? NO_TOKENS : null;
    let metered: { readonly lease: NativeLease; readonly meter: NativeMeter } | null = null;
    let retirementHeld = false;
    const closeMeter = (current: NativeLease): void => {
      if (metered?.lease !== current) return;
      if (!metered.meter.reconcile()) throw new Error(`${NATIVE_REFUSED.authority} Native usage remains uncommitted after executor retirement.`);
      metered.meter.close(); metered = null;
    };
    let active: NativeTurn | null = null;
    let retry: { readonly reason: string; interrupted: boolean } | null = null;
    let busy = false;
    let resumed = resume !== undefined;
    let cancel: AbortController | null = null;
    let model = o.model;
    // None until one is chosen: the thread then thinks at the level the person's own Codex config sets.
    let effort: string | null = null;
    let closed = false;
    let closing: Promise<void> | null = null;
    let starting: Promise<Result<NativeLease, string>> | null = null;
    let consent: Promise<string | null> | null = null;
    const told = saidFirst(() => Promise.resolve([...(o.asYou === undefined ? [] : [OWN_SETTINGS]), ...movedAside(), ...(lease?.said ?? [])]));
    let startup = 'worker created; permission not yet requested';
    let facts: ReturnType<typeof watchAsks> | null = null;
    const starts = serverStarts();
    // A turn cut before its first usage notice has usage nobody can learn, and admission then holds its own task
    // (the spec handed two seconds into a docs task, 2026-11-11). A soft cut waits for that notice; a stop never does.
    const interrupt = async (cut?: { readonly soft?: true }): Promise<void> => {
      const turn = active;
      if (cut?.soft === true && turn !== null && metered !== null) { await metered.meter.metered(); if (active !== turn) return; }
      cancel?.abort();
      await (active?.interrupt() ?? Promise.resolve());
    };
    const requests = nativeRequestBinding({ required: o.nativeAssignment !== undefined });
    const authority = (): Result<void, string> => { const policy = o.sessionAuthority?.() ?? err('Briefy cannot read this native Codex session’s standing action restrictions. New native work is held; keep the selected route and restore its policy reader.'); return policy.ok ? requests.check() : policy; };
    const authorized = async (signal: AbortSignal) => {
      const current = authority();
      if (!current.ok) return current;
      // With no jail each act asks for itself: a yes to the session would be one nobody can weigh.
      const refused = await (consent ??= o.asYou === undefined ? o.onPermission(codexApproval(o), signal).then(denialOf) : Promise.resolve(null));
      if (signal.aborted) return err('interrupted');
      return refused === null ? nativeAdmission() : err(refused);
    };
    const releaseLease = async (): Promise<Result<void, string>> => {
      const old = lease; lease = null;
      if (old === null) return ok(undefined);
      retirementHeld = true;
      if (old.server.alive()) { const ended = await retireNativeLease(old); if (ended.ok) { closeMeter(old); retirementHeld = false; } return ended; }
      await old.slot.close('owner-ended');
      closeMeter(old);
      retirementHeld = false;
      return ok(undefined);
    };
    const denied = async (message: string, cause: Cause | undefined): Promise<WorkerEvent> => {
      facts?.close(); facts = null;
      const released = await releaseLease();
      return { type: 'error', message: released.ok ? message : `${message}\nNative executor cleanup: ${released.error}`, ...withCause(cause) };
    };
    const retire = async (current: NativeLease): Promise<void> => {
      retirementHeld = true;
      const retired = await retireNativeLease(current);
      if (!retired.ok) { retirementHeld = true; nativeProblem(retired.error); throw new Error(retired.error); }
      closeMeter(current);
      retirementHeld = false;
    };
    const stopping = (signal: AbortSignal): boolean => closed || signal.aborted;
    const accountingFailure = (event: WorkerEvent): WorkerEvent | null => event.type === 'error' && metered?.meter.unsettled() === true ? { ...event, message: `${NATIVE_REFUSED.authority} Native usage could not be committed; restore accounting before another turn.` } : null;
    const recovered = (event: WorkerEvent, signal: AbortSignal): WorkerEvent => {
      const failure = accountingFailure(event); if (failure !== null) return failure;
      if (event.type === 'retry' && event.cause?.kind === 'capacity') retry = capacityRetry(event.reason, retry);
      if (event.type === 'error' && event.message === 'interrupted' && retry?.interrupted === true && !signal.aborted) return { type: 'error', message: retry.reason, cause: { kind: 'capacity' } };
      return event;
    };
    const retarget = (next: string): Promise<Result<string, string>> => {
      const changed = next !== model;
      model = next;
      if (changed && retry !== null && active !== null && active.vendorWait() !== null) {
        retry.interrupted = true;
        // Drain only a vendor-confirmed capacity wait. Its original reason enters the existing retry path.
        void active.interrupt();
      }
      return Promise.resolve(ok(next));
    };
    const currentLease = (server: NativeLease['server']): NativeLease | null =>
      lease !== null && lease.server === server && lease.slot.alive() ? lease : null;
    const inHome = (profile: string): boolean => sessionId === null || o.kept === undefined || o.kept.home === profile;
    const beginAssignment = (signal: AbortSignal, request: string | undefined): Result<string | null, string> => stopping(signal) ? err('interrupted') : assignmentIntent(o.nativeAssignment, request);
    const ready = async (signal: AbortSignal, request: string | undefined): Promise<Result<NativeLease, string>> => {
      const intent = beginAssignment(signal, request);
      if (!intent.ok) return intent;
      startup = 'awaiting native session';
      const checked = await nativeSession();
      if (stopping(signal)) return err('interrupted');
      if (!checked.ok) return checked;
      if (!inHome(checked.value.profile)) return err('The saved native thread belongs to a different home.');
      const current = currentLease(checked.value.server);
      if (current !== null) return assignmentObserved(o.nativeAssignment, intent.value, { session: checked.value, lease: current, workerHome: o.vendorHome });
      const released = await releaseLease();
      if (!released.ok) return released;
      if (stopping(signal)) return err('interrupted');
      startup = 'opening worker thread and executor';
      starts.hear(checked.value.server);
      const opened = await openNativeLease({ ...o, sessionAuthority: authority }, sessionId, checked.value);
      if (!opened.ok) return opened;
      if (stopping(signal)) { await retire(opened.value); return err('interrupted'); }
      lease = opened.value; sessionId = opened.value.id; home = checked.value.profile;
      return assignmentObserved(o.nativeAssignment, intent.value, { session: checked.value, lease: opened.value, workerHome: o.vendorHome });
    };
    const prepare = async (cut: AbortSignal, request: SendOptions['nativeRequest']): Promise<Result<NativeLease, string>> => {
      const bound = requests.bind(request);
      if (!bound.ok) return bound;
      const expected = requests.expected();
      startup = 'awaiting permission and admission';
      const admitted = await withAbort(authorized(cut), cut);
      if (!admitted.ok) return admitted;
      const beforeOpen = authority();
      if (!beforeOpen.ok) return beforeOpen;
      starting = starting === null ? ready(cut, expected) : starting.then(() => ready(cut, expected));
      const opened = await withAbort(starting, cut);
      if (!opened.ok) { reportProblem({ message: opened.error, ...withCause(causeIn(opened)) }); return opened; }
      const current = authority();
      return current.ok ? opened : current;
    };
    const startFacts = (cut: AbortSignal): void => {
      // Start only after admission: watchAsks sweeps already-pending files immediately.
      if (o.vendorHome !== null) facts = watchAsks(join(o.vendorHome, FACTS_DIR), (ask, signal) => {
        const current = authority();
        const refusal = !current.ok ? current.error : stopping(cut) || !busy ? 'This native Codex turn is no longer authorized to dispatch browser or device work.' : null;
        return refusal === null ? answerAsk(o.browser, ask, AbortSignal.any([cut, signal])) : Promise.resolve(JSON.stringify({ content: [{ type: 'text', text: refusal }], isError: true }));
      });
    };
    const startRefusal = (): string | null => {
      if (closed || busy) return closed ? 'This native Codex worker is closed. Resume its task to continue.' : 'This native Codex worker already has a turn. Interrupt it before sending another.';
      if (retirementHeld) return `${NATIVE_REFUSED.authority} Prior native retirement is unresolved; this worker cannot start another turn.`;
      return metered?.meter.unsettled() === true ? `${NATIVE_REFUSED.authority} Native usage could not be committed; restore accounting before another turn.` : null;
    };
    const accountingFor = (current: NativeLease, sink: NativeUsageSink | undefined): Parameters<typeof nativeTurn>[1]['accounting'] => {
      if (sink === undefined || home === null) return undefined;
      if (metered !== null && metered.lease !== current) throw new Error(`${NATIVE_REFUSED.authority} Prior native accounting listener has not retired.`);
      metered ??= { lease: current, meter: nativeMeter(current, home, sink, (counted) => { before = counted; }) };
      return { profile: home, started: metered.meter.begin(sink, { before, fresh: !resumed, askedModel: model ?? null }, () => { before = null; void active?.interrupt().catch(() => { retirementHeld = true; }); }), ended: metered.meter.finish };
    };
    const worker: Worker = {
      id: o.workerId, capability,
      async *send(input, signal, report, options = {}) {
        const refusal = startRefusal(); if (refusal !== null) { yield { type: 'error', message: refusal }; return; }
        busy = true;
        retry = null;
        cancel = new AbortController();
        const cut = signal === undefined ? cancel.signal : AbortSignal.any([signal, cancel.signal]);
        try {
          const opened = await prepare(cut, options.nativeRequest);
          if (!opened.ok) { yield await denied(opened.error, causeIn(opened)); return; }
          startFacts(cut);
          startup = 'thread opened; awaiting first turn event';
          let reportedRates = false;
          const accounting = accountingFor(opened.value, options.nativeUsage);
          active = nativeTurn(opened.value, { model, effort, fast: o.fast === true, before, report, resumed, saved: (counted) => { if (accounting === undefined) before = counted; }, onRateLimits: () => { reportedRates = true; }, ...(accounting === undefined ? {} : { accounting }) });
          resumed = true;
          for await (const raw of withQuota(told(starts.along(active.send(input, cut), opened.value)), () => reportedRates, cut)) {
            const event = recovered(raw, cut);
            if (event.type === 'error') reportProblem(event, options);
            yield event;
          }
        } catch (cause) {
          yield turnError(cause, cut);
        } finally { facts?.close(); facts = null; busy = false; active = null; cancel = null; retry = null; }
      },
      interrupt,
      tune: ({ effort: next }) => { effort = next; return Promise.resolve(); },
      retarget,
      problem: nativeProblem,
      vendorWait: () => active?.vendorWait() ?? null,
      startup: () => startup,
      kept: () => sessionId === null || home === null ? null : { session: sessionId, home, cwd: o.cwd },
      ...(resume === undefined ? {} : { resumed: resume }),
      // Before its thread is open it waits on the session card alone, a saved thread's worker too: nothing to give back,
      // and a close is that card's own cancel. The card keeps its own clock and is answered into this worker.
      park: async () => {
        if (!closed && worker.kept?.() === null) return err(NOT_OPENED);
        const stopped = await tryCatch(() => worker.close());
        if (!stopped.ok) return err(stopped.error.message);
        return sessionId === null ? err(NOT_OPENED) : ok(sessionId);
      },
      close: () => closing ??= (async () => { closed = true; await interrupt(); facts?.close(); starts.close(); await starting; if (lease !== null) { const old = lease; lease = null; await retire(old); } if (retirementHeld) throw new Error(`${NATIVE_REFUSED.authority} Native retirement or accounting remains unresolved.`); })(),
    };
    return worker;
  } };
};
