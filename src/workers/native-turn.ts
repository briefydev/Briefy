// A worker turn binds its host-chosen environment every time, including resume, and drains cancellation before reuse.
import { channel } from '../core/channel.js';
import type { Result } from '../core/result.js';
import { onAbort } from '../core/abort.js';
import { isObject } from '../core/schema.js';
import { ABANDONED, type Breakdown } from '../providers/codex-heard.js';
import { GONE, type Notice } from '../providers/codex-app.js';
import type { WorkerEvent } from './adapter.js';
import { nativeHalt } from '../providers/native-control.js';
import { answerOf } from './filter.js';
import { nativeWorkerEvents } from './native-heard.js';
import { workerOutputStrictSchema, type ReportContext } from './report.js';
import { drainNative, nativeIdOf, type NativeLease } from './native-lease.js';
import { executorAuthorityRefusal, type ExecutorExit } from './native-executor.js';

/** What a turn uses of its lease: its asks are the lease's own, answered from opening to retirement. */
type TurnLease = Pick<NativeLease, 'server' | 'slot' | 'id' | 'browser'> & Partial<Pick<NativeLease, 'takeRefusal'>>;

export type NativeTurn = { readonly send: (input: string, signal?: AbortSignal) => AsyncIterable<WorkerEvent>; readonly interrupt: () => Promise<void>; readonly vendorWait: () => { readonly model: string | null; readonly since: number } | null };
type Options = { readonly model: string | undefined; readonly effort: string | null; readonly fast: boolean; readonly before: Breakdown | null; readonly saved: (before: Breakdown | null) => void; readonly onRateLimits?: () => void; readonly report?: ReportContext | undefined; readonly resumed?: boolean | undefined; readonly accounting?: { readonly profile: string; readonly started: (id: string) => void; readonly ended: (id: string) => void } };
const settings = (o: Options): Readonly<Record<string, unknown>> => ({ outputSchema: workerOutputStrictSchema, ...(o.model === undefined ? {} : { model: o.model }), ...(o.effort === null ? {} : { effort: o.effort }), ...(o.fast ? { serviceTier: 'fast' } : {}) });
const completed = (notice: Notice, turnId: string | null): boolean => notice.method === GONE || (notice.method === 'turn/completed' && isObject(notice.params['turn']) && notice.params['turn']['id'] === turnId);
// Root-cause grouping reads the first line; keep the historical signature above the changing diagnostics.
const startFailure = (message: string, exit: ExecutorExit): string => executorAuthorityRefusal(exit) ?? `${message}\nExecutor exit: ${JSON.stringify(exit)}`;
const executorStopped = (exit: ExecutorExit): string => startFailure('Briefy’s jailed Codex executor stopped. Retry this task to resume it in a fresh jail', exit);

const failedStart = async (lease: TurnLease, started: Result<Record<string, unknown>, string>): Promise<string> => {
  const message = started.ok ? 'Codex started no worker turn. Retry the task.' : started.error;
  await lease.slot.close('turn-start-failed');
  return startFailure(message, await lease.slot.gone);
};
/** A refused call's row says why, whatever kind of call it was. What the call itself printed stays before it: one part of
 *  a command may be refused and the rest run, so a command is marked refused only where the CLI ended it as declined. */
export const withWhy = (event: WorkerEvent, takeRefusal: NativeLease['takeRefusal'] | undefined): WorkerEvent => {
  const refusal = event.type === 'result' ? takeRefusal?.(event.id) : undefined;
  if (event.type !== 'result' || event.ok || refusal === undefined) return event;
  const said = answerOf(refusal.why, { ok: false });
  return { ...said, ...event, tail: said.tail, lines: [...event.lines, ...said.lines], ...(refusal.whole ? { refused: true } : {}) };
};
async function* accountedEvents(inbox: AsyncIterable<Notice>, lease: TurnLease, turnId: string, options: Options): AsyncGenerator<WorkerEvent> {
  for await (const event of nativeWorkerEvents(inbox, { ...options, turnId, asked: options.model ?? null }, options.saved)) {
    yield event.type === 'usage' && options.accounting !== undefined ? { ...event, nativeMetered: { profile: options.accounting.profile, threadId: lease.id, turnId } } : withWhy(event, lease.takeRefusal);
  }
}

export const nativeTurn = (lease: TurnLease, options: Options): NativeTurn => {
  const inbox = channel<Notice>();
  const browserCalls = new AbortController();
  let turnId: string | null = null;
  let requested = false;
  let finished = false;
  let waitingSince: number | null = null;
  let done: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => { done = resolve; });
  let ending: Promise<void> | null = null;
  const interrupt = (): Promise<void> => {
    browserCalls.abort();
    requested = true;
    if (turnId === null) return Promise.resolve();
    if (ending !== null) return ending;
    ending = (async () => {
    void lease.server.call('turn/interrupt', { threadId: lease.id, turnId });
    if (await drainNative(ended)) return;
    await nativeHalt('Briefy could not confirm that this Codex turn stopped. Its private owner is being stopped and new native turns are held. Restart Briefy, then resume your saved tasks; your own Codex login is unchanged.');
    await lease.slot.close('interrupt-timeout');
    inbox.push({ method: ABANDONED, params: {} });
    })();
    // Abort, executor exit and capacity retarget callbacks cannot await this promise. Observe rejection now;
    // the stream and any explicit interrupt still receive the same failure, and retirement remains required.
    void ending.catch((cause: unknown) => { inbox.push({ method: GONE, params: { reason: cause instanceof Error ? cause.message : String(cause) } }); });
    return ending;
  };
  void lease.slot.gone.then((exit) => {
    if (finished) return;
    inbox.push({ method: GONE, params: { reason: executorStopped(exit) } });
    void interrupt();
  });
  return {
    interrupt,
    vendorWait: () => turnId !== null && waitingSince !== null && !finished && !requested && lease.server.alive() && lease.slot.alive() ? { model: options.model ?? null, since: waitingSince } : null,
    async *send(input, signal) {
    const off = lease.server.listen(lease.id, (notice) => {
      // The server accepted the turn but has not produced a model item yet.
      if (notice.method === 'item/started' && isObject(notice.params['item']) && notice.params['item']['type'] !== 'userMessage') waitingSince = null;
      if (notice.method === 'error' && notice.params['willRetry'] === true) waitingSince ??= Date.now();
      inbox.push(notice);
      if (completed(notice, turnId)) { finished = true; browserCalls.abort(); done(); }
    });
    // Account notices have no thread id. Watching only these avoids delivering thread usage twice.
    const unwatch = lease.server.watch((notice) => { if (notice.method === 'account/rateLimits/updated') inbox.push(notice); });
    const stop = (): void => { void interrupt(); };
    let unhook = (): void => undefined;
    try {
      if (!lease.slot.alive()) {
        finished = true;
        yield { type: 'error', message: executorStopped(await lease.slot.gone) }; return;
      }
      waitingSince = Date.now();
      const started = await lease.server.call('turn/start', { threadId: lease.id, input: [{ type: 'text', text: input }], environments: [lease.slot.environment], ...settings(options) });
      turnId = started.ok ? nativeIdOf(started.value['turn']) : null;
      if (turnId === null) {
        finished = true;
        yield { type: 'error', message: await failedStart(lease, started) }; return;
      }
      lease.browser?.bindTurn(turnId, browserCalls.signal);
      options.accounting?.started(turnId);
      if (requested) stop();
      unhook = onAbort(signal, stop);
      yield* accountedEvents(inbox, lease, turnId, options);
    } finally { browserCalls.abort(); if (!finished) await interrupt(); if (turnId !== null) options.accounting?.ended(turnId); unhook(); off(); unwatch(); inbox.close(); done(); }
  } };
};
