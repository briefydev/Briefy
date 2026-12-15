// **The chat's model in its maker's whole harness** (task row 99). The chat's session ran Claude Code with every one of
// its own tools off, no settings, and Briefy's prompt in place of its own (`claude-session.ts`, `tools: []`): on the
// same model, Briefy's chat stated 15 of 39 facts where the plain CLI stated 39 (E165, task row 95), and on 2026-10-08
// it answered "lets start with the growth strategy" with a worker on a branch where the CLI would have read the notes.
// So the chat's own session runs the CLI as its maker tunes it: its system prompt with Briefy's appended, its own tools
// (read, search, edit, run), and the developer's own settings, skills, plugins and servers.
//
// What stays Briefy's: whether each call may run (the dial and its cards, `harness/own-door.ts`), the never-rules,
// the rows the chat pane draws, `^Z` for a file the chat changed, and the memory its workers read (`remember`). The CLI's
// own memory is on, as your settings have it (the shrink plan's step 4, 2026-12-09): the folder your own CLI keeps for
// this folder, which no worker reads — a save in it is an edit outside the folder, so the dial decides it.
//
// Measured here (CLI 2.1.294, SDK 0.3.289, 2026-10-08): the whole harness is a 21.9k-token prompt against 2.7k bare,
// cached after the first call; first answer 2.0 s on Sonnet 5.5. A repo's own `.mcp.json` and its `.claude` hooks load
// only where the user's own CLI already trusts the folder (`claude-trust.ts`); `ls`, `grep`, `git status` and a read
// inside the folder run without asking, an edit in @
import type { CanUseTool, HookCallback, Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';
import { forbidHook } from '../workers/claude-stream.js';
import { deltaIn, linesIn } from './calling.js';
import { ownCallOf, shownOf } from './claude-calls.js';
import { CHECKED_WAIT_S, doneChecked } from './claude-checked.js';
import { OWN_RUNS, type OwnDoor } from './types.js';

/** The CLI's own tools the chat holds, by name, never its preset: a tool a newer CLI adds is not the chat's until it
 *  is read here (R23). Its helper agents and its watches are the chat's since
 *  2026-12-15: each call of theirs passes the same door, and what they end with is said (`claude-unasked.ts`). Left out,
 *  for Briefy has its own: its question card (`ask_user`), plan mode (the dial), worktrees, schedules, workflows and
 *  messages to other sessions. `Grep` and `Glob` are not in 2.1.294's preset;
 *  named, they are on. Its `Bash` runs as it does in its
 *  own terminal (the owner, 2026-12-15); Briefy's shell and git are not given beside it (`OWN_RUNS`). */
const OWN_TOOLS: readonly string[] = ['Bash', 'Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit', 'LSP', 'WebFetch', 'WebSearch', 'Skill', 'ToolSearch', 'TaskStop', 'Agent', 'Monitor', 'ListMcpResourcesTool', 'ReadMcpResourceTool'];

/** The CLI's tools that only look (the web as `browser` reads it, a skill, a deferred tool's schema, its own
 *  background command): allowed without a card, as Briefy's own reads are. The never-rules still bind on the hook. */
const LOOKS: ReadonlySet<string> = new Set(['WebFetch', 'WebSearch', 'Skill', 'ToolSearch', 'TaskStop', 'LSP', 'Agent', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);

/** What the chat is told of the harness it runs in, ahead of Briefy's own prompt. **It is Briefy here, not a chat of
 *  Briefy's** (`harness/prefix-segments.ts IDENTITY`): told "You are Briefy’s chat" and that the git, shell and board
 *  tools were "Briefy’s", it spoke of Briefy as the other party whenever one of them said no. */
const HARNESS = [
  'You are Briefy, running inside Claude Code and using its tools. Your own tools (named mcp__briefy__…) reach your',
  'board, your workers, your memory, the user’s browser, GitHub and phone. Where the words below name a shell or git tool,',
  'use Bash; where they name read_file, search or list_files, use Read, Grep and Glob.',
  'Your own Agent helpers are for looking things up and for side work inside this answer. Work that should land as a',
  'change of its own, checked and reviewed, is a worker’s: delegate it.',
  // The CLI's own memory beside Briefy's (step 4): said, or a rule for the workers is kept where no worker reads it.
  'Your memory folder is the one the user’s own Claude Code keeps for this folder, so what it holds is yours. Your',
  'workers never read it: anything a worker must follow goes through your remember tool too.',
].join(' ');

/** Only the host can register an SDK server; names and missing provenance grant no ownership. */
const ours = (from: { readonly name: string; readonly source: string } | undefined): boolean => from?.source === 'sdk' && from.name === 'briefy';

/** The card the CLI asks for, as the dial answers it. A look is allowed, and Briefy's own tools: its dispatcher asks
 *  for them itself. */
const gate =
  (own: OwnDoor): CanUseTool =>
  async (tool, input, { signal, mcpServer, toolUseID }) => {
    const call = ownCallOf(tool, input);
    if (ours(mcpServer) || (LOOKS.has(tool) && (await own.asks?.(tool, input, call)) !== true)) return { behavior: 'allow', updatedInput: input };
    const refused = await own.permit(call, signal, toolUseID);
    return refused === null ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: refused };
  };

/** The session's calls as its own messages wrote them, and the ones its hook has shown: a call the CLI's own input
 *  checks refuse — an edit whose text is not in the file, a file not read yet — never reaches a hook (measured on
 *  2.1.294, task row 100), so its row is drawn from these when its refusal comes back. */
type Calls = { readonly written: Map<string, { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }>; readonly shown: Set<string>; readonly cwd: string };

/** **A call the person answers first is asked whatever the CLI's settings say**: an allow list lets a call run with no
 *  question, and `gate` never hears of it; this answer sends it there. */
const asksHook =
  (own: OwnDoor): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const args = isObject(input.tool_input) ? input.tool_input : {};
    const asks = await own.asks?.(input.tool_name, args, ownCallOf(input.tool_name, args));
    return asks === true ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } } : {};
  };

/** Every call, before it runs, whether it will ask or not: shown, and a file it edits kept as it was. */
const seenHook =
  (own: OwnDoor, calls: Calls): HookCallback =>
  (input) => {
    if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
    calls.shown.add(input.tool_use_id);
    const args = isObject(input.tool_input) ? input.tool_input : {};
    const shown = shownOf(input.tool_name, args, input.cwd);
    if (shown !== null) own.seen(input.tool_use_id, ownCallOf(input.tool_name, args), shown);
    return Promise.resolve({});
  };

/** **An edit's answer, with the file it wrote measured** (`harness/made-here.ts`): facts the model reads beside the
 *  CLI's own words. Only a call that went through reaches this hook. */
const measuredHook =
  (own: OwnDoor): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== 'PostToolUse' || own.measured === undefined) return {};
    const line = await own.measured(input.tool_use_id);
    return line === null ? {} : { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: line } };
  };

/** A call the CLI refused before any hook ran, drawn as its answer comes back — with its refusal under it. */
const refusedEarly = (own: OwnDoor, calls: Calls, id: string): void => {
  const call = calls.written.get(id);
  calls.written.delete(id);
  const hooked = calls.shown.delete(id);
  if (call === undefined || hooked) return;
  const shown = shownOf(call.tool, call.input, calls.cwd);
  if (shown !== null) own.seen(id, ownCallOf(call.tool, call.input), shown);
};

/** The CLI's own refusal in the words a person reads: its `<tool_use_error>` wrapping gone. */
const refusal = (content: unknown): unknown => (typeof content === 'string' ? content.replace(/<\/?tool_use_error>/gu, '').trim() : content);

/** An answer of text parts alone, as the one text it is: a helper agent's report came back so, and its row said "1 item". */
const joined = (content: unknown): unknown => {
  if (!Array.isArray(content)) return content;
  const texts = content.flatMap((part) => (isObject(part) && typeof part['text'] === 'string' ? [part['text']] : []));
  return texts.length > 0 && texts.length === content.length ? texts.join('\n') : content;
};

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

/** The lines a change put in and took out, off its patch's own `+` and `-` lines; a new file is all put in. */
const changed = (v: Readonly<Record<string, unknown>>, patch: readonly unknown[]): Readonly<Record<string, number>> => {
  if (v['type'] === 'create' && typeof v['content'] === 'string') return { added: linesIn(v['content']), removed: 0 };
  return deltaIn(patch.flatMap((hunk) => (isObject(hunk) && Array.isArray(hunk['lines']) ? hunk['lines'].filter((l): l is string => typeof l === 'string') : [])));
};

/** A search's count as its mode says it: the lines it matched, the files it found, or how many times. */
const SEARCHED: Readonly<Record<string, (v: Readonly<Record<string, unknown>>) => Readonly<Record<string, number>>>> = {
  content: (v) => ({ lines: num(v['numLines']) }),
  count: (v) => ({ count: num(v['numMatches']) }),
};

/** **What a call came back with, as its row says it** (task row 100): the CLI's own structured answer read for its one
 *  fact — the lines a read returned, what a search or a listing found, the lines a change put in and took out — never
 *  the whole of it, which for a change carries the file it changed. Null where it gave nothing to read so: the words
 *  it sent the model stand (`⎿ The file … has been updated successfully.` is what the row said before). */
const factOfOwn = (v: unknown): Readonly<Record<string, number>> | null => {
  if (!isObject(v)) return null;
  if (Array.isArray(v['structuredPatch'])) return changed(v, v['structuredPatch']);
  if (isObject(v['file']) && typeof v['file']['numLines'] === 'number') return { lines: v['file']['numLines'] };
  if (typeof v['numFiles'] !== 'number') return null;
  return (SEARCHED[typeof v['mode'] === 'string' ? v['mode'] : ''] ?? ((): Readonly<Record<string, number>> => ({ files: num(v['numFiles']) })))(v);
};

/** The calls the session's own messages write, kept until each one's answer comes back. */
const wroteIn = (m: SDKMessage, calls: Calls): void => {
  if (m.type !== 'assistant' || m.parent_tool_use_id !== null) return;
  for (const block of m.message.content) if (block.type === 'tool_use') calls.written.set(block.id, { tool: block.name, input: isObject(block.input) ? block.input : {} });
};

/** The session's answers to its own calls, as they come back in the stream: each one's words, and whether it failed —
 *  a card said no, a rule forbade it, the command failed, the CLI refused its input. A helper agent's calls are rows
 *  as well: its hook showed them, so their answers close them. One answer to a message carries its structured twin, which the row reads its fact from; a refusal keeps its words. */
const heardFrom = (own: OwnDoor, calls: Calls) => (m: SDKMessage): void => {
  wroteIn(m, calls);
  if (m.type !== 'user' || !Array.isArray(m.message.content)) return;
  const answers = m.message.content.filter((b) => isObject(b) && b.type === 'tool_result');
  const fact = answers.length === 1 ? factOfOwn(m.tool_use_result) : null;
  for (const block of answers) {
    if (block.type !== 'tool_result') continue;
    refusedEarly(own, calls, block.tool_use_id);
    own.said(block.tool_use_id, block.is_error === true ? refusal(block.content) : (fact ?? joined(block.content)), block.is_error === true);
  }
};

/** What a session in the whole harness is opened with, what it hears in its stream, and which of Briefy's tools it
 *  is given. */
/** `began`: a turn starts on the session. A turn stopped by Esc may end unheard, so what a turn tracks starts over here,
 *  not on its result alone (the review of #592: a reply written before an Esc let the next turn end with none). */
export type Harness = { readonly options: Partial<Options>; readonly heard: (m: SDKMessage) => void; readonly hosts: (tool: string) => boolean; readonly began?: () => void };

export const wholeHarness = (own: OwnDoor, prefix: string, cwd: string): Harness => {
  const calls: Calls = { written: new Map(), shown: new Set(), cwd };
  const checked = doneChecked(own, cwd);
  const ownHeard = heardFrom(own, calls);
  return {
    options: {
      systemPrompt: { type: 'preset', preset: 'claude_code', append: `${HARNESS}\n\n${prefix}` },
      tools: [...OWN_TOOLS],
      // The developer's own settings, skills, plugins and servers — never the repo's project or local ones.
      settingSources: ['user'],
      strictMcpConfig: false,
      canUseTool: gate(own),
      hooks: { PreToolUse: [{ hooks: [forbidHook({ forbid: (tool, input) => own.forbid(tool, input, ownCallOf(tool, isObject(input) ? input : {})) }), asksHook(own), seenHook(own, calls)] }], PostToolUse: [{ hooks: [measuredHook(own)] }], Stop: [{ hooks: [checked.stop], timeout: CHECKED_WAIT_S }] },
    },
    heard: (m) => { checked.heard(m); ownHeard(m); },
    began: () => { checked.began(); },
    hosts: (tool) => !OWN_RUNS.has(tool),
  };
};
