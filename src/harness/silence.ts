// The clock measures inactivity, not a turn's age. Running tools and the user's cards hold it;
// vendor retries report availability without extending it. Git carries work to the next session.
import type { Worker, WorkerEvent } from '../workers/adapter.js';
import { reportRefused } from '../workers/report.js';
import { WORKER } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { err, toError, type Result } from '../core/result.js';

type Silence = {
  readonly signal: AbortSignal;
  readonly seen: (event: WorkerEvent) => void;
  readonly stop: () => void;
  readonly fired: () => boolean;
};

const WORK: ReadonlySet<WorkerEvent['type']> = new Set(['tool', 'usage', 'context', 'output']);

const NO_EVENTS = 'worker produced no events in ';
const STARTUP_TRIES = 2;
export const startupCorrectionLimit = STARTUP_TRIES - 1;
const SECOND_MS = 1000;
export const startupFailed = (error: string): boolean => error.startsWith(NO_EVENTS);
export const STARTUP_HOLD = 'startup recovery stopped after two silent attempts';

/** Keep an untouched startup's error for adapter fallthrough; checkout recovery preserves work already done. */
export const startupFailure = (error: string | null, { touched }: { readonly touched: boolean }): { readonly outcome: Result<never, string> } | null =>
  !touched && error !== null && startupFailed(error) ? { outcome: err(error) } : null;

/** Any protocol event ends startup. The user's cards hold the deadline; diagnostics cannot disable it. `carded`: a card
 *  went up or came down. Once no card is up the clock starts afresh, so an allow late in it is not cut with the worker
 *  it is for; a card closes once (a permission on its own ten-minute clock at the latest), so each gives one clock and
 *  no more. */
export const startupWatch = (worker: Pick<Worker, 'startup'>, limitMs: number, held: () => boolean): Silence & { readonly detail: () => string; readonly carded: () => void } => {
  const control = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let quiet = false;
  let over = false;
  let up = held();
  let last = 'adapter does not expose startup activity';
  const arm = (): void => {
    clearTimeout(timer);
    timer = setTimeout(check, limitMs);
    timer.unref();
  };
  const check = (): void => {
    if (held()) { arm(); return; }
    over = true;
    try { last = worker.startup?.() ?? last; }
    catch (cause) { last = `startup diagnostic failed: ${toError(cause).message}`; }
    finally { quiet = true; control.abort(); }
  };
  arm();
  const stop = (): void => { over = true; clearTimeout(timer); };
  const carded = (): void => {
    const was = up;
    up = held();
    if (was && !up && !over) arm();
  };
  return {
    signal: control.signal, fired: () => quiet, stop, seen: stop, carded,
    detail: () => `${NO_EVENTS}${String(limitMs / SECOND_MS)}s (no WorkerEvent, including thinking, text, tool or usage); last observed: ${last}; cause unknown`,
  };
};

/** A zero-usage availability refusal is not a model answer. A refused report is: it proves the session
 *  responded, and must not trigger startup's fresh-session fallback even when it made no tool calls. */
export const hasWorked = (event: WorkerEvent): boolean =>
  (WORK.has(event.type) && (event.type !== 'usage' || event.usage.input + event.usage.output + event.usage.cacheWrite > 0))
  || (event.type === 'error' && reportRefused(event.message));

/** Inactivity retires a session. A running tool or a card is work; retries are availability news. */
export const turnWatch = (worker: Pick<Worker, 'vendorWait'>, limitMs: number, held: () => boolean, say: (model: string, reason: string) => void): Silence => {
  if (!Number.isSafeInteger(limitMs) || limitMs <= 0) throw new Error('turn inactivity limit must be a positive safe integer');
  const control = new AbortController();
  const tools = new Set<string>();
  let timer: ReturnType<typeof setTimeout>;
  let quiet = false;
  /** When the turn last did anything; null while a hold stood at the last look. */
  let last: number | null = Date.now();
  let retry: string | null = null;
  const arm = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(check, ms);
    timer.unref();
  };
  const working = (vendor: unknown): boolean => tools.size > 0 && vendor === null && retry === null;
  const tell = (vendor: { readonly model: string | null } | null): void => {
    if (vendor !== null || retry !== null) say(vendor?.model ?? 'selected model', retry ?? 'the vendor has not answered');
  };
  const check = (): void => {
    const vendor = worker.vendorWait?.() ?? null;
    if (held() || working(vendor)) { last = null; arm(limitMs); return; }
    // A hold ends between two looks: the silence after it runs from the look that finds it over, not from one made under it.
    last ??= Date.now();
    tell(vendor);
    const left = limitMs - (Date.now() - last);
    if (left > 0) arm(left);
    else { quiet = true; control.abort(); }
  };
  arm(Math.min(WORKER.firstEventMs, limitMs));
  return {
    signal: control.signal, fired: () => quiet, stop: () => { clearTimeout(timer); },
    seen: (event) => {
      if (control.signal.aborted) return;
      if (event.type === 'retry') { retry = event.reason; return; }
      last = Date.now(); retry = null;
      // A terminal worker names no call id and sends no result, so its call cannot hold the clock open.
      if (event.type === 'tool' && event.id !== '') tools.add(event.id);
      if (event.type === 'result') tools.delete(event.id);
      arm(limitMs);
    },
  };
};

/** A leg is watched for inactivity and for its first-event deadline. */
export const legWatch = (worker: Pick<Worker, 'startup' | 'vendorWait'>, { limitMs, bus }: { readonly limitMs: number; readonly bus: Pick<EventBus, 'subscribe'> }, held: () => boolean, say: (model: string, reason: string) => void): Silence & { readonly startupError: () => string | null } => {
  const quiet = turnWatch(worker, limitMs, held, say);
  const startup = startupWatch(worker, WORKER.firstEventMs, held);
  const off = bus.subscribe((e) => { if (e.type === 'question.asked' || e.type === 'question.answered') startup.carded(); });
  return {
    signal: AbortSignal.any([quiet.signal, startup.signal]),
    seen: (event) => { startup.seen(event); quiet.seen(event); },
    stop: () => { off(); startup.stop(); quiet.stop(); },
    fired: quiet.fired,
    startupError: () => startup.fired() ? startup.detail() : null,
  };
};

const VENDOR_WAIT = /^vendor: waiting for (.+?) — /u;
export const vendorWaiting = (line: string): string | null => VENDOR_WAIT.exec(line)?.[1] ?? null;
export const vendorLine = (model: string, reason: string): string => `vendor: waiting for ${model} — ${reason}; goes on from its checkout if it stays silent`;
