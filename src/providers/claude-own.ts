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
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { taken } from '../core/taken.js';
import { rejectedIn } from '../workers/claude-denied.js';
import { forbidHook } from '../workers/claude-stream.js';
import { PERMISSION_MODE } from '../workers/claude-code.js';
import type { Names } from '../workers/env.js';
import { jailFor, jailSpecOf, type Jail } from '../workers/jail.js';
import { jailedCommands } from '../workers/jail-prefix.js';
import { savedOutputs } from '../workers/own-chats.js';
import { deltaIn, linesIn } from './calling.js';
import { ownCallOf, shownOf } from './claude-calls.js';
import { modeSaid, type CliAsk } from './claude-controls.js';
import { elicited } from './claude-elicit.js';
import { PLAN_DONE, PLAN_TOOLS, planned, STILL_PLANNING } from './claude-plan.js';
import { answered, QUESTION_TOOL } from './claude-question.js';
import { plainWords, refusedFor } from './claude-refusal.js';
import { claudeHome } from './login-homes.js';
import { OWN_SHELLS, whereCommandsRun, type AsYou, type HarnessAsk, type Launch, type OwnCall, type OwnDoor } from './types.js';

/** **The chat holds the tools the CLI gives by default**, as the plain CLI on this machine does, a newer one's included.
 *  Its `Bash` runs each command in Briefy's sandbox (`sandboxed`); Briefy's shell is not given beside it, and Briefy's
 *  git is, for what the sandbox refuses: a push, a private fetch (`OWN_SHELLS`). */
const OWN_TOOLS = { type: 'preset', preset: 'claude_code' } as const;
/** Kept off in the sandbox alone, which holds whole the settings folder of the CLI they work in. */
const HELD_OFF: readonly string[] = ['EnterWorktree', 'ExitWorktree'];

/** The CLI's tools that only look (the web as `browser` reads it, a skill, a deferred tool's schema, its own
 *  background command): allowed without a card, as Briefy's own reads are. A phone turn's refusal still holds on the hook. Any other tool of
 *  its own that is no read, edit or command (`OwnCall.unknown`) runs or asks as the CLI itself has it, and the dial
 *  answers where it asks. */
const LOOKS: ReadonlySet<string> = new Set(['WebFetch', 'WebSearch', 'Skill', 'ToolSearch', 'TaskStop', 'LSP', 'Agent', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);

/** What the chat is told of the harness it runs in, ahead of Briefy's own prompt. **It is Briefy here, not a chat of
 *  Briefy's** (`harness/prefix-segments.ts PROFILE`): told "You are Briefy’s chat" and that the git, shell and board
 *  tools were "Briefy’s", it spoke of Briefy as the other party whenever one of them said no. */
const HARNESS = [
  'You run inside Claude Code and use its tools. Your own tools (named mcp__briefy__…) reach your board, your workers, your',
  'memory, the user’s browser, GitHub and phone.',
  // The CLI's own memory beside Briefy's (step 4): said, or a rule for the workers is kept where no worker reads it.
  'Your workers never read your memory folder: anything a worker must follow goes through your remember tool too.',
  // Briefy's own question tool is not given beside the CLI's; some of its tools' words name it.
  `Where a tool of yours says ask_user, use ${QUESTION_TOOL}.`,
].join(' ');

/** **Every command the CLI starts, in Briefy's sandbox** (`workers/jail-prefix.ts`): its Bash and Monitor, its hooks, the
 *  servers it starts, through the CLI's own prefix, one caller on the proxy for the session, with a worker's environment.
 *  Measured on 2.1.355 against a stand-in API: a Bash and a Monitor call, a SessionStart and a PreToolUse hook and a
 *  stdio server each ran through the prefix. The CLI itself runs as the person, on their login. A call of its shell is
 *  then `jailed`, so the door reads no publish off its words: the code-host door refuses one at the request. */
type Sandboxed = { jailed: boolean; done: () => void; /** Where the CLI keeps this session's long outputs, as its hook last named its log. */ saved?: string; /** Opens that folder, and no other session's, to what the CLI starts (`opensTo`). */ opens: (saved: string | undefined) => Promise<void>; /** The person's own launch, where this session is one. */ readonly asYou: AsYou | undefined; /** The folder the chat was opened in. */ readonly cwd: string };
/** **Where the CLI keeps the `rm` it puts first on its commands' PATH**, a guard over the system's (read from 2.1.358): in
 *  its home, which is closed to them whole, so `rm` did not run. Opened to read and run, never to write; the login and
 *  settings beside it stay closed, and so does what a link in it names. */
const rmGuard = (): string => join(claudeHome(), 'rm-guard');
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
export type Shell = { readonly env: Readonly<Record<string, string>>; readonly said: string; /** The CLI's own permission mode; absent, its default, with every call it asks about put to the dial. */ readonly mode?: string };
/** **The session's own long outputs, opened to its commands**: the CLI names their folder on each call, and makes it with
 *  the first one, both after the sandbox is drawn. So it is drawn again with that one folder to read, never to write,
 *  before the first command that finds it there: `redrawn` writes the prefix the CLI already runs. Everything else in the
 *  CLI's home stays closed, and so does what a link names, the folder's own included. Once the session has no such folder
 *  the first drawing is back: another session's is never left open, and bubblewrap stops on a folder that is gone. */
const opensTo = (jail: Jail, redrawn: (jail: Jail) => void): Sandboxed['opens'] => {
  const spec = jailSpecOf(jail);
  let open = '';
  return async (saved) => {
    if (spec === null || saved === undefined) return;
    const there = await tryCatch(() => lstat(saved));
    const folder = there.ok && there.value.isDirectory() ? saved : '';
    if (folder === open) return;
    const drawn = attempt(() => { redrawn(folder === '' ? jail : jailFor({ ...spec, shared: [...(spec.shared ?? []), folder] })); });
    if (drawn.ok) open = folder;
    else log(`the chat's sandbox could not be drawn again for its saved outputs, and is tried at its next call: ${drawn.error.message}`);
  };
};
/** What the chat is told where the person's own line gave it no sandbox. */
const AS_THE_USER = 'Your Bash commands run as the user on their own machine, with their logins, outside any sandbox. Claude Code’s permission mode decides each call and asks the user where it must, and git asks them at a push on which it runs its pre-push hook.';
const asTheUser = (asYou: AsYou, state: Sandboxed) => async (): Promise<Shell> => {
  const { env, said, done } = await asYou.start();
  state.done = done;
  return { env, said: said === undefined ? AS_THE_USER : `${AS_THE_USER}\n${said}`, mode: PERMISSION_MODE[asYou.dial()] };
};
const sandboxed = (own: OwnDoor, state: Sandboxed) => async (): Promise<Shell> => {
  const box = await own.sandbox?.({ programs: [rmGuard()] });
  if (box === undefined) return { env: {}, said: '' };
  const said = whereCommandsRun(box, 'Your Bash commands');
  if (!box.ok) return { env: {}, said };
  state.jailed = true;
  state.done = box.value.done;
  // The CLI runs on the daemon's whole environment and its settings'; its commands get a worker's, the proxy over it.
  const who = `chat-${randomUUID()}`, prefixed = (jail: Jail) => jailedCommands(jail, who, { env: box.value.env, keep: CLI_OWN });
  state.opens = opensTo(box.value.jail, prefixed);
  return { env: prefixed(box.value.jail), said };
};
/** How the CLI names a server's tool: the user's own, asked about as their CLI's settings say. */
const SERVER_TOOL = 'mcp__';
const ranIn = (state: Sandboxed): { readonly jailed?: true; readonly asYou?: true } => (state.asYou !== undefined ? { asYou: true } : state.jailed ? { jailed: true } : {});
/** The folder a call runs in, where the CLI has moved from the chat's: into a worktree, or by a command's own `cd`. Read in
 *  the person's own launch alone; the sandboxed one stays in the folder it was opened in. */
const movedTo = (state: Sandboxed, at: string | undefined): string | undefined => (state.asYou === undefined || at === undefined || at === '' || at === state.cwd ? undefined : at);
const placedIn = (call: OwnCall, from: string | undefined): OwnCall => {
  if (from === undefined || call.kind === 'other') return call;
  if (call.kind === 'shell') return { ...call, from };
  const at = (path: string): string => resolve(from, path), placed = { path: at(call.path), from };
  if (call.kind === 'read') return { ...call, ...placed, ...(call.files === undefined ? {} : { files: call.files.map(at) }) };
  return { ...call, ...placed };
};
/** A call as the door reads it: a command of the shell marked as run in the sandbox, where it is, and each command
 *  and read with the folder of the session's own saved outputs. `at`: the folder the CLI said it runs in. */
const callIn = (state: Sandboxed) => (tool: string, input: Readonly<Record<string, unknown>>, at?: string): OwnCall => placedIn(callOfTool(state, tool, input), movedTo(state, at));
const callOfTool = (state: Sandboxed, tool: string, input: Readonly<Record<string, unknown>>): OwnCall => {
  const call = ownCallOf(tool, input);
  if (call.kind === 'other' && tool !== QUESTION_TOOL && !PLAN_TOOLS.has(tool) && !LOOKS.has(tool) && !tool.startsWith(SERVER_TOOL)) return { ...call, unknown: true };
  const saved = state.saved === undefined ? {} : { saved: state.saved };
  if (call.kind === 'read') return { ...call, ...saved };
  return call.kind === 'shell' ? { ...call, ...ranIn(state), ...saved } : call;
};

/** Only the host can register an SDK server; names and missing provenance grant no ownership. */
const ours = (from: { readonly name: string; readonly source: string } | undefined): boolean => from?.source === 'sdk' && from.name === 'briefy';

/** How the CLI names a tool of Briefy's. */
const OURS = 'mcp__briefy__';
/** Why the CLI asks. `classifier` is its own safety check, handing the call to the person. */
const whyAsked = ({ decisionReason, decisionReasonType, toolUseID }: CliAsk, planning: ReadonlySet<string>): HarnessAsk => {
  const why = plainWords(decisionReason), person = decisionReasonType === 'classifier';
  return { reason: why !== '' ? `Claude Code asks first: ${why}` : person ? 'Claude Code’s own safety check asks you first.' : '', person, ...(planning.has(toolUseID) ? { planning: STILL_PLANNING } : {}) };
};

/** The card the CLI asks for, as the dial answers it, or the person alone where its safety check hands them the call. A
 *  look is allowed, and Briefy's own tools: its dispatcher asks for them itself. */
type CallOf = ReturnType<typeof callIn>;
const looks = async (own: OwnDoor, tool: string, input: Record<string, unknown>, call: OwnCall): Promise<boolean> => LOOKS.has(tool) && (await own.asks?.(tool, input, call)) !== true;
/** Why a call made in plan mode waits for the plan, or null: an edit does, and a call to a tool of Briefy's that would change something. */
const waits = async (own: OwnDoor, call: OwnCall, { planning, briefys }: HarnessAsk & { readonly briefys: { readonly tool: string; readonly input: unknown } | null }): Promise<string | null> => {
  if (planning === undefined) return null;
  return call.kind === 'edit' || (briefys !== null && (await own.held?.(briefys.tool, briefys.input)) === true) ? planning : null;
};
/** In the person's own launch the CLI decided what runs unasked, so what it asks about is theirs to answer, never the dial's. */
const toPerson = (asked: HarnessAsk, launch: Launch): HarnessAsk => (launch === 'yours' ? { ...asked, person: true } : asked);
const gate =
  (own: OwnDoor, calls: Calls, callOf: CallOf, launch: Launch): CanUseTool =>
  async (tool, input, asking) => {
    const { signal, mcpServer, toolUseID } = asking, asked = whyAsked(asking, calls.planning);
    if (tool === QUESTION_TOOL) return answered(own, input);
    if (tool === PLAN_DONE && !asked.person) return planned(own, input);
    const call = callOf(tool, input, calls.folders.get(toolUseID)), briefys = ours(mcpServer);
    const wait = await waits(own, call, { ...asked, briefys: briefys ? { tool: tool.slice(OURS.length), input } : null });
    if (wait !== null) return { behavior: 'deny', message: wait };
    if (!asked.person && (briefys || (await looks(own, tool, input, call)))) return { behavior: 'allow', updatedInput: input };
    const refused = await own.permit(call, signal, toolUseID, toPerson(asked, launch));
    return refused === null ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: refused };
  };

/** The session's calls as its own messages wrote them, and the ones its hook has shown: a call the CLI's own input
 *  checks refuse — an edit whose text is not in the file, a file not read yet — never reaches a hook (measured on
 *  2.1.294, task row 100), so its row is drawn from these when its refusal comes back. */
type Calls = { readonly written: Map<string, { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }>; readonly shown: Set<string>; /** The calls the CLI made in its plan mode, until each is answered. */ readonly planning: Set<string>; /** The folder the CLI said each runs in, until it is answered. */ readonly folders: Map<string, string>; /** Why the CLI refused a call by itself, until its answer comes back. */ readonly denied: Map<string, string>; readonly cwd: string };

/** Where the session's long outputs are, off the log its hook names. */
const logNamed = (state: Sandboxed, { transcript_path: log }: { readonly transcript_path: string }): void => { if (log !== '') state.saved = savedOutputs(log); };

/** A hook's answer to whether a call is asked about: one Briefy could not weigh is. */
const askedWhere = async (weigh: () => Promise<boolean>): ReturnType<HookCallback> => {
  const asks = await tryCatch(weigh);
  return !asks.ok || asks.value ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } } : {};
};

/** **A call Briefy decides goes to `gate` whatever the CLI's settings say**: an allow list lets a call run with no
 *  question, and `gate` never hears of it; this answer sends it there. */
const asksHook =
  (own: OwnDoor, state: Sandboxed, callOf: CallOf): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    return askedWhere(async () => {
      logNamed(state, input);
      const args = isObject(input.tool_input) ? input.tool_input : {};
      const call = callOf(input.tool_name, args);
      await state.opens(state.saved);
      // Its own plan mode asks for every edit but the plan file it writes; asked here, that file would be refused too.
      return !(call.kind === 'edit' && input.permission_mode === 'plan') && (await own.asks?.(input.tool_name, args, call)) === true;
    });
  };

/** Briefy's own tools and the CLI's that only look or ask by themselves: none is Briefy's to ask about first. */
const askedElsewhere = (tool: string): boolean => tool.startsWith('mcp__briefy__') || tool === QUESTION_TOOL || PLAN_TOOLS.has(tool) || LOOKS.has(tool);
/** **What Briefy asks about before the CLI's own check**, in the person's own launch. A mode the CLI
 *  does not name is not taken for the dial's; its plan mode is stricter than any dial, so it is no other mode. */
const firstHook =
  (asYou: AsYou, state: Sandboxed, callOf: CallOf): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || askedElsewhere(input.tool_name)) return {};
    return askedWhere(async () => {
      logNamed(state, input);
      const call = callOf(input.tool_name, isObject(input.tool_input) ? input.tool_input : {}, input.cwd), mode = input.permission_mode;
      return asYou.first(input.tool_use_id, call, mode !== 'plan' && mode !== modeSaid(PERMISSION_MODE[asYou.dial()]));
    });
  };

/** Every call, before it runs, whether it will ask or not: shown, and a file it edits kept as it was. */
const seenHook =
  (own: OwnDoor, calls: Calls, callOf: CallOf): HookCallback =>
  (input) => {
    if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
    calls.shown.add(input.tool_use_id);
    calls.folders.set(input.tool_use_id, input.cwd);
    if (input.permission_mode === 'plan') calls.planning.add(input.tool_use_id);
    const args = isObject(input.tool_input) ? input.tool_input : {};
    const shown = shownOf(input.tool_name, args, input.cwd);
    if (shown !== null) own.seen(input.tool_use_id, callOf(input.tool_name, args, input.cwd), shown);
    return Promise.resolve({});
  };

/** **An edit's answer, with the file it wrote measured** (`harness/made-here.ts`): facts the model reads beside the
 *  CLI's own words. Only a call that went through is measured; one that failed says what held it, as any does. */
const measuredHook =
  (own: OwnDoor): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== 'PostToolUse' && input.hook_event_name !== 'PostToolUseFailure') return {};
    const measured = input.hook_event_name === 'PostToolUse' ? await own.measured?.(input.tool_use_id) : null;
    const lines = [measured, own.waited?.(input.tool_use_id)].filter((line) => typeof line === 'string');
    return lines.length === 0 ? {} : { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: lines.join('\n') } };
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

/** An answer of a command that still runs, told before it is said: the CLI moves one past its time limit to the
 *  background, and its structured answer names the task it is there. */
const movedOn = (own: OwnDoor, answers: readonly unknown[], result: unknown): void => {
  const [only] = answers;
  if (answers.length !== 1 || !isObject(only) || typeof only['tool_use_id'] !== 'string') return;
  if (isObject(result) && typeof result['backgroundTaskId'] === 'string') own.left?.(only['tool_use_id']);
};

/** What the CLI says of a call beside its answer: a refusal's reason, and the end of a command left running. */
const heardOf = (own: OwnDoor, calls: Calls, m: Extract<SDKMessage, { type: 'system' }>): void => {
  if (m.subtype === 'permission_denied') calls.denied.set(m.tool_use_id, plainWords(m.decision_reason));
  if (m.subtype === 'task_notification' && m.tool_use_id !== undefined) own.over?.(m.tool_use_id);
};

/** The session's answers to its own calls, as they come back in the stream: each one's words, and whether it failed —
 *  a card said no, a rule forbade it, the command failed, the CLI refused its input. A helper agent's calls are rows
 *  as well: its hook showed them, so their answers close them. One answer to a message carries its structured twin, which the row reads its fact from; a refusal keeps its words. */
const heardFrom = (own: OwnDoor, calls: Calls, callOf: CallOf) => (m: SDKMessage): void => {
  wroteIn(m, calls);
  if (m.type === 'system') heardOf(own, calls, m);
  if (m.type !== 'user' || !Array.isArray(m.message.content)) return;
  const answers = m.message.content.filter((b) => isObject(b) && b.type === 'tool_result');
  const fact = answers.length === 1 ? factOfOwn(m.tool_use_result) : null, refused = new Set([...calls.denied.keys(), ...rejectedIn(m)]);
  movedOn(own, answers, m.tool_use_result);
  for (const block of answers) {
    if (block.type !== 'tool_result') continue;
    refusedEarly(own, calls, block.tool_use_id, callOf);
    calls.planning.delete(block.tool_use_id);
    calls.folders.delete(block.tool_use_id);
    const why = taken(calls.denied, block.tool_use_id);
    if (block.is_error === true) own.said(block.tool_use_id, refusedFor(block.content, why), true, refused.has(block.tool_use_id));
    else own.said(block.tool_use_id, fact ?? joined(block.content), false);
  }
};

/** What a session in the whole harness is opened with, what it hears in its stream, and which of Briefy's tools it
 *  is given. */
/** `shell`: what the CLI is started with so its commands run in Briefy's sandbox, read before it starts; `done` ends that
 *  sandbox's say on the proxy, as the session closes. */
export type Harness = { readonly options: Partial<Options>; readonly heard: (m: SDKMessage) => void; readonly hosts: (tool: string) => boolean; readonly shell?: () => Promise<Shell>; readonly done?: () => void };

export const wholeHarness = (own: OwnDoor, prefix: string, cwd: string, launch: Launch = 'sandbox'): Harness => {
  const calls: Calls = { written: new Map(), shown: new Set(), planning: new Set(), folders: new Map(), denied: new Map(), cwd };
  const asYou = launch === 'yours' ? own.asYou : undefined;
  if (launch === 'yours' && asYou === undefined) throw new Error('This chat has no launch outside the sandbox.');
  const state: Sandboxed = { jailed: false, done: () => undefined, opens: () => Promise.resolve(), asYou, cwd };
  const callOf = callIn(state);
  return {
    options: {
      systemPrompt: { type: 'preset', preset: 'claude_code', append: `${HARNESS}\n\n${prefix}` },
      tools: OWN_TOOLS,
      disallowedTools: asYou === undefined ? [...HELD_OFF] : [],
      // The developer's own settings, skills, plugins and servers — never the repo's project or local ones.
      settingSources: ['user'],
      strictMcpConfig: false,
      canUseTool: gate(own, calls, callOf, launch),
      onElicitation: elicited(own),
      hooks: { PreToolUse: [{ hooks: [forbidHook({ forbid: (tool, input) => own.forbid(tool, input, callOf(tool, isObject(input) ? input : {})) }), asYou === undefined ? asksHook(own, state, callOf) : firstHook(asYou, state, callOf), seenHook(own, calls, callOf)] }], PostToolUse: [{ hooks: [measuredHook(own)] }], PostToolUseFailure: [{ hooks: [measuredHook(own)] }] },
    },
    heard: heardFrom(own, calls, callOf),
    hosts: (tool) => !OWN_SHELLS.has(tool) && tool !== 'ask_user',
    shell: asYou === undefined ? sandboxed(own, state) : asTheUser(asYou, state),
    done: () => { state.done(); },
  };
};
