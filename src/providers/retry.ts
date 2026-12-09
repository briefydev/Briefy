// A vendor that cannot reach its API says so and tries again by itself (the owner, 2026-09-24: offline, the chat
// "keeps on failing instead of saying error in one line", and "the retry mechanism at the same time … 1/10, 2/10,
// see how claude code cli does it"). The Claude CLI waited ~3 minutes through ten tries while the chat said only
// `thinking`; Codex said `Reconnecting... 2/5` as an *error*, and the turn failed even when the next try got
// through. Each vendor says it its own way; both are read here into one `retry` event, which the turn puts on the
// bus and the chat draws under its working row — where the reference CLI draws it, under its spinner.
import { spentPlanIn } from './keys.js';
import type { StreamEvent } from './types.js';

type Retry = Extract<StreamEvent, { type: 'retry' }>;

/** Capacity is a model's availability, not the login's quota. Bare overload codes are the API's own wording;
 *  prose must name the model or service, so a local CPU being overloaded is not a model signal. */
export const modelCapacity = (error: string): boolean => {
  if (/\bat capacity\b|\boverloaded_error\b/iu.test(error)) return true;
  if (!/\boverloaded\b/iu.test(error)) return false;
  return /^(?:overloaded\b|529\b|API Error:)/iu.test(error.trim()) || /\b(?:model|API|server|service)\b/iu.test(error);
};

/** A request that got no answer at all: the network, not the API. Short, so the count beside it fits a dock; the
 *  vendor's last word, when it gives up, says which (`API Error: Can't reach the API server — … (ENOTFOUND)`). */
export const UNREACHABLE = 'can’t connect to the API';

/** The CLI's own name for what failed (`SDKAssistantMessageError`), in words. */
const WORDS: Readonly<Record<string, string>> = { rate_limit: 'rate limited', overloaded: 'the API is overloaded', server_error: 'the API had an error', authentication_failed: 'sign-in failed' };

/** The Claude CLI's `api_retry` (the SDK's `SDKAPIRetryMessage`): no status means no response came back. */
export const claudeRetry = (m: { readonly attempt: number; readonly max_retries: number; readonly retry_delay_ms: number; readonly error_status: number | null; readonly error: string }): Retry => ({
  type: 'retry',
  attempt: m.attempt,
  of: m.max_retries,
  inMs: m.retry_delay_ms,
  reason: m.error_status === null ? UNREACHABLE : `${WORDS[m.error] ?? 'API error'} (${String(m.error_status)})`,
});

/** Codex, on its `error` event: `Reconnecting... 2/5 (stream disconnected …: failed to lookup address …)`, and past
 *  its last try `Reconnecting... waiting for network (…)` for as long as the network is gone (CLI 0.149.1). */
// The blanks after the count are read once, with the reason they precede (row 41): around a reason that was not there,
// two runs traded them, the square of the run.
const RECONNECTING = /^Reconnecting\.\.\.\s*(?:(\d+)\/(\d+)|waiting for network)\s*(?:\((.*)\)\s*)?$/su;
// `\bconnect`, never a bare `connect`: every Codex retry rides in on `stream disconnected before completion: …`, and
// "disconnected" read as the network called a stream the vendor closed `can’t connect` (2026-10-28, 44 drops).
const NETWORK = /lookup address|dns|\bconnect|network|timed? ?out|sending request|unreachable|refused|reset/iu;

/** The vendor closed the stream mid-answer, in Codex 0.160's own words (its binary: `websocket closed by server before
 *  response.completed`, `stream closed before response.completed`): DNS, TCP and TLS all held. Several sessions on one
 *  login closed at once is that login's concurrency, and slows its next starts (`core/pressure.ts`). */
export const vendorClosed = (reason: string): boolean => /\bclosed (?:by server )?before response\.completed/iu.test(reason);

/** A Codex error that is only a retry, read as one; null for a real error — and a plan's usage spent is one, whatever
 *  disconnect it rides in on (S206: `stream disconnected` read "can't connect", and was sent again five times). Where
 *  the reason is the one word, Codex's own words ride beside it (`why`): which layer failed is in them alone. */
export const codexRetry = (message: string): Retry | null => {
  const m = RECONNECTING.exec(message);
  if (m === null || spentPlanIn(message) !== undefined) return null;
  const why = (m[3] ?? '').trim();
  const count = m[1] === undefined || m[2] === undefined ? { attempt: null, of: null } : { attempt: Number(m[1]), of: Number(m[2]) };
  if (why !== '' && !NETWORK.test(why)) return { type: 'retry', ...count, inMs: null, reason: why };
  return { type: 'retry', ...count, inMs: null, reason: UNREACHABLE, ...(why === '' ? {} : { why }) };
};
