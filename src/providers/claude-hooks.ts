// The CLI's own hooks as it reports them (`hook_started`, `hook_progress`, `hook_response`): a hook that ran well says
// nothing but the message it has for the user, and one that failed, was cancelled or stopped the work says which hook
// and why. Without `--include-hook-events` the CLI reports only its SessionStart and Setup hooks.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { WORKER } from '../core/budgets.js';
import { fields, parsed } from '../core/json.js';
import { filterOutput } from '../workers/filter.js';
import type { StreamEvent } from './types.js';

type Said = Extract<StreamEvent, { type: 'unmodeled' }>;
type Response = Extract<SDKMessage, { type: 'system'; subtype: 'hook_response' }>;
type Answer = Readonly<Record<string, unknown>>;
const QUIET: ReadonlySet<string> = new Set(['hook_started', 'hook_progress']);
/** The exit code whose stderr the CLI passes on. Whether it also blocks depends on the event: a SessionStart or Setup
 *  hook's goes to the user only, and blocks nothing. */
const PASSES_ON = 2;
const NO_REASON = 'no reason given';

const textOf = (v: unknown): string => (typeof v === 'string' && v.trim() !== '' ? v.trim() : NO_REASON);

/** What the hook's own JSON answer (`SyncHookJSONOutput`) did to the work, by its fields: '' where it let it go on. */
const stoppedBy = (said: Answer): string => {
  const own = fields(said['hookSpecificOutput']);
  if (own['permissionDecision'] === 'deny') return `refused: ${textOf(own['permissionDecisionReason'])}`;
  if (said['decision'] === 'block') return `blocked: ${textOf(said['reason'])}`;
  return said['continue'] === false ? `stopped the work: ${textOf(said['stopReason'])}` : '';
};

/** What a hook that did not run well did, as the CLI's fields say it; '' where it ran well. */
const outcomeOf = (r: Response, said: Answer): string => {
  const words = r.stderr.trim() || r.stdout.trim() || r.output.trim() || 'it said nothing';
  if (r.outcome === 'cancelled') return `was cancelled: ${words}`;
  if (r.exit_code === PASSES_ON) return `exited ${String(PASSES_ON)}: ${words}`;
  if (r.outcome === 'error') return `failed${r.exit_code === undefined ? '' : ` (exit ${String(r.exit_code)})`}: ${words}`;
  return stoppedBy(said);
};

/** The hook by its name, and its event where the name does not already begin with it (`SessionStart:startup`). */
const hookNamed = (r: Response): string => (r.hook_name.startsWith(r.hook_event) ? `The ${r.hook_name} hook` : `The ${r.hook_event} hook ${r.hook_name}`);

const line = (text: string): Said => ({ type: 'unmodeled', kind: 'hook', text: filterOutput(text, WORKER.relayedTextChars) });

/** A hook message as the chat says it: its outcome where it did not run well, and its message for the user where it has
 *  one, else nothing; null for any other message. */
export const hookSaid = (m: SDKMessage): readonly Said[] | null => {
  if (m.type !== 'system') return null;
  if (QUIET.has(m.subtype)) return [];
  if (m.subtype !== 'hook_response') return null;
  const said = fields(parsed((m.stdout || m.output).trim())), out = outcomeOf(m, said), note = said['systemMessage'];
  return [...(out === '' ? [] : [line(`${hookNamed(m)} ${out}`)]), ...(typeof note === 'string' && note.trim() !== '' ? [line(`${hookNamed(m)} says: ${note.trim()}`)] : [])];
};
