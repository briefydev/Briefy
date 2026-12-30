// **The turns of a chat on the Codex you installed.** Its thread stays open from turn to turn, so your tool servers and
// Briefy's bridge start once: archived after each turn, they started again on every line, and one slow to start was not
// there yet when any line began. Its tools are still one turn's at a time (`tool-owner.ts`). A stopped or failed turn
// leaves it open too, since archiving ends every command the agent left running in it. A turn that was not heard to end
// archives its thread, which stops what still runs in it, and so does the chat's close; the next turn takes it up again.
// One a killed Briefy left open is archived as the next starts (`archiveLeftOpen`), so none stays in your list.
import { randomUUID } from 'node:crypto';
import { onAbort } from '../core/abort.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { cliInstallation } from './cli-bins.js';
import { endSilent, releaseServer, warmServer, type AppServer } from './codex-app.js';
import { configLayers } from './codex-imposed.js';
import { picturesBilled } from './codex-pictures.js';
import { failedEvent } from './stream.js';
import { leftThreads, toolOwner, type ToolOwner } from './tool-owner.js';
import type { ChatRequest, StreamEvent } from './types.js';

type Answer = Readonly<Record<string, unknown>>;
export type Held = {
  readonly server: AppServer; readonly id: string;
  /** False or absent: open, or left so by a process that died. */
  archived?: boolean;
  /** False while a turn of it, or of a sub-agent it started, may still run. */
  idle?: boolean;
  /** Changed settings wait for a command left running in it (`busyThread`), and whether the chat has said so; or why they
   *  could not wait, and ended that command. */
  settingsWait?: 'unsaid' | 'said' | { readonly ended: string } | undefined;
};

/** The name reserved for one thread's bridge, which no server of yours has. */
export const bridgeName = (): string => `briefy_${randomUUID().replaceAll('-', '')}`;

const OWNER_CHARS = 32;
const UNREADY = 'needs an idle, open provider and this turn’s tool-owner capability';

/** The thread, where it is open on the live process. */
export const loadedOn = <T extends Held>(kept: T | null, connection: AppServer | null): T | null =>
  kept?.server.alive() === true && kept.archived !== true && (connection === null || kept.server === connection) ? kept : null;

/** Whether a command the agent left running still runs in it. A Codex that cannot say has none, as far as Briefy knows. */
const leftRunning = async (thread: Held): Promise<boolean> => {
  const listed = await thread.server.call('thread/backgroundTerminals/list', { threadId: thread.id });
  return listed.ok && Array.isArray(listed.value['data']) && listed.value['data'].length > 0;
};

/** The open thread while a command left running is in it: changed settings wait for that one's end, as in Codex's own
 *  terminal, which reads them as it starts. Not a changed way, which says whose tools a turn has, and not a login on which
 *  each picture is billed: `given` is what the thread would open on now. */
export const busyThread = async <T extends Held & { readonly way: unknown; readonly settings: Answer }>(kept: T | null, connection: AppServer | null, { way, given }: { readonly way: T['way']; readonly given: { readonly base: Answer } | null }): Promise<T | null> => {
  const open = loadedOn(kept, connection);
  if (open?.way !== way || !(await leftRunning(open))) return null;
  const billed = given === null ? null : await picturesBilled(open.server, open.settings, given.base);
  if (billed !== null) { open.settingsWait = { ended: billed }; return null; }
  open.settingsWait ??= 'unsaid';
  return open;
};
/** That changed settings wait, or could not, said once for each open thread. */
export const waitTold = (thread: Held): readonly string[] => {
  if (typeof thread.settingsWait === 'object') {
    const { ended } = thread.settingsWait;
    thread.settingsWait = undefined;
    return [`${ended}. This chat opened its thread again without pictures, which ended the command the agent left running.`];
  }
  if (thread.settingsWait !== 'unsaid') return [];
  thread.settingsWait = 'said';
  return ['Codex’s settings changed. This chat takes them once the command the agent left running has ended, or with /clear.'];
};

/** A dead process has already unloaded its bridge; keep the archive state so its history can still resume. */
export const installedArchive = async (server: AppServer, thread: Held): Promise<Result<Answer, string>> => {
  const archived = await server.call('thread/archive', { threadId: thread.id }); thread.archived = archived.ok; return server.alive() ? archived : ok({});
};

/** The history taken up again; a failed resume must unload its partial MCP setup before another turn retries. */
export const installedResume = async (server: AppServer, settings: Answer, gone: Held): Promise<Result<Answer, string>> => {
  const restored = gone.archived === true ? await server.call('thread/unarchive', { threadId: gone.id }) : ok({});
  if (!restored.ok) return restored;
  gone.archived = false;
  const resumed = await server.call('thread/resume', { threadId: gone.id, ...settings, excludeTurns: true });
  if (resumed.ok) return resumed;
  const archived = await installedArchive(server, gone);
  return archived.ok ? resumed : err(`${resumed.error}; could not archive the failed resume: ${archived.error}`);
};

/** The threads a killed Briefy left open in your own Codex, archived as this one starts. Codex is started for it only where
 *  one was left. One it cannot archive is let go; where it is not there, or died on it, the next start tries again. One in
 *  `saved` is left to the chat that goes on in it. */
export const archiveLeftOpen = async (saved: ReadonlySet<string>, cli = cliInstallation()): Promise<void> => {
  const left = (await leftThreads('codex')).filter(({ thread }) => !saved.has(thread));
  if (left.length === 0) return;
  await cli.ready();
  const bin = cli.binary(), owner = {};
  if (bin === null) return;
  const server = await warmServer(bin, {}, { ownLogin: true, owner });
  try {
    if (!server.ok) return;
    for (const { thread, forget } of left) {
      const archived = await server.value.call('thread/archive', { threadId: thread });
      if (archived.ok || server.value.alive()) await forget();
    }
  } finally { releaseServer(owner); }
};

type Turns<T extends Held> = {
  readonly cwd: string;
  readonly owner: () => string | undefined;
  readonly connect: () => Promise<Result<AppServer, string>>;
  /** The chat's thread, ready for `req`, its bridge reading `file`. */
  readonly open: (req: ChatRequest, file: string) => Promise<Result<T, string>>;
  readonly held: () => T | null;
  /** Why it did not open, without the credentials Codex can quote. */
  readonly safe: (why: string) => string;
  readonly run: (thread: T, req: ChatRequest, signal: AbortSignal) => AsyncIterable<StreamEvent>;
};
/** A chat's thread before its turn: opened, or why Codex refused it (thrown where it can open none again); and the settings
 *  its process reads now, null where they could not be read. */
export type Ahead = { readonly ready: (prefix: string) => Promise<Result<void, string>>; readonly settings: () => Promise<unknown> };
type InstalledTurns = {
  readonly stream: (req: ChatRequest, signal?: AbortSignal) => AsyncGenerator<StreamEvent>;
  readonly warm: () => void;
  readonly ahead: Ahead;
  readonly close: () => Promise<void>;
};

/** A request that only opens the thread. */
export const opensOn = (prefix: string): ChatRequest => ({ model: '', prefix, messages: [], tools: [], maxOutputTokens: 0, effort: 'none' });
/** A thread that holds tools can be opened before its first turn, which says why where it cannot. */
export const openedAhead = ({ holds }: { readonly holds?: true }, threadFor: (req: ChatRequest) => Promise<Result<unknown, string>>): Partial<Pick<Ahead, 'ready'>> =>
  (holds !== true ? {} : { ready: async (prefix) => { const r = await threadFor(opensOn(prefix)); return r.ok ? ok(undefined) : r; } });
export const onlyOpens = (req: ChatRequest): boolean => req.messages.length === 0;

export const installedTurns = <T extends Held>(o: Turns<T>): InstalledTurns => {
  let closed = false;
  let running: { readonly stop: AbortController; readonly finished: Promise<undefined> } | null = null;
  let owned: ToolOwner | null = null;
  const canStart = (owner: string | undefined): owner is string => !closed && running === null && owner !== undefined && owner.trim().length >= OWNER_CHARS;
  const unloaded = async (): Promise<Result<unknown, string>> => {
    const thread = o.held();
    const archived = thread === null || thread.archived === true ? ok(undefined) : await installedArchive(thread.server, thread);
    await owned?.drop();
    return archived;
  };
  const over = async ({ opened }: { readonly opened: boolean }): Promise<void> => {
    const thread = o.held();
    if (opened && thread?.idle !== false && thread?.server.alive() === true && await owned?.rest() === true) return;
    const archived = await unloaded();
    if (!archived.ok) { closed = true; throw new Error(archived.error); }
  };
  /** The chat's thread open for this turn, its bridge serving `owner`. */
  const openFor = async (req: ChatRequest, owner: string, signal: AbortSignal): Promise<Result<T, string>> => {
    owned ??= await toolOwner('codex', o.cwd);
    await owned.give(owner);
    signal.throwIfAborted();
    const thread = await o.open(req, owned.file);
    if (!thread.ok) return err(o.safe(thread.error));
    await owned.holds(thread.value.id);
    return thread;
  };
  async function* turn(req: ChatRequest, owner: string, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    let opened = false;
    signal.throwIfAborted();
    const ended = Promise.withResolvers<undefined>();
    const off = onAbort(signal, () => { void o.connect().then((on) => (on.ok ? endSilent(on.value, ended.promise.then(() => undefined)) : undefined)); });
    try {
      const thread = await openFor(req, owner, signal);
      opened = thread.ok;
      if (!thread.ok) { yield { type: 'error', message: `codex-thread: ${thread.error}` }; return; }
      signal.throwIfAborted();
      yield* o.run(thread.value, req, signal);
    } finally {
      try { await over({ opened }); }
      finally { off(); ended.resolve(undefined); }
    }
  }
  const begun = (): { readonly stop: AbortController; readonly ended: () => void } => {
    const done = Promise.withResolvers<undefined>(), stop = new AbortController();
    running = { stop, finished: done.promise };
    return { stop, ended: () => { running = null; done.resolve(undefined); } };
  };
  async function* stream(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
    const owner = o.owner();
    if (!canStart(owner)) { yield { type: 'error', message: `codex-thread: ${UNREADY}` }; return; }
    const { stop, ended } = begun();
    try { yield* turn(req, owner, signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal])); }
    catch (cause) { yield failedEvent(`codex-thread: ${toError(cause).message}`, cause); }
    finally { ended(); }
  }
  /** Its bridge serves nobody until the turn itself begins. */
  const opened = async (req: ChatRequest): Promise<Result<void, string>> => {
    const owner = o.owner();
    if (!canStart(owner)) throw new Error(UNREADY);
    const { stop, ended } = begun();
    let isOpen = false;
    try {
      const thread = await openFor(req, owner, stop.signal);
      isOpen = thread.ok;
      return thread.ok ? ok(undefined) : thread;
    } finally { await over({ opened: isOpen }).finally(ended); }
  };
  const ahead: Ahead = {
    ready: async (prefix) => {
      const process = await o.connect();
      if (!process.ok) throw new Error(process.error);
      const thread = await opened(opensOn(prefix));
      // A process that ended has refused nothing: the next one may open it.
      if (!thread.ok && !process.value.alive()) throw new Error(thread.error);
      return thread;
    },
    settings: async () => {
      const process = await o.connect(), read = process.ok ? await configLayers(process.value, o.cwd) : null;
      return read?.ok === true ? read.value : null;
    },
  };
  return {
    stream, ahead,
    warm: () => { if (!closed) void o.connect(); },
    close: async () => {
      closed = true;
      running?.stop.abort();
      await running?.finished;
      await unloaded();
      const thread = o.held();
      // Not archived, its folder stays for the next Briefy to read.
      if (thread === null || thread.archived === true) await owned?.close();
    },
  };
};
