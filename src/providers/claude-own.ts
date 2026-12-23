// **The chat's model in its maker's whole harness** (task row 99). The chat's session ran Claude Code with every one of
// its own tools off, no settings, and Briefy's prompt in place of its own (`claude-session.ts`, `tools: []`): on the
// same model, Briefy's chat stated 15 of 39 facts where the plain CLI stated 39 (E165, task row 95), and on 2026-10-08
// it answered "lets start with the growth strategy" with a worker on a branch where the CLI would have read the notes.
// So the chat's own session runs the CLI as its maker tunes it: its system prompt with Briefy's appended, its own tools
// (read, search, edit, run), and the developer's own settings, skills, plugins and servers.
//
// What stays Briefy's: whether each call may run (the dial and its cards, `harness/own-door.ts`), a phone turn's refusal,
// the rows the chat pane draws, `^Z` for a file the chat changed, and the memory its workers read (`remember`). The CLI's
// own memory is on, as your settings have it (the shrink plan's step 4, 2026-12-09): the folder your own CLI keeps for
// this folder, which no worker reads — a save in it is an edit outside the folder, so the dial decides it.
//
// Measured here (CLI 2.1.294, SDK 0.3.289, 2026-10-08): the whole harness is a 21.9k-token prompt against 2.7k bare,
// cached after the first call; first answer 2.0 s on Sonnet 5.5. A repo's own `.mcp.json` and its `.claude` hooks load
// only where the user's own CLI already trusts the folder (`claude-trust.ts`); `ls`, `grep`, `git status` and a read
// inside the folder run without asking, an edit in @
import type { CanUseTool, HookCallback, Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { isObject } from '../core/schema.js';
import { forbidHook } from '../workers/claude-stream.js';
import type { Names } from '../workers/env.js';
import { asYouPass, jailedCommands } from '../workers/jail-prefix.js';
import { deltaIn, linesIn } from './calling.js';
import { ownCallOf, shownOf } from './claude-calls.js';
import { OWN_SHELLS, whereCommandsRun, type OwnCall, type OwnDoor } from './types.js';

/** The CLI's own tools the chat holds, by name, never its preset: a tool a newer CLI adds is not the chat's until it
 *  is read here (R23). Its helper agents and its watches are the chat's: each call of theirs passes the same door, and
 *  what they end with is said (`claude-unasked.ts`). Left out, for Briefy has its own: its question card (`ask_user`),
 *  plan mode (the dial), worktrees, schedules, workflows and messages to other sessions. Its `Bash` runs each command in
 *  Briefy's sandbox (`sandboxed`); Briefy's shell is not given beside it, and Briefy's git is, for what the sandbox
 *  refuses: a push, a private fetch (`OWN_SHELLS`). */
const OWN_TOOLS: readonly string[] = ['Bash', 'Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit', 'LSP', 'WebFetch', 'WebSearch', 'Skill', 'ToolSearch', 'TaskStop', 'Agent', 'Monitor', 'ListMcpResourcesTool', 'ReadMcpResourceTool'];

/** The CLI's tools that only look (the web as `browser` reads it, a skill, a deferred tool's schema, its own
 *  background command): allowed without a card, as Briefy's own reads are. A phone turn's refusal still holds on the hook. */
const LOOKS: ReadonlySet<string> = new Set(['WebFetch', 'WebSearch', 'Skill', 'ToolSearch', 'TaskStop', 'LSP', 'Agent', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);

/** What the chat is told of the harness it runs in, ahead of Briefy's own prompt. **It is Briefy here, not a chat of
 *  Briefy's** (`harness/prefix-segments.ts PROFILE`): told "You are Briefy’s chat" and that the git, shell and board
 *  tools were "Briefy’s", it spoke of Briefy as the other party whenever one of them said no. */
const HARNESS = [
  'You run inside Claude Code and use its tools. Your own tools (named mcp__briefy__…) reach your board, your workers, your',
  'memory, the user’s browser, GitHub and phone.',
  // The CLI's own memory beside Briefy's (step 4): said, or a rule for the workers is kept where no worker reads it.
  'Your workers never read your memory folder: anything a worker must follow goes through your remember tool too.',
].join(' ');

/** **Every command the CLI starts, in Briefy's sandbox** (`workers/jail-prefix.ts`): its Bash and Monitor, its hooks, the
 *  servers it starts, through the CLI's own prefix, one caller on the proxy for the session, with a worker's environment.
 *  Measured on 2.1.355 against a stand-in API: a Bash and a Monitor call, a SessionStart and a PreToolUse hook and a
 *  stdio server each ran through the prefix. The CLI itself runs as the person, on their login. A call of its shell is
 *  then `jailed`, so the door reads no publish off its words: the code-host door refuses one at the request. */
/** `who`: the chat's commands to their prefix; `out`: each let outside it, until it has ended. */
type Sandboxed = { jailed: boolean; done: () => void; readonly who: string; readonly out: Map<string, () => void> };
/** **What the CLI sets on the commands it starts, past a worker's names**, as its own code sets them on its Bash, its
 *  hooks and its servers: git's editor, so a commit or a merge never waits on one; its session, effort and agent marks;
 *  zsh's temp prefix; Bun's options and the name its line reads them back from, without which that line refuses to run;
 *  the trace a command joins; and under `CLAUDE_` its project folder, process and a plugin's root. A worker's CLI hands
 *  its commands these too. Each whole name here passes as the CLI set it; a `CLAUDE_` name only where it is not shaped
 *  like a secret. */
export const CLI_OWN: Names = {
  names: ['CLAUDECODE', 'GIT_EDITOR', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED', 'AI_AGENT', 'TMPPREFIX', 'BUN_OPTIONS', '__CLAUDE_CC_BUN_OPTIONS', 'TRACEPARENT'],
  prefixes: ['CLAUDE_'],
};
/** The environment the CLI is started with, and what the chat is told of it. */
export type Shell = { readonly env: Readonly<Record<string, string>>; readonly said: string };
/** The CLI's own switch for a command its sandbox stops, which here asks the person once and runs it as them. */
const AS_YOU_HOW = 'A command that needs the user’s logins, their desk or a place the sandbox closes (gh, ssh, docker, a private registry, open), or that the sandbox stopped, goes with dangerouslyDisableSandbox: true: the user is asked once, and it runs as them, outside. Use it at once where you know it is needed, never for anything the sandbox runs.';
const sandboxed = (own: OwnDoor, state: Sandboxed) => async (): Promise<Shell> => {
  const box = await own.sandbox?.();
  if (box === undefined) return { env: {}, said: '' };
  const said = whereCommandsRun(box, 'Your Bash commands', AS_YOU_HOW);
  if (!box.ok) return { env: {}, said };
  state.jailed = true;
  state.done = box.value.done;
  // The CLI runs on the daemon's whole environment and its settings'; its commands get a worker's, the proxy over it.
  return { env: jailedCommands(box.value.jail, state.who, { env: box.value.env, keep: CLI_OWN, asYou: true }), said };
};
/** A call as the door reads it: a command of the shell marked as run in the sandbox, where it is. */
const callIn = (state: Sandboxed) => (tool: string, input: Readonly<Record<string, unknown>>): OwnCall => {
  const call = ownCallOf(tool, input);
  return call.kind === 'shell' && state.jailed ? { ...call, jailed: true, ...(input['dangerouslyDisableSandbox'] === true ? { outside: true } : {}) } : call;
};

/** Only the host can register an SDK server; names and missing provenance grant no ownership. */
const ours = (from: { readonly name: string; readonly source: string } | undefined): boolean => from?.source === 'sdk' && from.name === 'briefy';

/** The card the CLI asks for, as the dial answers it. A look is allowed, and Briefy's own tools: its dispatcher asks
 *  for them itself. */
type CallOf = ReturnType<typeof callIn>;
const gate =
  (own: OwnDoor, callOf: CallOf, state: Sandboxed): CanUseTool =>
  async (tool, input, { signal, mcpServer, toolUseID }) => {
    const call = callOf(tool, input);
    if (ours(mcpServer) || (LOOKS.has(tool) && (await own.asks?.(tool, input, call)) !== true)) return { behavior: 'allow', updatedInput: input };
    const refused = await own.permit(call, signal, toolUseID);
    if (refused !== null) return { behavior: 'deny', message: refused };
    return { behavior: 'allow', updatedInput: call.kind === 'shell' && call.outside === true ? { ...input, command: `${await letOut(own, state, call.background === true ? { id: toolUseID, left: true } : { id: toolUseID })}${call.command}` } : input };
  };

/** The word that lets one command the person said yes to out of the sandbox (`jail-prefix.ts asYouPass`), its pushes
 *  decided as git starts them until the command has ended. */
const letOut = async (own: OwnDoor, state: Sandboxed, { id, left }: { readonly id: string; readonly left?: true }): Promise<string> => {
  const { env, close } = await (own.asYou?.(id) ?? Promise.resolve({ env: {}, close: () => Promise.resolve() }));
  const pass = await asYouPass(state.who, env);
  // One left running is answered as it starts, so its pushes are decided until the session ends.
  state.out.set(left === true ? `${id} left running` : id, () => { void Promise.all([pass.close(), close()]); });
  return pass.word;
};
/** A command let out has ended, or the session has. */
const ended = (state: Sandboxed, id: string): void => { state.out.get(id)?.(); state.out.delete(id); };

/** The session's calls as its own messages wrote them, and the ones its hook has shown: a call the CLI's own input
 *  checks refuse — an edit whose text is not in the file, a file not read yet — never reaches a hook (measured on
 *  2.1.294, task row 100), so its row is drawn from these when its refusal comes back. */
type Calls = { readonly written: Map<string, { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }>; readonly shown: Set<string>; readonly cwd: string };

/** **A call Briefy decides goes to `gate` whatever the CLI's settings say**: an allow list lets a call run with no
 *  question, and `gate` never hears of it; this answer sends it there. */
const asksHook =
  (own: OwnDoor, callOf: CallOf): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const args = isObject(input.tool_input) ? input.tool_input : {};
    const asks = await own.asks?.(input.tool_name, args, callOf(input.tool_name, args));
    return asks === true ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } } : {};
  };

/** Every call, before it runs, whether it will ask or not: shown, and a file it edits kept as it was. */
const seenHook =
  (own: OwnDoor, calls: Calls, callOf: CallOf): HookCallback =>
  (input) => {
    if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
    calls.shown.add(input.tool_use_id);
    const args = isObject(input.tool_input) ? input.tool_input : {};
    const shown = shownOf(input.tool_name, args, input.cwd);
    if (shown !== null) own.seen(input.tool_use_id, callOf(input.tool_name, args), shown);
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
const refusedEarly = (own: OwnDoor, calls: Calls, id: string, callOf: CallOf): void => {
  const call = calls.written.get(id);
  calls.written.delete(id);
  const hooked = calls.shown.delete(id);
  if (call === undefined || hooked) return;
  const shown = shownOf(call.tool, call.input, calls.cwd);
  if (shown !== null) own.seen(id, callOf(call.tool, call.input), shown);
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
const heardFrom = (own: OwnDoor, calls: Calls, callOf: CallOf, state: Sandboxed) => (m: SDKMessage): void => {
  wroteIn(m, calls);
  if (m.type !== 'user' || !Array.isArray(m.message.content)) return;
  const answers = m.message.content.filter((b) => isObject(b) && b.type === 'tool_result');
  const fact = answers.length === 1 ? factOfOwn(m.tool_use_result) : null;
  for (const block of answers) {
    if (block.type !== 'tool_result') continue;
    ended(state, block.tool_use_id);
    refusedEarly(own, calls, block.tool_use_id, callOf);
    own.said(block.tool_use_id, block.is_error === true ? refusal(block.content) : (fact ?? joined(block.content)), block.is_error === true);
  }
};

/** What a session in the whole harness is opened with, what it hears in its stream, and which of Briefy's tools it
 *  is given. */
/** `shell`: what the CLI is started with so its commands run in Briefy's sandbox, read before it starts; `done` ends that
 *  sandbox's say on the proxy, as the session closes. */
export type Harness = { readonly options: Partial<Options>; readonly heard: (m: SDKMessage) => void; readonly hosts: (tool: string) => boolean; readonly shell?: () => Promise<Shell>; readonly done?: () => void };

export const wholeHarness = (own: OwnDoor, prefix: string, cwd: string): Harness => {
  const calls: Calls = { written: new Map(), shown: new Set(), cwd };
  const state: Sandboxed = { jailed: false, done: () => undefined, who: `chat-${randomUUID()}`, out: new Map() };
  const callOf = callIn(state);
  return {
    options: {
      systemPrompt: { type: 'preset', preset: 'claude_code', append: `${HARNESS}\n\n${prefix}` },
      tools: [...OWN_TOOLS],
      // The developer's own settings, skills, plugins and servers — never the repo's project or local ones.
      settingSources: ['user'],
      strictMcpConfig: false,
      canUseTool: gate(own, callOf, state),
      hooks: { PreToolUse: [{ hooks: [forbidHook({ forbid: (tool, input) => own.forbid(tool, input, ownCallOf(tool, isObject(input) ? input : {})) }), asksHook(own, callOf), seenHook(own, calls, callOf)] }], PostToolUse: [{ hooks: [measuredHook(own)] }] },
    },
    heard: heardFrom(own, calls, callOf, state),
    hosts: (tool) => !OWN_SHELLS.has(tool),
    shell: sandboxed(own, state),
    done: () => { for (const id of [...state.out.keys()]) ended(state, id); state.done(); },
  };
};
