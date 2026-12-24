// **A call the CLI refused, told apart from one that ran and failed**: both come back as an error, and what sets them
// apart is the decision the CLI stamps beside the result and its own word that it refused the call, never the text.
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { fields } from '../core/json.js';
import { isObject } from '../core/schema.js';
import { plainWords, refusedFor } from '../providers/claude-refusal.js';
import { answerOf, type Answer } from './filter.js';

type Denial = Extract<SDKMessage, { subtype: 'permission_denied' }>;
type ToolResult = Extract<Exclude<SDKUserMessage['message']['content'], string>[number], { type: 'tool_result' }>;
/** The calls the CLI said it refused, by their ids, until each one's result comes back. */
export type Denied = { denied?: Map<string, Denial> };

/** The CLI's word that it refused a call, kept for the result that follows. One without the call's id is not taken. */
export const deniedCall = (m: SDKMessage, s: Denied): boolean => {
  if (m.type !== 'system' || m.subtype !== 'permission_denied' || typeof m.tool_use_id !== 'string') return false;
  (s.denied ??= new Map()).set(m.tool_use_id, m);
  return true;
};

/** The refusals whose result never came, to be said as the turn ends rather than lost. */
export const unanswered = (s: Denied): readonly Denial[] => {
  const left = [...(s.denied?.values() ?? [])];
  s.denied?.clear();
  return left;
};

/** The calls of a message that were refused before they ran, off the permission decision stamped beside each result
 *  (`tool_result_meta`, read in 2.1.325's stream: the SDK does not type it). */
export const rejectedIn = (m: SDKMessage): ReadonlySet<unknown> => {
  const meta = fields(m)['tool_result_meta'];
  const entries: readonly unknown[] = Array.isArray(meta) ? meta : [];
  return new Set(entries.flatMap((e) => (isObject(e) && isObject(e['permission_decision']) && e['permission_decision']['decision'] === 'reject' ? [e['id']] : [])));
};

/** What a call gave back: its answer, or, for one refused, that and the reason in the CLI's own words. */
export const gaveBack = (block: ToolResult, rejected: ReadonlySet<unknown>, s: Denied): Answer & { readonly refused?: true } => {
  const denial = s.denied?.get(block.tool_use_id);
  s.denied?.delete(block.tool_use_id);
  if (block.is_error !== true || (denial === undefined && !rejected.has(block.tool_use_id))) return answerOf(block.content, { ok: block.is_error !== true });
  return { ...answerOf(refusedFor(block.content, plainWords(denial?.decision_reason), ' — '), { ok: false }), refused: true };
};
