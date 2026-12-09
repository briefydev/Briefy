// **A turn ends on its own bookkeeping, on the installed CLI too** (2026-12-03). Briefy's own loop never asks the model
// again after a round of recordings alone (`harness/turn.ts endsOn`). The installed CLI's loop always does: after the
// ledger and the next-line guess answered, it sent the whole conversation once more, and the model wrote nothing.
// Measured on the 17-job matrix, run 8 (Opus 5.5): 15 of 17 turns paid that one request, about a tenth of all the chat's
// requests. The CLI has its own way to stop after a call: a PostToolUse hook answering `continue: false` ends the turn as
// a success (`terminal_reason: 'hook_stopped'`, measured on CLI 2.1.335, every call of the message still run).
//
// So: once the last message the model wrote holds recordings alone, its reply already written, and all of them have
// answered, the turn ends there. A recording before any word of a reply ends nothing: that call is answered "write
// your reply now" (`tools/turn-records.ts REPLY_FIRST`), and the CLI's loop goes on to the reply.
import type { HookCallback, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

const OURS = 'mcp__briefy__';

type Message = { readonly id: string; readonly calls: Map<string, string>; answered: number };
type State = { last: Message | null; replied: boolean };

const bare = (tool: string): string => (tool.startsWith(OURS) ? tool.slice(OURS.length) : tool);

/** The model's own message, as the stream gives it a block at a time: its calls, and whether it put words on screen.
 *  **Only words after the last call that worked are the reply** (as `tools/turn-records.ts` reads it): "Now I am taking
 *  screenshots", then the screenshots, then the next-line guess, was ended there with no closing word, while the guess
 *  itself was answered "write your reply now" (owner's walk, 2026-12-04, twice in a row). */
const heardFrom = (s: State, recordOnly: ReadonlySet<string>) => (m: SDKMessage): void => {
  if (m.type !== 'assistant' || m.parent_tool_use_id !== null) return;
  // Its blocks come as messages of one id: the same id is the same message, whatever id it is.
  const last = s.last !== null && Object.is(s.last.id, m.message.id) ? s.last : { id: m.message.id, calls: new Map<string, string>(), answered: 0 };
  s.last = last;
  for (const block of m.message.content) {
    if (block.type === 'tool_use') {
      last.calls.set(block.id, bare(block.name));
      s.replied &&= recordOnly.has(bare(block.name));
    } else if (block.type === 'text') s.replied ||= block.text.trim() !== '';
  }
};

/** **The end of a turn on its bookkeeping**: `heard` reads the model's messages and `hook` answers each call's end.
 *  `recordOnly` names the tools that are the turn's bookkeeping; `beforeEnd` settles the turn first (its tests,
 *  `claude-checked.ts`), and a reason it gives goes back to the model instead of the end. */
export const recordEnd = (recordOnly: ReadonlySet<string>, beforeEnd: () => Promise<string | null> = () => Promise.resolve(null)): { readonly heard: (m: SDKMessage) => void; readonly hook: HookCallback; readonly began: () => void } => {
  const s: State = { last: null, replied: false };
  const hook: HookCallback = async (input) => {
    const last = s.last;
    if (input.hook_event_name !== 'PostToolUse' || last === null || !recordOnly.has(bare(input.tool_name))) return {};
    last.answered += 1;
    const calls = [...last.calls.values()];
    const ends = s.replied && calls.length > 0 && calls.every((c) => recordOnly.has(c)) && last.answered >= calls.length;
    if (!ends) return {};
    const reason = await beforeEnd();
    return reason === null ? { continue: false, stopReason: '' } : { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reason } };
  };
  // A new turn starts with no message and no reply (`claude-own.ts Harness.began`).
  return { heard: heardFrom(s, recordOnly), hook, began: () => { s.last = null; s.replied = false; } };
};
