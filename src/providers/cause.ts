// What ended a vendor's call (`core/fault.ts Cause`), read from what each vendor gives as data: the HTTP status and code
// its SDK throws, the kinds the Claude CLI names, the `codexErrorInfo` of Codex's protocol and session log.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';
import { withCause, withFault, type Cause, type Caused, type Fault } from '../core/fault.js';
import { localDay, localHour } from '../core/time.js';
import { planLimitOf } from './plan-limits.js';

const UNAUTHORIZED = 401, UNAVAILABLE = 503, OVERLOADED = 529;
const CAPACITY: Cause = { kind: 'capacity' };
const LOGIN: Cause = { kind: 'login' };
export const OFFLINE: Cause = { kind: 'offline' };

/** A 429 is none of these: the route it shuts is held from its own signal (`workers/adapter.ts rateLimited`). */
const statusCause = (status: number | null | undefined): Cause | undefined => {
  if (status === UNAUTHORIZED) return LOGIN;
  return status === OVERLOADED || status === UNAVAILABLE ? CAPACITY : undefined;
};

/** What was thrown and what it was thrown for, outermost first: an SDK wraps the runtime's own error as its `cause`. */
const CAUSES = 4;
const chainOf = (thrown: unknown): readonly object[] => {
  const chain: object[] = [];
  for (let at = thrown; typeof at === 'object' && at !== null && chain.length < CAUSES; at = 'cause' in at ? at.cause : null) chain.push(at);
  return chain;
};

/** The runtime's error codes for a host that was never reached: no address for its name, no route to it, or nothing
 *  listening. Nothing was sent, so sending again at once changes nothing. */
const NEVER_REACHED: ReadonlySet<string> = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN']);
const neverReached = (thrown: unknown): boolean => chainOf(thrown).some((at) => 'code' in at && typeof at.code === 'string' && NEVER_REACHED.has(at.code));

/** The HTTP status the API answered with, where its SDK threw one; undefined where no answer came at all. */
export const statusOf = (thrown: unknown): number | undefined => (isObject(thrown) && typeof thrown['status'] === 'number' ? thrown['status'] : undefined);

/** An API's own failure, as its SDK threw it. */
export const thrownCause = (thrown: unknown): Cause | undefined =>
  statusCause(statusOf(thrown)) ?? (neverReached(thrown) ? OFFLINE : undefined);

/** The code OpenAI ends a stream with where its model has no room; the SDK's type does not list it yet. */
export const openaiCause = (code: string | null | undefined): Cause | undefined => (code === 'server_is_overloaded' ? CAPACITY : undefined);

/** A plan's shut window as a screen draws it; nothing for any other cause. */
export const limitSaid = (cause: Cause | undefined): Fault | undefined => cause?.kind !== 'limit' ? undefined : {
  what: 'You’ve hit your plan’s limit',
  why: typeof cause.resetsAt === 'number' ? `It resets ${localDay(cause.resetsAt)}, ${localHour(cause.resetsAt)}.` : 'Its vendor has not said when it resets.',
  next: 'Pick another model with /model, or wait for the reset', fix: { line: '/model' },
};

/** What a failed turn carries of its cause: the cause, and a shut window as a screen says it. */
export const causedBy = (cause: Cause | undefined): Caused => ({ ...withFault(limitSaid(cause)), ...withCause(cause) });

/** The Claude CLI's own kinds of failure (`SDKAssistantMessageError`) a new sign-in cures, and the one that waits. */
const CLAUDE_KINDS: Readonly<Record<string, Cause>> = { authentication_failed: LOGIN, oauth_org_not_allowed: LOGIN, cloud_credential_error: LOGIN, overloaded: CAPACITY };

/** What the Claude CLI has said that a turn's failure is read with: the kind of its last failed request, whether that one
 *  got no answer at all, and the plan's window it found shut. */
export type ClaudeHeard = { readonly kind?: string | undefined; readonly unanswered?: boolean; readonly shut?: { readonly resetsAt: number | null } | undefined };
const RATE_LIMITED = 429;
/** A window that reopens by itself: extra usage and credits end by their owner's hand alone. */
const shutBy = (m: Extract<SDKMessage, { type: 'rate_limit_event' }>): ClaudeHeard['shut'] => {
  const { status, rateLimitType, errorCode } = m.rate_limit_info;
  return status === 'rejected' && rateLimitType !== 'overage' && errorCode === undefined ? { resetsAt: planLimitOf(m).resetsAt } : undefined;
};
export const claudeHeard = (m: SDKMessage, was: ClaudeHeard): ClaudeHeard => {
  if (m.type === 'rate_limit_event') return { ...was, shut: shutBy(m) };
  if (m.type === 'system' && m.subtype === 'api_retry') return { ...was, kind: m.error, unanswered: m.error_status === null };
  if (m.type === 'assistant' && m.parent_tool_use_id === null && (m.error !== undefined || was.kind !== undefined || was.unanswered === true)) return { ...was, kind: m.error, unanswered: m.error !== undefined && was.unanswered === true };
  return was;
};
/** `status`: what the turn's result says the API answered with; none where no answer came. */
export const claudeCause = (heard: ClaudeHeard, status: number | null | undefined): Cause | undefined => {
  if (heard.shut !== undefined && (heard.kind === 'rate_limit' || status === RATE_LIMITED)) return { kind: 'limit', resetsAt: heard.shut.resetsAt };
  return CLAUDE_KINDS[heard.kind ?? ''] ?? statusCause(status) ?? (heard.unanswered === true && typeof status !== 'number' ? OFFLINE : undefined);
};

/** Codex's own classes of failure. Its app-server spells them in camel case and its session log in snake case. */
const CODEX_KINDS: Readonly<Record<string, Cause>> = {
  usagelimitexceeded: { kind: 'limit' }, unauthorized: LOGIN,
  serveroverloaded: CAPACITY, policycapacityunavailable: CAPACITY, flexunavailable: CAPACITY,
};
/** The classes that carry the status of the answer, null where none came. */
const CODEX_CONNECTIONS: ReadonlySet<string> = new Set(['httpconnectionfailed', 'responsestreamconnectionfailed', 'responsestreamdisconnected', 'responsetoomanyfailedattempts']);
/** Codex's word for a failure it does not class: a stream cut on its last try is one, and only the try before says so. */
export const codexUnclassed = (info: unknown): boolean => info === 'other' || info === null || info === undefined;
const plainName = (name: string): string => name.replaceAll('_', '').toLowerCase();
/** Whether a shared plan spent may be what ended it: Codex says that as a cut stream or an end with no class. */
export const codexCut = (info: unknown): boolean => codexUnclassed(info) || codexCause(info)?.kind === 'offline';
export const codexCause = (info: unknown): Cause | undefined => {
  if (typeof info === 'string') return CODEX_KINDS[plainName(info)];
  if (!isObject(info)) return undefined;
  const [name = '', detail] = Object.entries(info)[0] ?? [];
  if (!CODEX_CONNECTIONS.has(plainName(name)) || !isObject(detail)) return undefined;
  const status = detail['httpStatusCode'] ?? detail['http_status_code'];
  return typeof status === 'number' ? statusCause(status) : OFFLINE;
};
