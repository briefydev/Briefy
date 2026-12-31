// **The native Codex thread asks Briefy before every command, file change and context tool** (2026-11-16). It ran with
// approvals off, so nothing it did was put to the never-rules: an owner rule held back all its work instead
// (`harness/native-authority.ts`), a task with Constraint lines was refused, and the HEAD guard did not hold. The same
// vendor's chat already asks of every call (`providers/codex-own.ts`); this is that channel for a worker's thread.
//
// Measured 2026-11-16 on the pinned runtime (0.163.0), with Briefy's own owner policy (`native-policy.ts`) on a throwaway
// profile with no login, a stand-in model and an exec-server as the thread's environment: under `untrusted` every
// command asked, `ls` and `cat` too, its `command` the CLI's own line (`/bin/zsh -c 'git switch main'`); a file change
// started its item, with absolute paths, before it asked, and a declined one was not written; a context server's tool
// asked as a question `mcp_tool_call_approval_<call>` once its server's mode was `prompt`, after its item started, and
// refused, the server was never called — in `approve`, the mode every other route gives it, it ran unasked. A declined
// call reaches the model as "rejected by user", with Briefy's reason after it (`providers/codex-refused.ts`); the turn goes on. A newer Codex asks the same approval as the server's
// elicitation; both shapes are read by `providers/codex-tool-asks.ts`.
//
// What asks nothing here, by the owner policy: sub-agents are off (`multi_agent`, and the catalog's
// `multi_agent_version`), so no `spawn_agent` is offered — measured, the tools were `exec_command`, `write_stdin`,
// `request_user_input`, `apply_patch`, `view_image` and the clock — and a thread nobody answers for has every request
// refused (`codex-app.ts`). Terminal input reaches no running command: `unified_exec_tty` is off, and a command's
// `read` saw end of input at once; a long command's output is still read through it (`write_stdin` with nothing typed),
// unasked, as before. Not asked either: the web search, which runs on the vendor's side, and `view_image`, a read.
//
// A worker with no sandbox (`SpawnOptions.asYou`) has each call its rules let run put to the permission gate too, by the same
// ask: the dial decides it, as it decides a call of a worker whose tools are Briefy's own.
import { isObject } from '../core/schema.js';
import { log } from '../core/log.js';
import type { Answerer, AppServer, Notice } from '../providers/codex-app.js';
import { commandOf, fromItsFolder, list, pathsOf, unwrapped } from '../providers/command-actions.js';
import { tellRefused } from '../providers/codex-refused.js';
import { toolAskOf } from '../providers/codex-tool-asks.js';
import { denialOf, type SpawnOptions } from './adapter.js';
import { heldRefusal, type CallHolder, type HeldCall } from './codex-hooks.js';
import { describePermission, heldBy } from './describe.js';
import type { NativeBrowser } from './native-browser.js';

type Params = Readonly<Record<string, unknown>>;
type Reply = Readonly<Record<string, unknown>> | null;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Where a change moves a file to: a write as much as the file it updates. */
const movedTo = (item: Params): readonly string[] => list(item['changes']).flatMap((c) => (isObject(c['kind']) && typeof c['kind']['move_path'] === 'string' ? [c['kind']['move_path']] : []));

/** The calls an item will ask about, as the rules read them: each file a change writes, a context tool by the name
 *  every other route gives it (`mcp__<server>__<tool>`). Null for an item that asks nothing of its own. */
const askedOf = (item: Params): readonly HeldCall[] | null => {
  if (item['type'] === 'fileChange') return [...pathsOf(item), ...movedTo(item)].map((path): HeldCall => ['Edit', { file_path: path }]);
  return item['type'] === 'mcpToolCall' ? [[`mcp__${text(item['server'])}__${text(item['tool'])}`, item['arguments']]] : null;
};

/** A command as it will run: the CLI's own line, shell wrapper and all (the HEAD guard reads through it), else its
 *  reading of the command, and from its own folder where that is not the worker's. Asked once: a second reading would
 *  spend a user's one-time override twice. */
const commandCall = (p: Params, cwd: string): HeldCall => {
  const command = text(p['command']) || commandOf(p), inner = unwrapped(command), placed = fromItsFolder(p, cwd, inner);
  return ['Bash', { command: placed === inner ? command : placed }];
};

type Put = { readonly item: string; readonly signal: AbortSignal; readonly params: Params };
/** An answer to an ask: why the call does not run, or null; `session`: the yes stands for the thread's session. */
type Ruled = { readonly why: string | null; readonly session?: true };
/** Whose asks these are: its rules, and the gate one with no sandbox asks. `rules` answers in the place of both. */
export type Holder = CallHolder & Pick<SpawnOptions, 'onPermission' | 'asYou'> & { readonly rules?: (calls: readonly HeldCall[], put: Put) => Promise<Ruled> };

/** Codex runs a call as its model made it, or not at all. */
export const NOT_EDITED = 'not run: Codex cannot run this call with the edit made to it on the card. Make the call that is wanted instead.';
/** A call as the gate reads it. */
export const shownOf = ([name, input]: HeldCall): readonly [string, Params] => {
  const said = isObject(input) ? input : {};
  return [name, name === 'Bash' ? { ...said, command: unwrapped(text(said['command'])) } : said];
};
/** Each call put to the gate in turn; the first no is the answer. */
const gateRefusal = async (o: Holder, calls: readonly HeldCall[], { item, signal }: Pick<Put, 'item' | 'signal'>): Promise<string | null> => {
  for (const call of calls) {
    const said = await o.onPermission({ ...describePermission(...shownOf(call), o.cwd, { ...o.jail, ...heldBy(o) }), callId: item }, signal);
    const refused = typeof said === 'object' && 'edit' in said ? NOT_EDITED : denialOf(said);
    if (refused !== null) return refused;
  }
  return null;
};

/** The calls of an ask, or why it is refused unread. */
type Read = readonly HeldCall[] | string | undefined;
/** Why an ask is refused, or null where every call in it may run. Nothing read is nothing let through. */
const refusalOf = async (o: Holder, calls: Read, put: Put): Promise<Ruled> => {
  if (typeof calls === 'string') return { why: calls };
  if (calls === undefined || calls.length === 0) return { why: 'Briefy could not read what this call would change' };
  if (o.rules !== undefined) return o.rules(calls, put);
  const held = await heldRefusal(o, calls);
  return { why: held !== null || o.asYou === undefined ? held : await gateRefusal(o, calls, put) };
};

/** The calls of an item that started and has not ended. */
const callsIn = (started: ReadonlyMap<string, Params>, id: string | null): readonly HeldCall[] | undefined => {
  const item = id === null ? undefined : started.get(id);
  return item === undefined ? undefined : askedOf(item) ?? undefined;
};

/** Why a call was refused. `whole`: the ask was about all of a call whose own end does not say it was declined. */
export type Refusal = { readonly why: string; readonly whole: boolean };

/** Codex's tool for more access than its sandbox gives, by its own name. */
export const MORE_ACCESS = 'request_permissions';
const FOR_ACCESS = 'item/permissions/requestApproval';
const TERMINAL = 'terminal input is not read by Briefy', NOBODY = 'Codex lets a person alone allow this command, and nobody is asked here';
/** A command's ask: one that a person alone may answer is read where whoever answers is the person. */
const commandAsked = ({ o, p }: Asked): Read => {
  const kind = p['kind'] ?? (o.rules === undefined ? null : 'command');
  if (kind === 'command' || (kind === 'humanCommand' && o.rules !== undefined)) return [commandCall(p, o.cwd)];
  return kind === 'humanCommand' ? NOBODY : TERMINAL;
};

type Asked = { readonly o: Holder; readonly started: ReadonlyMap<string, Params>; readonly p: Params; readonly signal: AbortSignal };
/** What each ask is about, by its method: a refusal is declined, a yes accepted. Null: not answered here. */
const ASKS: Readonly<Record<string, (a: Asked) => Read | null>> = {
  // Input typed into a running command names no command to read: refused (and with terminals off it reaches none).
  'item/commandExecution/requestApproval': commandAsked,
  [FOR_ACCESS]: ({ o, p }) => (o.rules === undefined ? null : [[MORE_ACCESS, p['permissions']]]),
  // A grant of a whole root is more than the change asked about: refused.
  'item/fileChange/requestApproval': ({ p, started }) => (typeof p['grantRoot'] === 'string' ? 'a write grant beyond this change' : callsIn(started, text(p['itemId']))),
};

/** The answer in the shape its ask takes: access as it was asked for, for the turn, or none. */
const replyTo = (method: string, p: Params, { why, session }: Ruled): Reply => {
  if (method === FOR_ACCESS) return { permissions: why === null ? p['permissions'] : {}, scope: 'turn' };
  return { decision: why !== null ? 'decline' : session === true ? 'acceptForSession' : 'accept' };
};

/** Why an ask is refused, null to let it run, and its reply: a context tool's in whichever shape the running Codex
 *  asks it (`codex-tool-asks.ts`), a command's or a change's as a decision, and none to anything else (`codex-app.ts`
 *  answers an error, which the CLI reads as cancelled). */
const verdictOf = async (a: Asked, method: string): Promise<{ readonly why: string | null; readonly reply: Reply; readonly item: string; readonly whole: boolean }> => {
  const tools = new Map([...a.started].filter(([, item]) => item['type'] === 'mcpToolCall'));
  const tool = toolAskOf(method, a.p, tools);
  if (tool !== null) {
    const id = tool.item ?? '', { why } = await refusalOf(a.o, callsIn(tools, tool.item), { item: id, signal: a.signal, params: a.p });
    return { why, reply: tool.reply(why), item: id, whole: true };
  }
  const ask = ASKS[method], item = text(a.p['itemId']), calls = ask === undefined ? null : ask(a);
  if (calls === null) return { why: 'Briefy answers nothing else here', reply: null, item, whole: false };
  const ruled = await refusalOf(a.o, calls, { item, signal: a.signal, params: a.p });
  return { why: ruled.why, reply: replyTo(method, a.p, ruled), item, whole: false };
};

/** The answer to one ask; a refusal is logged with its reason, kept for the call's row, and the model told it first. */
const answerOf = async (server: AppServer, a: Asked & { readonly refusals: Map<string, Refusal> }, method: string): Promise<Reply> => {
  const { why, reply, item, whole } = await verdictOf(a, method);
  // A turn that ended took its asks with it: there is no call left to refuse, and nobody to tell.
  if (why !== null && !a.signal.aborted) {
    if (item !== '') a.refusals.set(item, { why, whole });
    log(`native ask refused ${JSON.stringify({ method, threadId: text(a.p['threadId']), itemId: text(a.p['itemId']), why })}`);
    await tellRefused(server, a.p, why);
  }
  return reply;
};

/** Each item that asks, from its start until it ends: the ask that follows names only the item, or its arguments. */
const tracking = (o: Holder, started: Map<string, Params>, n: Notice): void => {
  const item = n.params['item'];
  if (!isObject(item) || typeof item['id'] !== 'string') return;
  if (n.method === 'item/completed') { started.delete(item['id']); o.asYou?.ended(item['id']); }
  if (n.method === 'item/started' && askedOf(item) !== null) started.set(item['id'], item);
};
/** What is known of one thread: the items that started, and its turn, which ends its asks. */
type Heard = { readonly started: Map<string, Params>; turn: AbortController };

/** The thread's asks answered while it is leased: `unasked` stops answering, and its asks are refused after. `takeRefusal`
 *  gives why a call was refused, once, by its item: the CLI's own notice of its end carries no words. With no `threadId`,
 *  every thread of the server's: a worker's that has the server to itself, its sub-agents' among them. */
export const nativeAsks = (server: AppServer, threadId: string | null, o: Holder, browser?: NativeBrowser): { readonly unasked: () => void; readonly takeRefusal: (item: string) => Refusal | undefined } => {
  const refusals = new Map<string, Refusal>(), threads = new Map<string, Heard>();
  const heardOf = (p: Params): Heard => {
    const id = text(p['threadId']), heard = threads.get(id) ?? { started: new Map<string, Params>(), turn: new AbortController() };
    threads.set(id, heard);
    return heard;
  };
  const hear = (n: Notice): void => {
    const heard = heardOf(n.params);
    tracking(o, heard.started, n);
    if (n.method !== 'turn/completed') return;
    heard.turn.abort(); heard.turn = new AbortController();
    // The end of one thread's turn is no end of another's calls.
    if (threadId !== null) o.asYou?.ended();
  };
  const unlisten = threadId === null ? server.watch(hear) : server.listen(threadId, hear);
  const answer: Answerer = (method, p) => {
    if (method === 'item/tool/call' && browser !== undefined && p['threadId'] === threadId) return browser.call(p);
    const { started, turn } = heardOf(p);
    return answerOf(server, { o, started, p, refusals, signal: turn.signal }, method);
  };
  const off = server.asks(threadId, answer);
  return {
    unasked: () => { off(); unlisten(); for (const { turn } of threads.values()) turn.abort(); threads.clear(); refusals.clear(); },
    takeRefusal: (item) => { const refusal = refusals.get(item); refusals.delete(item); return refusal; },
  };
};
