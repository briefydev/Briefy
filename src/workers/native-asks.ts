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
// call reaches the model as "rejected by user"; the turn goes on.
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
import { heldRefusal, type CallHolder, type HeldCall } from './codex-hooks.js';
import type { NativeBrowser } from './native-browser.js';

type Params = Readonly<Record<string, unknown>>;
type Reply = Readonly<Record<string, unknown>> | null;

/** The question a context server's tool call is asked as, its call id after it; and the option that lets it run. */
const TOOL_ASK = 'mcp_tool_call_approval_';
const ALLOW = 'Allow';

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

/** A context tool's approval questions, every one of them; none where any question is something else. */
const toolAsks = (p: Params): readonly string[] => {
  const questions = list(p['questions']);
  const tools = questions.filter((q) => text(q['id']).startsWith(TOOL_ASK) && list(q['options']).some((option) => option['label'] === ALLOW));
  return tools.length > 0 && tools.length === questions.length ? tools.map((q) => text(q['id'])) : [];
};

type Asked = { readonly o: CallHolder; readonly started: ReadonlyMap<string, readonly HeldCall[]>; readonly p: Params };
type Ask = { readonly why: (a: Asked) => string | null; readonly yes: (p: Params) => Reply; readonly no: Reply };
const ACCEPT = { decision: 'accept' } as const;
const DECLINE = { decision: 'decline' } as const;
/** Each ask by its method: why it is refused (null lets it run), the answer that lets it run, and the one that does not
 *  (none is a refusal: `codex-app.ts` answers an error, which the CLI reads as cancelled). */
const ASKS: Readonly<Record<string, Ask>> = {
  // Input typed into a running command names no command to read: refused (and with terminals off it reaches none).
  'item/commandExecution/requestApproval': { why: ({ o, p }) => (p['kind'] === 'command' ? refusalOf(o, [commandCall(p)]) : 'terminal input is not read by Briefy'), yes: () => ACCEPT, no: DECLINE },
  // A grant of a whole root is more than the change asked about: refused.
  'item/fileChange/requestApproval': { why: ({ o, p, started }) => (typeof p['grantRoot'] === 'string' ? 'a write grant beyond this change' : refusalOf(o, started.get(text(p['itemId'])))), yes: () => ACCEPT, no: DECLINE },
  'item/tool/requestUserInput': { why: ({ o, p, started }) => (toolAsks(p).length === 0 ? 'Briefy answers no question of a worker here' : refusalOf(o, started.get(text(p['itemId'])))), yes: (p) => ({ answers: Object.fromEntries(toolAsks(p).map((id) => [id, { answers: [ALLOW] }])) }), no: null },
};

/** The answer to one ask; a refusal is logged with its reason, which the model is not told. */
const answerOf = (a: Asked, method: string): Reply => {
  const ask = ASKS[method];
  const why = ask === undefined ? 'Briefy answers nothing else here' : ask.why(a);
  if (ask !== undefined && why === null) return ask.yes(a.p);
  log(`native ask refused ${JSON.stringify({ method, threadId: text(a.p['threadId']), itemId: text(a.p['itemId']), why })}`);
  return ask?.no ?? null;
};

/** Each item's calls, from its start until it ends: the ask that follows names only the item. */
const tracking = (started: Map<string, readonly HeldCall[]>) => (n: Notice): void => {
  const item = n.params['item'];
  if (!isObject(item) || typeof item['id'] !== 'string') return;
  if (n.method === 'item/completed') started.delete(item['id']);
  const calls = n.method === 'item/started' ? askedOf(item) : null;
  if (calls !== null) started.set(item['id'], calls);
};

/** The thread's asks answered while it is leased: what it returns stops answering, and its asks are refused after. */
export const nativeAsks = (server: AppServer, threadId: string, o: CallHolder, browser?: NativeBrowser): (() => void) => {
  const started = new Map<string, readonly HeldCall[]>();
  const unlisten = server.listen(threadId, tracking(started));
  const answer: Answerer = (method, p) => method === 'item/tool/call' && browser !== undefined && p['threadId'] === threadId
    ? browser.call(p) : Promise.resolve(answerOf({ o, started, p }, method));
  const unasked = server.asks(threadId, answer);
  return () => { unasked(); unlisten(); started.clear(); };
};
