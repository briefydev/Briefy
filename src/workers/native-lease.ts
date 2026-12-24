// One native thread and executor lease. Unsubscribe acknowledges removal; thread/closed proves teardown finished.
import { err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { AppServer } from '../providers/codex-app.js';
import type { NativeSession } from '../providers/native-session.js';
import { nativeHalt } from '../providers/native-control.js';
import { untrusted } from '../providers/codex-sealed.js';
import { contextForCodex } from './context-servers.js';
import { WORKER_WEB_SEARCH } from './codex.js';
import { skillsSaid } from './native-skills.js';
import { nativeSlot, type NativeSlot } from './native-slot.js';
import { executorAuthorityRefusal } from './native-executor.js';
import { nativeAsks, type Refusal } from './native-asks.js';
import { nativeBrowser, type NativeBrowser } from './native-browser.js';
import type { SpawnOptions } from './adapter.js';

/** `unasked` stops answering the thread's asks (`native-asks.ts`): after it, every ask of the thread is refused.
 *  `takeRefusal` gives why a call was refused, once, by its item. */
export type NativeLease = { readonly server: AppServer; readonly slot: NativeSlot; readonly id: string; readonly unasked: () => void; readonly takeRefusal: (item: string) => Refusal | undefined; readonly browser?: NativeBrowser | undefined };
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

export const openNativeLease = async (o: SpawnOptions, sessionId: string | null, session: NativeSession): Promise<Result<NativeLease, string>> => {
  const slot = await nativeSlot(o, session);
  if (!slot.ok) return slot;
  const { server } = session;
  const browser = nativeBrowser(o, () => slot.value.alive() && server.alive());
  // Every action asks (`untrusted`), a context server's tools too (`prompt`), and Briefy answers each (`native-asks.ts`).
  const mcp = Object.fromEntries(Object.entries(contextForCodex(o.context ?? [])).map(([name, config]) => [name, { ...config, ...('command' in config ? { cwd: o.cwd } : {}), required: true, environment_id: slot.value.environment.environmentId, default_tools_approval_mode: 'prompt' }]));
  const settings = { cwd: o.cwd, approvalPolicy: 'untrusted', sandbox: 'danger-full-access', ...(o.model === undefined ? {} : { model: o.model }), config: { web_search: WORKER_WEB_SEARCH, project_doc_max_bytes: 0, mcp_servers: mcp, projects: untrusted(o.cwd) } };
  const opened = sessionId === null
    ? await server.call('thread/start', { ...settings, allowProviderModelFallback: false, environments: [slot.value.environment], ...(await toldOnce(o, browser)) })
    : await server.call('thread/resume', { ...settings, threadId: sessionId, excludeTurns: true });
  const id = opened.ok ? nativeIdOf(opened.value['thread']) : null;
  if (id === null) {
    await slot.value.close('thread-open-failed');
    const refusal = executorAuthorityRefusal(await slot.value.gone);
    return err(refusal ?? (opened.ok ? 'Codex opened no worker thread. Restart Briefy and retry.' : opened.error));
  }
  // Answered from here, before any turn starts: a thread with no answer has every ask refused (`codex-app.ts`).
  return ok({ server, slot: slot.value, id, ...nativeAsks(server, id, o, browser), browser });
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
