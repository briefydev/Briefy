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
import { isObject } from '../core/schema.js';
import { log } from '../core/log.js';
import type { Answerer, AppServer, Notice } from '../providers/codex-app.js';
import { commandOf, list, pathsOf } from '../providers/command-actions.js';
import { tellRefused } from '../providers/codex-refused.js';
import { toolAskOf } from '../providers/codex-tool-asks.js';
import { heldRefusal, type CallHolder, type HeldCall } from './codex-hooks.js';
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
 *  reading of the command. Asked once: a second reading would spend an owner's one-time override twice. */
const commandCall = (p: Params): HeldCall => ['Bash', { command: text(p['command']) || commandOf(p) }];

/** Why an ask is refused, or null where every call in it may run. Nothing read is nothing let through. */
const refusalOf = (o: CallHolder, calls: readonly HeldCall[] | undefined): string | null =>
  calls === undefined || calls.length === 0 ? 'Briefy could not read what this call would change' : heldRefusal(o, calls);

/** The calls of an item that started and has not ended. */
const callsIn = (started: ReadonlyMap<string, Params>, id: string | null): readonly HeldCall[] | undefined => {
  const item = id === null ? undefined : started.get(id);
  return item === undefined ? undefined : askedOf(item) ?? undefined;
};

/** Why a call was refused. `whole`: the ask was about all of a call whose own end does not say it was declined. */
export type Refusal = { readonly why: string; readonly whole: boolean };

type Asked = { readonly o: CallHolder; readonly started: ReadonlyMap<string, Params>; readonly p: Params };
/** Why each ask is refused by its method, null to let it run: a refusal is declined, a yes accepted. */
const ASKS: Readonly<Record<string, (a: Asked) => string | null>> = {
  // Input typed into a running command names no command to read: refused (and with terminals off it reaches none).
  'item/commandExecution/requestApproval': ({ o, p }) => (p['kind'] === 'command' ? refusalOf(o, [commandCall(p)]) : 'terminal input is not read by Briefy'),
  // A grant of a whole root is more than the change asked about: refused.
  'item/fileChange/requestApproval': ({ o, p, started }) => (typeof p['grantRoot'] === 'string' ? 'a write grant beyond this change' : refusalOf(o, callsIn(started, text(p['itemId'])))),
};

/** Why an ask is refused, null to let it run, and its reply: a context tool's in whichever shape the running Codex
 *  asks it (`codex-tool-asks.ts`), a command's or a change's as a decision, and none to anything else (`codex-app.ts`
 *  answers an error, which the CLI reads as cancelled). */
const verdictOf = (a: Asked, method: string): { readonly why: string | null; readonly reply: Reply; readonly item: string; readonly whole: boolean } => {
  const tools = new Map([...a.started].filter(([, item]) => item['type'] === 'mcpToolCall'));
  const tool = toolAskOf(method, a.p, tools);
  if (tool !== null) { const why = refusalOf(a.o, callsIn(tools, tool.item)); return { why, reply: tool.reply(why), item: tool.item ?? '', whole: true }; }
  const ask = ASKS[method], item = text(a.p['itemId']);
  if (ask === undefined) return { why: 'Briefy answers nothing else here', reply: null, item, whole: false };
  const why = ask(a);
  return { why, reply: { decision: why === null ? 'accept' : 'decline' }, item, whole: false };
};

/** The answer to one ask; a refusal is logged with its reason, kept for the call's row, and the model told it first. */
const answerOf = async (server: AppServer, a: Asked & { readonly refusals: Map<string, Refusal> }, method: string): Promise<Reply> => {
  const { why, reply, item, whole } = verdictOf(a, method);
  if (why !== null) {
    if (item !== '') a.refusals.set(item, { why, whole });
    log(`native ask refused ${JSON.stringify({ method, threadId: text(a.p['threadId']), itemId: text(a.p['itemId']), why })}`);
    await tellRefused(server, a.p, why);
  }
  return reply;
};

/** Each item that asks, from its start until it ends: the ask that follows names only the item, or its arguments. */
const tracking = (started: Map<string, Params>) => (n: Notice): void => {
  const item = n.params['item'];
  if (!isObject(item) || typeof item['id'] !== 'string') return;
  if (n.method === 'item/completed') started.delete(item['id']);
  if (n.method === 'item/started' && askedOf(item) !== null) started.set(item['id'], item);
};

/** The thread's asks answered while it is leased: `unasked` stops answering, and its asks are refused after. `takeRefusal`
 *  gives why a call was refused, once, by its item: the CLI's own notice of its end carries no words. */
export const nativeAsks = (server: AppServer, threadId: string, o: CallHolder, browser?: NativeBrowser): { readonly unasked: () => void; readonly takeRefusal: (item: string) => Refusal | undefined } => {
  const refusals = new Map<string, Refusal>();
  const started = new Map<string, Params>();
  const unlisten = server.listen(threadId, tracking(started));
  const answer: Answerer = (method, p) => method === 'item/tool/call' && browser !== undefined && p['threadId'] === threadId
    ? browser.call(p) : answerOf(server, { o, started, p, refusals }, method);
  const off = server.asks(threadId, answer);
  return {
    unasked: () => { off(); unlisten(); started.clear(); refusals.clear(); },
    takeRefusal: (item) => { const refusal = refusals.get(item); refusals.delete(item); return refusal; },
  };
};
