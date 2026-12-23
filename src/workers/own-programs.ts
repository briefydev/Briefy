// **What of your setup starts a program, and which of it a worker runs.** The CLI itself runs outside the jail, and only a
// command it starts through its shell prefix goes in (`jail-prefix.ts`). Measured on the CLI 2.1.356 against a stand-in
// for the API: a bash command hook goes in, whether your settings, a flag or the head of a skill, command or agent
// declares it, and so does a stdio MCP server; a server's `headersHelper` does not.
//
// **A hook may not answer for you**: a permission is yours or Briefy's to give, so no hook of an event that answers one
// comes. A `PreToolUse` hook may change a call after it was ruled on, so in the headless session what will run is ruled
// on again (`final-call.ts`). The attached terminal cannot do that, so none runs there: yours and a plugin's go to the
// headless session alone, and a skill, command or agent, which both sessions read, may not declare one.
import type { HookEvent } from '@anthropic-ai/claude-agent-sdk';
import { isObject } from '../core/schema.js';
import { headFields, headOf, withoutHead } from './front-matter.js';

/** Hooks as the CLI's settings hold them: each event's groups. */
export type Hooks = Readonly<Record<string, readonly unknown[]>>;

/** The event of a hook that may rewrite a call. */
export const REWRITES = 'PreToolUse' satisfies HookEvent;
/** What is said where `whose` hooks of that event run in the headless session alone. */
export const onlyHeadless = (whose: string): string => `${whose} ${REWRITES} hooks run in the worker alone, not in its attached terminal: there Briefy could not rule again on a call they changed`;
const ANSWERS = 'it would answer in your place', MODEL = 'Briefy chooses each worker’s model', PLACES = 'Briefy makes each worker’s worktree';
/** **Every event the CLI has a hook for, each ruled on** (the Agent SDK's `HookEvent`): null where a worker runs yours, else
 *  why not. An event a later SDK adds is ruled on here before this file compiles; one it does not name stays out. */
const EVENTS: Readonly<Record<HookEvent, string | null>> = {
  PreToolUse: null, PostToolUse: null, PostToolUseFailure: null, PostToolBatch: null, PermissionDenied: null,
  UserPromptSubmit: null, UserPromptExpansion: null, SessionStart: null, SessionEnd: null, Setup: null,
  Stop: null, StopFailure: null, SubagentStart: null, SubagentStop: null, PreCompact: null, PostCompact: null, PostModelSwitch: null,
  TeammateIdle: null, TaskCreated: null, TaskCompleted: null, Notification: null, MessageDisplay: null,
  ConfigChange: null, InstructionsLoaded: null, CwdChanged: null, FileChanged: null, DirectoryAdded: null,
  PermissionRequest: ANSWERS, Elicitation: ANSWERS, ElicitationResult: ANSWERS,
  PreModelSwitch: MODEL, WorktreeCreate: PLACES, WorktreeRemove: PLACES,
};
const events: ReadonlyMap<string, string | null> = new Map(Object.entries(EVENTS));
const barsEvent = (event: string): string | null => {
  const why = events.get(event);
  return why === undefined ? 'Briefy does not know that event' : why;
};

/** Why this hook does not run in a worker, or null where it runs inside the jail: only a bash command with no `args` goes
 *  through the CLI's shell prefix, and a prompt hook starts no program. */
const barsHook = (h: unknown): string | null => {
  if (!isObject(h)) return 'it is not a hook';
  if (h['type'] === 'prompt') return null;
  if (h['type'] !== 'command') return `a hook of type ${JSON.stringify(h['type'] ?? null)} runs from the CLI itself, outside the jail`;
  if ('args' in h) return 'a command with `args` is started directly, outside the jail';
  return (h['shell'] ?? 'bash') === 'bash' ? null : 'a PowerShell command is started outside the jail';
};

/** A hook as a line names it: what it runs, calls or asks. */
const namedHook = (h: unknown): string => JSON.stringify(isObject(h) ? h['command'] ?? h['url'] ?? h['prompt'] ?? h : h);

/** `hooks`, by event, as a worker runs them, and a line for each one left out. `whose`: how a line names whose they are;
 *  `bars`: why one that runs inside the jail stays out all the same. */
export const jailedHooks = (hooks: unknown, o: { readonly whose?: string; readonly bars?: (hook: Readonly<Record<string, unknown>>) => string | null } = {}): { readonly kept: Hooks; readonly out: readonly string[] } => {
  const out: string[] = [];
  const kept = Object.entries(isObject(hooks) ? hooks : {}).flatMap(([event, groups]) => {
    const left = (Array.isArray(groups) ? groups : []).flatMap((group: unknown) => {
      const all: readonly unknown[] = isObject(group) && Array.isArray(group['hooks']) ? group['hooks'] : [];
      const runs = all.filter((h) => {
        const why = barsEvent(event) ?? barsHook(h) ?? (isObject(h) ? (o.bars?.(h) ?? null) : null);
        if (why !== null) out.push(`${o.whose ?? 'your'} ${event} hook ${namedHook(h)} left out: ${why}`);
        return why === null;
      });
      return runs.length === 0 || !isObject(group) ? [] : [{ ...group, hooks: runs }];
    });
    return left.length === 0 ? [] : [[event, left] as const];
  });
  return { kept: Object.fromEntries(kept), out };
};

/** Several sets of hooks as one: an event's groups in the order given. */
export const joinedHooks = (sets: readonly Hooks[]): Hooks => {
  const events = [...new Set(sets.flatMap((hooks) => Object.keys(hooks)))];
  return Object.fromEntries(events.map((event) => [event, sets.flatMap((hooks) => hooks[event] ?? [])]));
};

/** Why a command that names one of `unread`, the places its script may lie that the jail does not read, stays out: a hook
 *  whose script cannot be opened fails, which the CLI can take for a refusal. */
export const barsUnread = (unread: readonly string[]) => (words: string): string | null => {
  const named = unread.find((path) => words.includes(path));
  return named === undefined ? null : `it names ${named}, which the sandbox does not read where it is kept`;
};
/** A command hook's own words; none for a hook that runs no command. */
export const commandOf = (hook: Readonly<Record<string, unknown>>): string => (typeof hook['command'] === 'string' ? hook['command'] : '');

/** A skill's, command's or agent's text as a worker's CLI is given it, with what is said of it; or why it stays out. */
export type Checked = { readonly text: string; readonly note?: string } | { readonly why: string };
/** Whose text it is: yours may run its hooks inside the jail, a repo's runs none; whether it is an agent; and the places a
 *  hook's script may lie that the jail does not read. */
export type Origin = { readonly yours: boolean; readonly agent: boolean; readonly unread?: readonly string[] };

const STARTS = 'it starts a program of its own, which would run outside the jail';

/** Why the hooks a head of yours declares keep it out, or null where each of them runs inside the jail. */
const barsHeadHooks = (hooks: unknown, unread: readonly string[]): string | null => {
  const { kept, out } = jailedHooks(hooks), bars = barsUnread(unread);
  if (out.length > 0 || Object.keys(kept).length === 0) return STARTS;
  const closed = bars(JSON.stringify(hooks));
  if (closed !== null) return closed;
  return REWRITES in kept ? `its ${REWRITES} hook may change a call, which Briefy could not rule on again in the attached terminal` : null;
};

/** An agent's servers named alone are ones the session already has: only one it describes is its own. A skill or a
 *  command has no such list. */
const namesServers = (servers: unknown): boolean => Array.isArray(servers) && servers.every((s) => typeof s === 'string');

/** Why the programs a head declares keep it out, or null where a worker may start each. */
const barsHead = (head: Readonly<Record<string, unknown>>, from: Origin): string | null => {
  if (!from.yours) return 'hooks' in head || 'mcpServers' in head ? STARTS : null;
  if ('mcpServers' in head && !(from.agent && namesServers(head['mcpServers']))) return STARTS;
  return 'hooks' in head ? barsHeadHooks(head['hooks'], from.unread ?? []) : null;
};

/** **A skill, command or agent held to what a worker may start**, its head read as YAML where the CLI cuts it, so a key
 *  quoted, escaped, in a flow mapping or merged in is the same key. A head that is no mapping is one the CLI drops,
 *  loading the rest (2.1.356): the text comes with an empty head, so no parser can read a program in it. An agent
 *  has its name there, and your own CLI loads none without it. */
export const checkedHead = (text: string, from: Origin): Checked => {
  const head = headFields(headOf(text));
  if (head === null) return from.agent
    ? { why: 'its head does not parse as one YAML mapping, and your own CLI loads no agent without one' }
    : { text: withoutHead(text), note: 'comes without its head, which does not parse as one YAML mapping: your own CLI drops it too' };
  const why = barsHead(head, from);
  return why === null ? { text } : { why };
};
