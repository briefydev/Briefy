// **What Briefy reads of the CLI's own calls where its permission mode decides them**: the chat's launch for the person's
// own line (`claude-own.ts`), and a worker with no sandbox (`workers/claude-open.ts`).
import { resolve } from 'node:path';
import type { HookCallback, HookJSONOutput, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { savedOutputs } from '../workers/own-chats.js';
import { ownCallOf } from './claude-calls.js';
import { modeSaid } from './claude-controls.js';
import { PLAN_TOOLS } from './claude-plan.js';
import { QUESTION_TOOL } from './claude-question.js';
import { folderOf, fromItsFolder } from './command-actions.js';
import type { AsYou, OwnCall } from './types.js';

/** The CLI's tools that only look (the web as `browser` reads it, a skill, a deferred tool's schema, its own
 *  background command): allowed without a card, as Briefy's own reads are. A phone turn's refusal still holds on the hook. Any other tool of
 *  its own that is no read, edit or command (`OwnCall.unknown`) runs or asks as the CLI itself has it, and the dial
 *  answers where it asks. */
export const LOOKS: ReadonlySet<string> = new Set(['WebFetch', 'WebSearch', 'Skill', 'ToolSearch', 'TaskStop', 'LSP', 'Agent', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);
/** How the CLI names a tool of Briefy's. */
export const OURS = 'mcp__briefy__';
/** How the CLI names a server's tool: the user's own, asked about as their CLI's settings say. */
const SERVER_TOOL = 'mcp__';

/** What a session's calls are read with. */
type Session = { readonly jailed: boolean; /** Where the CLI keeps this session's long outputs, as its hook last named its log. */ saved?: string; /** The person's own launch, where this session is one. */ readonly asYou: object | undefined; /** The folder it was opened in. */ readonly cwd: string };
const ranIn = (state: Session): { readonly jailed?: true; readonly asYou?: true } => (state.asYou !== undefined ? { asYou: true } : state.jailed ? { jailed: true } : {});
/** The folder a call runs in, where the CLI has moved from the chat's: into a worktree, or by a command's own `cd`. Read in
 *  the person's own launch alone; the sandboxed one stays in the folder it was opened in. */
const movedTo = (state: Session, at: string | undefined): string | undefined => (state.asYou === undefined || at === undefined || at === '' || at === state.cwd ? undefined : at);
const placedIn = (call: OwnCall, from: string | undefined): OwnCall => {
  if (from === undefined || call.kind === 'other') return call;
  if (call.kind === 'shell') return { ...call, from };
  const at = (path: string): string => resolve(from, path), placed = { path: at(call.path), from };
  if (call.kind === 'read') return { ...call, ...placed, ...(call.files === undefined ? {} : { files: call.files.map(at) }) };
  return { ...call, ...placed };
};
/** A call as the door reads it: a command of the shell marked as run in the sandbox, where it is, and each command
 *  and read with the folder of the session's own saved outputs. `at`: the folder the CLI said it runs in. */
export const callIn = (state: Session) => (tool: string, input: Readonly<Record<string, unknown>>, at?: string): OwnCall => placedIn(callOfTool(state, tool, input), movedTo(state, at));
const callOfTool = (state: Session, tool: string, input: Readonly<Record<string, unknown>>): OwnCall => {
  const call = ownCallOf(tool, input);
  if (call.kind === 'other' && tool !== QUESTION_TOOL && !PLAN_TOOLS.has(tool) && !LOOKS.has(tool) && !tool.startsWith(SERVER_TOOL)) return { ...call, unknown: true };
  const saved = state.saved === undefined ? {} : { saved: state.saved };
  if (call.kind === 'read') return { ...call, ...saved };
  return call.kind === 'shell' ? { ...call, ...ranIn(state), ...saved } : call;
};
export type CallOf = ReturnType<typeof callIn>;

/** The field each file tool of the CLI names its place in. */
const PLACE: ReadonlyMap<string, string> = new Map([['Read', 'file_path'], ['Edit', 'file_path'], ['Write', 'file_path'], ['NotebookEdit', 'notebook_path'], ['Grep', 'path'], ['Glob', 'path']]);
/** A call's input as it reads from `cwd`, where the CLI makes the call in the folder `at`: a command with that folder named first, a
 *  file by its whole path. */
export const fromTop = (tool: string, input: Readonly<Record<string, unknown>>, { cwd, at }: { readonly cwd: string; readonly at: string | undefined }): Readonly<Record<string, unknown>> => {
  if (at === undefined || folderOf({ cwd: at }, cwd) === cwd) return input;
  const call = ownCallOf(tool, input), field = PLACE.get(tool), named = field === undefined ? undefined : input[field];
  if (call.kind === 'shell') return { ...input, command: fromItsFolder({ cwd: at }, cwd, call.command) };
  return field === undefined ? input : { ...input, [field]: resolve(folderOf({ cwd: at }, cwd), typeof named === 'string' ? named : '') };
};

/** Where the session's long outputs are, off the log its hook names. */
export const logNamed = (state: Session, { transcript_path: log }: Pick<PreToolUseHookInput, 'transcript_path'>): void => { if (log !== '') state.saved = savedOutputs(log); };

/** Has the CLI ask leave for a call, whatever its mode or its settings allow. */
export const ASKS: HookJSONOutput = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } };
/** Briefy's own tools and the CLI's that only look or ask by themselves: none is Briefy's to ask about first. */
export const askedElsewhere = (tool: string): boolean => tool.startsWith(OURS) || tool === QUESTION_TOOL || PLAN_TOOLS.has(tool) || LOOKS.has(tool);
/** A hook's answer to whether a call is asked about: one Briefy could not weigh is. */
export const askedWhere = async (weigh: () => Promise<boolean>): Promise<HookJSONOutput> => {
  const asks = await tryCatch(weigh);
  return !asks.ok || asks.value ? ASKS : {};
};
/** **What Briefy asks about before the CLI's own check**, in a launch where that check decides. A mode the CLI does not name
 *  is not taken for the dial's; its plan mode is stricter than any dial, so it is no other mode. `mode`: the CLI's permission mode for the dial as it stands. */
export const firstHook =
  (o: Pick<AsYou, 'first'> & { readonly mode: () => string }, state: Session, callOf: CallOf): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || askedElsewhere(input.tool_name)) return {};
    return askedWhere(async () => {
      logNamed(state, input);
      const call = callOf(input.tool_name, isObject(input.tool_input) ? input.tool_input : {}, input.cwd), mode = input.permission_mode;
      return o.first(input.tool_use_id, call, mode !== 'plan' && mode !== modeSaid(o.mode()));
    });
  };
