// One native thread and executor lease. Unsubscribe acknowledges removal; thread/closed proves teardown finished.
import { err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { AppServer } from '../providers/codex-app.js';
import type { NativeSession } from '../providers/native-session.js';
import { nativeHalt } from '../providers/native-control.js';
import { untrusted } from '../providers/codex-sealed.js';
import { asksElsewhere, commandsUnasked, imposedOn, nativeUnder, type Table } from '../providers/codex-imposed.js';
import { entriesHidden, namedAbove, serversFor, type ThreadServers } from '../providers/codex-servers.js';
import { limitGiven } from '../providers/context-size.js';
import { contextForCodex } from './context-servers.js';
import { WORKER_WEB_SEARCH } from './codex-exec.js';
import { skillsSaid } from './native-skills.js';
import { openAnswered, openUnder } from './native-open.js';
import { nativeSlot, type NativeSlot } from './native-slot.js';
import { executorAuthorityRefusal } from './native-executor.js';
import { nativeAsks, type Refusal } from './native-asks.js';
import { nativeBrowser, type NativeBrowser } from './native-browser.js';
import type { SpawnOptions } from './adapter.js';

/** `unasked` stops answering the thread's asks (`native-asks.ts`): after it, every ask of the thread is refused.
 *  `takeRefusal` gives why a call was refused, once, by its item. `said`: what the computer's own Codex settings change
 *  of the thread. `hidden`: Codex's words without the credentials of its tool servers. */
export type NativeLease = { readonly server: AppServer; readonly slot: NativeSlot; readonly id: string; readonly unasked: () => void; readonly takeRefusal: (item: string) => Refusal | undefined; readonly browser?: NativeBrowser | undefined; readonly said: readonly string[]; readonly hidden: (said: string) => string };
const CLOSE_MS = 10000;
export const nativeIdOf = (value: unknown): string | null => isObject(value) && typeof value['id'] === 'string' ? value['id'] : null;

/** Turn cancellation and thread retirement both wait for a confirmed end, with no timer left after it. */
export const drainNative = async (ended: Promise<void>): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([ended.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(false); }, CLOSE_MS); })]); }
  finally { clearTimeout(timer); }
};

/** What a new thread alone is given: one taken up again keeps its instructions and its tools. */
const toldOnce = async (o: SpawnOptions, browser: NativeBrowser | undefined): Promise<Readonly<Record<string, unknown>>> => {
  const skills = await skillsSaid(o.packs ?? [], { reads: o.jail.rules.reads });
  return { ...(skills === '' ? {} : { developerInstructions: skills }), ...(browser === undefined ? {} : { dynamicTools: browser.declarations }) };
};

/** How a refusal of one sender's work opens: the sign-in itself serves every other task. */
export const NOT_FOR_SENDER = 'Codex on Briefy’s own sign-in does not run this task.';

type Under = { readonly servers: ThreadServers['servers']; /** Whether a setting above the thread's names the server: it is the computer's then. */ readonly computers: (name: string) => boolean; readonly config: Table; readonly said: readonly string[]; readonly hidden: (said: string) => string };
/** The thread's part of the settings this computer sets for Codex. Its tool servers run in the worker's own environment, or
 *  beside Codex where the worker has no sandbox and each call goes to the permission gate. One that can neither run so nor be
 *  off runs for the user's own work alone. */
const underSettings = async (o: SpawnOptions, { server }: NativeSession): Promise<Result<Under, string>> => {
  const read = await imposedOn(server, o.cwd);
  if (!read.ok) return err(`Codex did not say which settings it runs under: ${read.error}`);
  const { servers, said, kept } = o.asYou === undefined ? serversFor(read.value, { inside: o.cwd }) : serversFor(read.value, 'asking', asksElsewhere(read.value));
  if (kept.length > 0 && o.typedHere?.() !== true) return err(`${NOT_FOR_SENDER} ${kept.join('. ')}. Install Codex so that the task can run there, or type its line at this machine.`);
  const unopened = o.asYou === undefined ? null : await openUnder(read.value, o.repo ?? o.cwd);
  if (unopened !== null) return unopened;
  const [under, unasked] = await Promise.all([nativeUnder(server, o.cwd, read.value), commandsUnasked(read.value)]);
  return ok({ servers, hidden: entriesHidden(read.value), computers: (name) => namedAbove(read.value, name), config: under.config, said: [...(unasked === null ? [] : [`your never-rules and the guard on this checkout’s branch are not applied to every command here: ${unasked}`]), ...said, ...kept, ...under.said] });
};

/** The home of the executor's own config is no command's: each has the one its terminal names, or none. */
const openCommands = ({ asYou, terminal }: SpawnOptions): Readonly<Record<string, unknown>> => {
  const own = terminal?.variables()['CODEX_HOME'];
  return asYou === undefined ? {} : { shell_environment_policy: own === undefined ? { exclude: ['CODEX_HOME'] } : { set: { CODEX_HOME: own } } };
};

type Leased = { readonly lease: NativeLease; /** What Codex said of the thread as it opened. */ readonly answer: Table };
const leased = async (o: SpawnOptions, sessionId: string | null, session: NativeSession): Promise<Result<Leased, string>> => {
  const under = await underSettings(o, session);
  if (!under.ok) return under;
  const slot = await nativeSlot(o, session);
  if (!slot.ok) return slot;
  const { server } = session;
  const browser = nativeBrowser(o, () => slot.value.alive() && server.alive());
  // Every action asks (`untrusted`), a context server's tools too (`prompt`), and Briefy answers each (`native-asks.ts`).
  const { environmentId: environment_id } = slot.value.environment;
  const mcp = Object.fromEntries(Object.entries(contextForCodex(o.context ?? [])).filter(([name]) => !under.value.computers(name)).map(([name, config]) => [name, { ...config, ...('command' in config ? { cwd: o.cwd } : {}), required: true, environment_id, default_tools_approval_mode: 'prompt' }]));
  // One that is off is given no place: Codex checks it as it does one that runs.
  const servers = Object.fromEntries(Object.entries(under.value.servers).map(([name, config]) => [name, o.asYou !== undefined || config['enabled'] === false ? config : { ...config, environment_id }]));
  const settings = { cwd: o.cwd, approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'danger-full-access', ...(o.model === undefined ? {} : { model: o.model }), config: { ...under.value.config, ...limitGiven(), web_search: WORKER_WEB_SEARCH, project_doc_max_bytes: 0, mcp_servers: { ...servers, ...mcp }, projects: untrusted(o.cwd), ...openCommands(o) } };
  const opened = sessionId === null
    ? await server.call('thread/start', { ...settings, allowProviderModelFallback: false, environments: [slot.value.environment], ...(await toldOnce(o, browser)) })
    : await server.call('thread/resume', { ...settings, threadId: sessionId, excludeTurns: true });
  const answer = opened.ok ? opened.value : {}, id = nativeIdOf(answer['thread']);
  if (id === null) {
    await slot.value.close('thread-open-failed');
    const refusal = executorAuthorityRefusal(await slot.value.gone);
    return err(refusal ?? (opened.ok ? 'Codex opened no worker thread. Restart Briefy and retry.' : opened.error));
  }
  // Answered from here, before any turn starts: a thread with no answer has every ask refused (`codex-app.ts`).
  return ok({ answer, lease: { server, slot: slot.value, id, ...nativeAsks(server, id, o, browser), browser, said: under.value.said, hidden: under.value.hidden } });
};

export const openNativeLease = async (o: SpawnOptions, sessionId: string | null, session: NativeSession): Promise<Result<NativeLease, string>> => {
  const opened = await leased(o, sessionId, session);
  if (!opened.ok) return opened;
  const { lease, answer } = opened.value, unopened = o.asYou === undefined ? null : openAnswered(answer);
  if (unopened === null) return ok(lease);
  const left = await retireNativeLease(lease);
  return left.ok ? unopened : left;
};

/** Keep exec-server and MCP pipes alive until native shutdown finishes, before releasing the environment slot. */
export const retireNativeLease = async (lease: NativeLease): Promise<Result<void, string>> => {
  let ended: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => { ended = resolve; });
  const off = lease.server.watch((notice) => {
    if (notice.method === 'thread/closed' && notice.params['threadId'] === lease.id) ended();
  });
  try {
    const reply = await lease.server.call('thread/unsubscribe', { threadId: lease.id });
    if (!reply.ok) return reply;
    if (reply.value['status'] === 'notLoaded') return ok(undefined);
    const drained = await drainNative(closed);
    if (!drained) await nativeHalt('Briefy’s native Codex thread did not finish closing. Its private owner is being stopped and new native turns are held. Restart Briefy, then resume the saved task.');
    return drained ? ok(undefined) : err('Briefy’s native Codex thread did not finish closing. Restart Briefy, then resume this task; its saved thread and login choice are unchanged.');
  } finally { off(); lease.unasked(); await lease.slot.close('lease-retired'); }
};
