// **The turns of a chat on the Codex you installed.** Its thread stays open from turn to turn, so your tool servers and
// Briefy's bridge start once: archived after each turn, they started again on every line, and one slow to start was not
// there yet when any line began. Its tools are still one turn's at a time (`tool-owner.ts`). A turn that does not end
// whole archives its thread, which unloads its servers, and so does the chat's close; the next turn takes the thread up
// again. One a killed Briefy left open is archived as the next starts (`archiveLeftOpen`), so none stays in your list.
import { err, ok, toError, type Result } from '../core/result.js';
import { cliInstallation } from './cli-bins.js';
import { releaseServer, warmServer, type AppServer } from './codex-app.js';
import { failedEvent } from './stream.js';
import { leftThreads, toolOwner, type ToolOwner } from './tool-owner.js';
import type { ChatRequest, StreamEvent } from './types.js';

type Answer = Readonly<Record<string, unknown>>;
export type Held = { readonly server: AppServer; readonly id: string; /** False or absent: open, or left so by a process that died. */ archived?: boolean };

const OWNER_CHARS = 32;

/** A dead process has already unloaded its bridge; keep the archive state so its history can still resume. */
export const installedArchive = async (server: AppServer, thread: Held): Promise<Result<Answer, string>> => {
  const archived = await server.call('thread/archive', { threadId: thread.id }); thread.archived = archived.ok; return server.alive() ? archived : ok({});
};

/** The history taken up again; a failed resume must unload its partial MCP setup before another turn retries. */
export const installedResume = async (server: AppServer, settings: Answer, gone: Held): Promise<Result<Answer, string>> => {
  const restored = gone.archived === true ? await server.call('thread/unarchive', { threadId: gone.id }) : ok({});
  if (!restored.ok) return restored;
  const resumed = await server.call('thread/resume', { threadId: gone.id, ...settings, excludeTurns: true });
  if (resumed.ok) { gone.archived = false; return resumed; }
  const archived = await installedArchive(server, gone);
  return archived.ok ? resumed : err(`${resumed.error}; could not archive the failed resume: ${archived.error}`);
};

/** The threads a killed Briefy left open in your own Codex, archived as this one starts. Codex is started for it only where
 *  one was left. One it cannot archive is let go; where it is not there, or died on it, the next start tries again. */
export const archiveLeftOpen = async (cli = cliInstallation()): Promise<void> => {
  const left = await leftThreads('codex');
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
  readonly run: (thread: T, req: ChatRequest, signal: AbortSignal) => AsyncIterable<StreamEvent>;
};
type InstalledTurns = { readonly stream: (req: ChatRequest, signal?: AbortSignal) => AsyncGenerator<StreamEvent>; readonly warm: () => void; readonly close: () => Promise<void> };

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
  const over = async ({ whole }: { readonly whole: boolean }): Promise<void> => {
    if (whole && o.held()?.server.alive() === true && await owned?.rest() === true) return;
    const archived = await unloaded();
    if (!archived.ok) { closed = true; throw new Error(archived.error); }
  };
  async function* turn(req: ChatRequest, owner: string, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    let whole = false;
    signal.throwIfAborted();
    owned ??= await toolOwner('codex', o.cwd);
    try {
      await owned.give(owner);
      signal.throwIfAborted();
      const thread = await o.open(req, owned.file);
      if (!thread.ok) { yield { type: 'error', message: `codex-thread: ${thread.error}` }; return; }
      await owned.holds(thread.value.id);
      signal.throwIfAborted();
      for await (const e of o.run(thread.value, req, signal)) { whole = e.type === 'done'; yield e; }
    } finally { await over({ whole: whole && !signal.aborted }); }
  }
  async function* stream(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
    const owner = o.owner();
    if (!canStart(owner)) { yield { type: 'error', message: 'codex-thread: needs an idle, open provider and this turn’s tool-owner capability' }; return; }
    const done = Promise.withResolvers<undefined>(), stop = new AbortController();
    running = { stop, finished: done.promise };
    try { yield* turn(req, owner, signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal])); }
    catch (cause) { yield failedEvent(`codex-thread: ${toError(cause).message}`, cause); }
    finally { running = null; done.resolve(undefined); }
  }
  return {
    stream,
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
