// The codex CLI as one warm process (task row 81): `codex app-server`, its JSON-RPC on stdio, and one process for
// every thread Briefy opens on that binary and process config — the front's for as long as the front runs, a sealed
// aside's on its own, for its one call (S147: the model catalog is the process's, never a thread's).
// `codex exec`, which the front ran on before, is a process a turn that sends its answer only whole: on the owner's
// front the first word came at 8.7 s, 19.8 s and 19.1 s, about a second before each turn ended, and every turn stayed
// open 1–2 s longer while the CLI exited and its log was read. Measured on this one (CLI 0.160, 2026-10-07): a warm
// thread's first word in 1.5–1.7 s, its words as they are written, each tool call the moment it starts, the turn over
// as its last word lands, and 82 MB for the process at rest.
//
// The process asks things of its client too (an approval, a question for the person). The chat's own thread runs its
// own tools behind Briefy's dial (task row 99): each approval goes to the thread that asked (`asks`), and it answers.
// Anything nobody here answers is refused at once, never left unanswered — a request nobody answers is a turn that
// never ends.
import { AGENT_NAME } from './chatgpt-signin.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { err, ok, type Result } from '../core/result.js';
import { built } from '../core/build-info.js';
import { isObject, recordOf } from '../core/schema.js';
import { codexOnToken, configFlags } from '../workers/openai-plan.js';
import type { Jail } from '../workers/jail.js';

/** A notification about one thread, as the server sent it; `gone` is this module's own, when the process went. */
export type Notice = { readonly method: string; readonly params: Readonly<Record<string, unknown>> };
export const GONE = 'process/gone';

export type AppServer = {
  /** One request and its answer, or why there is none: the server's own error, or the process gone. */
  readonly call: (method: string, params: unknown) => Promise<Result<Readonly<Record<string, unknown>>, string>>;
  /** Every notification about `threadId`, until the function it returns is called. */
  readonly listen: (threadId: string, on: (n: Notice) => void) => () => void;
  /** Who answers the requests the server makes about `threadId` (task row 99): an answer, or null to refuse it — until
   *  the function it returns is called. Null: those about any thread nobody else answers for, a sub-agent's among them. */
  readonly asks: (threadId: string | null, on: Answerer) => () => void;
  /** Whether the process is still there: a thread on one that went is opened again on the next. */
  readonly alive: () => boolean;
  /** Account-wide notices have no thread id; native usage observers must hear them too. */
  readonly watch: (on: (n: Notice) => void) => () => void;
};

/** The same RPC router serves stdio and the private native owner's socket. */
export type CodexWire = {
  readonly send: (message: unknown) => void;
  readonly receive: (line: (raw: string) => void, gone: (why: string) => void) => void;
};

/** How long the handshake may take before the binary is given up on: its own boot is ~1 s (0.160). */
const START_S = 20;
/** How long a process may take to end once it is told that no more comes. */
const END_S = 5;
const MS_PER_S = 1000;
/** JSON-RPC's "method not found", for every request the server makes of us. */
const NOT_FOUND = -32601;
/** What a process that died is described by: its last words on stderr, cut to a line. */
const TAIL_CHARS = 300;

/** One entry a binary and its process config, its own identity: a process that stops forgets its entry, never a newer one's. */
type Entry = { promise: Promise<Result<AppServer, string>>; readonly owners: Set<object>; server?: AppServer; stop?: () => void };
const servers = new Map<string, Entry>();
/** Every process this daemon started: none outlives it. */
const children = new Set<ChildProcessWithoutNullStreams>();
let hooked = false;
const hookExit = (): void => {
  if (hooked) return;
  hooked = true;
  process.once('exit', () => {
    for (const child of children) child.kill();
  });
};

/** The last line a process wrote on stderr, which is what it says when it fails to start. */
const lastLine = (text: string): string => (text.trim().split('\n').at(-1) ?? '').slice(-TAIL_CHARS);

type Settle = (r: Result<Readonly<Record<string, unknown>>, string>) => void;
/** A request the server made, answered: the result to send back, or null where it is refused. */
export type Answerer = (method: string, params: Readonly<Record<string, unknown>>) => Promise<Readonly<Record<string, unknown>> | null>;
type Message = Readonly<Record<string, unknown>>;

/** A response's words: the result, or the server's own reason for refusing. */
const answerOf = (m: Message): Result<Readonly<Record<string, unknown>>, string> => {
  const refused = m['error'];
  if (!isObject(refused)) return ok(isObject(m['result']) ? m['result'] : {});
  const said = refused['message'];
  return err(typeof said === 'string' ? said : 'codex app-server refused it');
};

/** The process and its two directions: requests out with their answers back, notifications routed by thread. */
export const connectCodex = (wire: CodexWire, onGone: () => void, requestMs?: number): AppServer => {
  const pending = new Map<number, Settle>();
  const listeners = new Map<string, Set<(n: Notice) => void>>();
  const answerers = new Map<string | null, Answerer>();
  const watchers = new Set<(n: Notice) => void>();
  let gone: string | null = null;
  let next = 0;
  const write = (message: unknown): void => {
    if (gone !== null) return;
    try { wire.send(message); }
    catch { end('Codex control transport closed. Retry the same task or chat turn; the login choice has not changed.'); }
  };
  const end = (why: string): void => {
    if (gone !== null) return;
    gone = why;
    onGone();
    for (const settle of pending.values()) settle(err(why));
    pending.clear();
    const notice = { method: GONE, params: { reason: why } };
    for (const set of listeners.values()) for (const on of set) on(notice);
    for (const on of watchers) on(notice);
    listeners.clear(); watchers.clear(); answerers.clear();
  };
  /** A response, matched to the request it answers. */
  const answered = (id: unknown, m: Message): void => {
    const settle = typeof id === 'number' ? pending.get(id) : undefined;
    if (settle === undefined) return;
    pending.delete(Number(id));
    settle(answerOf(m));
  };
  /** A notification, to whoever listens for its thread. */
  const told = (method: string, m: Message): void => {
    const params = isObject(m['params']) ? m['params'] : {};
    const thread = params['threadId'];
    if (typeof thread === 'string') for (const on of listeners.get(thread) ?? []) on({ method, params });
    for (const on of watchers) on({ method, params });
  };
  /** A request, put to whoever answers for its thread; refused where nobody does, or where they refuse it. */
  const asked = async (id: unknown, method: string, m: Message): Promise<void> => {
    const params = isObject(m['params']) ? m['params'] : {};
    const thread = params['threadId'];
    const on = typeof thread === 'string' ? answerers.get(thread) ?? answerers.get(null) : undefined;
    const result = on === undefined ? null : await on(method, params).catch(() => null);
    write(result === null ? { id, error: { code: NOT_FOUND, message: `Briefy answers no ${method} on this thread` } } : { id, result });
  };
  wire.receive((line) => {
    const m = recordOf(line);
    if (!isObject(m)) return;
    const { id, method } = m;
    if (typeof method !== 'string') answered(id, m);
    else if (id === undefined) told(method, m);
    else void asked(id, method, m);
  }, end);
  return {
    call: (method, params) =>
      new Promise((resolve) => {
        if (gone !== null) {
          resolve(err(gone));
          return;
        }
        next += 1;
        const timer = requestMs === undefined ? undefined : setTimeout(() => { end('Codex control request stalled. Restart Briefy, then retry the same task or chat turn.'); }, requestMs);
        pending.set(next, (answer) => { clearTimeout(timer); resolve(answer); });
        write({ id: next, method, params });
      }),
    listen: (threadId, on) => {
      const set = listeners.get(threadId) ?? new Set();
      set.add(on);
      listeners.set(threadId, set);
      return () => {
        set.delete(on);
        if (set.size === 0) listeners.delete(threadId);
      };
    },
    asks: (threadId, on) => {
      answerers.set(threadId, on);
      return () => {
        if (answerers.get(threadId) === on) answerers.delete(threadId);
      };
    },
    alive: () => gone === null,
    watch: (on) => {
      watchers.add(on);
      return () => { watchers.delete(on); };
    },
  };
};

/** The existing stdio process, with errors described once before they reach the common router. */
const stdioWire = (child: ChildProcessWithoutNullStreams): CodexWire => ({
  send: (message) => { child.stdin.write(`${JSON.stringify(message)}\n`); },
  receive: (line, gone) => {
    let stderr = '';
    createInterface({ input: child.stdout }).on('line', line);
    child.stdin.on('error', () => undefined);
    child.stderr.on('data', (chunk: Buffer) => { stderr = lastLine(`${stderr}\n${chunk.toString('utf8')}`); });
    child.on('error', (e) => { gone(`codex app-server: ${e.message}`); });
    child.on('exit', (code, signal) => {
      children.delete(child);
      gone(`codex app-server stopped (${signal ?? String(code)})${stderr === '' ? '' : `: ${stderr}`}`);
    });
  },
});

/** **A process of its own**, the chat's in Briefy's sandbox (`codex-jail.ts`): the jail it starts in, the environment it is
 *  given in place of the daemon's, a key no other thread shares, who its login is counted for (the chat, where none is named), and its `program` by the path the disk has: a
 *  link to it can lie where the jail hides (`~/.codex/packages/standalone/current`). */
export type Confined = { readonly key: string; readonly who?: string; readonly jail: Pick<Jail, 'wrap'>; readonly env: Readonly<Record<string, string>>; readonly program: string; /** Settings it is given as they are written, after its others. */ readonly held?: readonly string[] };
/** `ends`: released, it is told that no more comes and ends by itself; it is stopped only where it does not in time.
 *  `person`: who starts it puts to a person what Codex lets no other answer; without it such a command is refused by Codex. */
type Start = { readonly ends?: true; readonly ownLogin?: true; readonly person?: true; readonly confined?: Confined; readonly onStart: (stop: () => void) => void };

/** The process's command and environment: in its jail where it is confined, else as the daemon runs. */
const launchOf = (bin: string, args: readonly string[], o: Start, login: Readonly<Record<string, string>>): { readonly file: string; readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv } => {
  if (o.confined === undefined) return { file: bin, args, env: { ...process.env, ...login } };
  const jailed = o.confined.jail.wrap(o.confined.program, args);
  return { file: jailed.file, args: jailed.args, env: { ...o.confined.env, ...login } };
};

/** Its answer, or that it gave none in this many seconds. */
export const inTime = async <T>(seconds: number, answer: Promise<Result<T, string>>): Promise<Result<T, string>> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Result<never, string>>((resolve) => {
    timer = setTimeout(() => { resolve(err(`codex app-server did not answer in ${String(seconds)} s`)); }, seconds * MS_PER_S);
  });
  const first = await Promise.race([answer, late]);
  clearTimeout(timer);
  return first;
};

/** A process up and through its handshake, or why it is not. `onGone` is told once, when it stops. */
const started = async (bin: string, config: Readonly<Record<string, unknown>>, onGone: () => void, o: Start): Promise<Result<AppServer, string>> => {
  const ownLogin = o.ownLogin === true;
  hookExit();
  // On a token Briefy holds (task row 106, `openai-plan.ts`): OpenAI's own provider setup for app-server, the placeholder in
  // its environment and Briefy's plan or your key in the daemon's forwarder — Codex's own `auth.json` never read.
  const login = ownLogin ? { config: {}, env: {}, forget: () => undefined } : codexOnToken(o.confined?.who ?? 'your chat');
  const run = launchOf(bin, ['app-server', ...configFlags(login.config), ...configFlags(config), ...(o.confined?.held ?? []).flatMap((line) => ['-c', line])], o, login.env);
  const child = spawn(run.file, [...run.args], { stdio: ['pipe', 'pipe', 'pipe'], env: run.env });
  o.onStart(() => {
    if (o.ends !== true) { child.kill(); return; }
    child.stdin.end();
    setTimeout(() => { child.kill(); }, END_S * MS_PER_S).unref();
  });
  children.add(child);
  const server = connectCodex(stdioWire(child), () => {
    login.forget();
    onGone();
  });
  const hello = await inTime(START_S, server.call('initialize', { clientInfo: { name: AGENT_NAME, title: AGENT_NAME, version: built.version ?? 'source' }, capabilities: { experimentalApi: true, ...(o.person === true ? { requiredHumanApproval: true } : {}) } }));
  if (!hello.ok) {
    child.kill();
    return hello;
  }
  child.stdin.write(`${JSON.stringify({ method: 'initialized' })}\n`);
  return ok(server);
};

/** The warm process for this binary, started with `config` on its command line: started on first use, shared after
 *  by every thread on the same binary and config, started again once it has gone. */
export const warmServer = (bin: string, config: Readonly<Record<string, unknown>> = {}, o: { readonly ends?: true; readonly ownLogin?: true; readonly person?: true; readonly owner?: object; readonly confined?: Confined; /** Its own process, shared by those that ask for this name. */ readonly name?: string } = {}): Promise<Result<AppServer, string>> => {
  const plain = Object.keys(config).length === 0 ? bin : `${bin} ${configFlags(config).join(' ')}`, named = o.name === undefined ? plain : `${o.name} ${plain}`;
  const identity = o.confined === undefined ? named : `${o.confined.key} ${named}`;
  const key = o.ownLogin === true ? `own-login ${identity}` : identity;
  const kept = servers.get(key);
  if (kept !== undefined) {
    if (o.owner !== undefined) kept.owners.add(o.owner);
    return kept.promise;
  }
  const entry: Entry = { promise: Promise.resolve(err('starting')), owners: new Set(o.owner === undefined ? [] : [o.owner]) };
  const forget = (): void => {
    if (servers.get(key) === entry) servers.delete(key);
  };
  entry.promise = started(bin, config, forget, { ...o, onStart: (stop) => { entry.stop = stop; } });
  servers.set(key, entry);
  void entry.promise.then((r) => {
    if (r.ok) entry.server = r.value;
    else forget();
  });
  return entry.promise;
};

/** Explicit own-login fronts share a process only while at least one still owns it. Legacy servers are untouched. */
export const releaseServer = (owner: object): void => {
  for (const [key, entry] of servers) {
    if (!entry.owners.delete(owner) || entry.owners.size !== 0) continue;
    servers.delete(key);
    entry.stop?.();
  }
};

/** How long a process may leave a small question unanswered while a stopped turn waits for it. */
const SILENT_S = 10;
/** Ends the process where it answers nothing and the stopped turn is not `over`: every request it was sent ends with it.
 *  One that answers serves other threads too, and is left to them. */
export const endSilent = async (server: AppServer, over: Promise<void>): Promise<void> => {
  const answered = server.call('config/read', {}).then(() => ok(undefined));
  if ((await inTime(SILENT_S, Promise.race([answered, over.then(() => ok(undefined))]))).ok) return;
  for (const entry of servers.values()) if (entry.server === server) entry.stop?.();
};
