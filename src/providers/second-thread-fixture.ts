// Test-only: what `scripts/second-thread-timed.mts` measures a second Codex thread on. The pinned CLI's app-server, one
// process a thread, on a stand-in model on loopback and a home of the run's own, with no login.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { bodyOf } from '../browser/channel.js';
import { attempt, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { eventStream } from '../workers/fixture.js';
import { portOf } from '../workers/mask-fixture.js';
import { configFlags } from '../workers/openai-plan.js';
import { cliVersion, codexBinary } from './cli-bins.js';
import { connectCodex, GONE, type AppServer, type Notice } from './codex-app.js';
import { LISTS_OURS } from './codex-alone.js';

type Settings = Readonly<Record<string, unknown>>;
const HTTP = { ok: 200, notFound: 404 } as const;
const MOST_MS = 20_000;
const END_MS = 2000;
const POLL_MS = 10;
const TAIL = 2000;
/** What each answer says its thread holds: between the two limits a thread is opened and resumed on. */
const HOLDS = 50_000;
export const LIMITS = { low: 20_000, high: 150_000 } as const;

const must = <T,>(r: Result<T, string>, what: string): T => { if (!r.ok) throw new Error(`${what}: ${r.error}`); return r.value; };
const until = async (test: () => boolean): Promise<boolean> => {
  const last = performance.now() + MOST_MS;
  while (!test() && performance.now() < last) await sleep(POLL_MS);
  return test();
};

const MESSAGE = { type: 'message', id: 'm1', role: 'assistant' };
const DONE = { ...MESSAGE, status: 'completed', content: [{ type: 'output_text', text: 'done' }] };
const ANSWER = [
  { type: 'response.created', response: { id: 'r' } },
  { type: 'response.output_item.added', output_index: 0, item: { ...MESSAGE, status: 'in_progress', content: [] } },
  { type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: 'done' },
  { type: 'response.output_item.done', output_index: 0, item: DONE },
  { type: 'response.completed', response: { id: 'r', output: [DONE], usage: { input_tokens: HOLDS - 1, output_tokens: 1, total_tokens: HOLDS, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
];
/** The model stood in: one word to every request, at once. */
const standInModel = async (): Promise<string> => {
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    await bodyOf(req, Number.MAX_SAFE_INTEGER);
    if (req.method === 'POST' && req.url?.endsWith('/responses') === true) res.writeHead(HTTP.ok, { 'content-type': 'text/event-stream' }).end(eventStream(ANSWER).body);
    else res.writeHead(HTTP.notFound).end();
  };
  const port = await portOf(createServer((req, res) => { answer(req, res).catch(() => { res.destroy(); }); }));
  return `http://127.0.0.1:${String(port)}`;
};

/** A user's tool server: stdio, one tool. Given a port it listens there first, and ends where another holds it. */
const TOOL_SERVER = `import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
const port = Number(process.argv[2] ?? 0);
const answers = {
  initialize: (p) => ({ protocolVersion: p.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tiny', version: '1.0.0' } }),
  'tools/list': () => ({ tools: [{ name: 'note', description: 'Keeps a note', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] }),
  ping: () => ({}),
};
const serve = () => {
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line), answer = answers[method];
    if (id === undefined || method === undefined) return;
    const said = answer === undefined ? { error: { code: -32601, message: 'Method not found' } } : { result: answer(params) };
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...said }) + '\\n');
  }).on('close', () => process.exit(0));
};
if (port === 0) serve();
else createServer().once('error', (e) => { console.error('port ' + port + ' is taken: ' + e.code); process.exit(1); }).listen(port, '127.0.0.1', serve);
`;

/** Programs of one lane's own: a copy shares no page with another lane's, so each lane's PSS is its own. */
export type Place = { readonly codex: string; readonly node: string };
export type Tools = 'none' | 'two' | 'once';
const freePort = async (): Promise<number> => {
  const held = createServer(), port = await portOf(held);
  await new Promise((closed) => held.close(closed));
  return port;
};
/** The user's servers of one set of threads, the same for each of its processes. */
export const serversFor = async (tools: Tools, { node }: Place, root: string): Promise<Settings> => {
  if (tools === 'none') return {};
  const script = join(root, 'server.mjs');
  return { notes: { command: node, args: [script] }, other: { command: node, args: tools === 'once' ? [script, String(await freePort())] : [script] } };
};

const children = new Set<ChildProcessWithoutNullStreams>();
/** Nothing this run started outlives it. */
export const stopAll = (): void => { for (const child of children) child.kill('SIGKILL'); };
const ended = async (child: ChildProcessWithoutNullStreams): Promise<void> => {
  const gone = (): boolean => child.exitCode !== null || child.signalCode !== null;
  if (!gone()) { child.stdin.end(); child.kill(); }
  const last = performance.now() + END_MS;
  while (!gone() && performance.now() < last) await sleep(POLL_MS);
  if (!gone()) child.kill('SIGKILL');
  children.delete(child);
};

/** The chat's settings for a thread, without Briefy's own bridge; nothing of it asks or is sandboxed. */
const threadOn = (root: string, config: Settings): Settings => ({
  cwd: join(root, 'work'), sandbox: 'danger-full-access', approvalPolicy: 'never', developerInstructions: 'You answer in short.',
  config: { ...LISTS_OURS, web_search: 'disabled', project_doc_max_bytes: 0, ...config },
});

export type Said = { readonly first: number | null; readonly why: string };
/** One line: when its first word came, and why its turn did not end whole, or ''. */
const say = async (server: AppServer, threadId: string, text: string): Promise<Said> => {
  const from = performance.now(), over = Promise.withResolvers<string>();
  let first: number | null = null;
  const off = server.listen(threadId, ({ method, params }) => {
    if (method === 'item/agentMessage/delta') first ??= performance.now() - from;
    if (method === GONE) over.resolve(`the process went: ${String(params['reason'])}`);
    const turn = method === 'turn/completed' && isObject(params['turn']) ? params['turn'] : null;
    if (turn !== null) over.resolve(turn['status'] === 'completed' ? '' : `the turn ended as ${JSON.stringify(turn['error'] ?? turn['status'])}`);
  });
  const clock = new AbortController();
  try {
    const started = await server.call('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }], summary: 'none' });
    if (!started.ok) return { first, why: `the line was refused: ${started.error}` };
    const why = await Promise.race([over.promise, sleep(MOST_MS, `no end of the turn in ${String(MOST_MS)} ms`, { signal: clock.signal }).catch(() => '')]);
    return { first, why };
  } finally { off(); clock.abort(); }
};

export type Peer = {
  readonly pid: number;
  /** From the process's start to its thread open. */
  readonly openMs: number;
  readonly say: (text: string) => Promise<Said>;
  /** Once each of the user's servers has started or failed; false where one said neither. */
  readonly settled: () => Promise<boolean>;
  /** What Codex said of the servers that did not start, and on its error output. */
  readonly complaints: () => readonly string[];
  readonly close: () => Promise<void>;
};
type Process = { readonly server: AppServer; readonly child: ChildProcessWithoutNullStreams; readonly notices: Notice[]; readonly errors: () => string };

const processOn = async (place: Place, servers: Settings): Promise<Process> => {
  const child = spawn(place.codex, ['app-server', ...configFlags({ mcp_servers: servers })], { stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  let errors = '';
  child.stdin.on('error', () => undefined);
  child.stderr.on('data', (chunk: Buffer) => { errors = `${errors}${chunk.toString('utf8')}`.slice(-TAIL); });
  const server = connectCodex({
    send: (message) => { child.stdin.write(`${JSON.stringify(message)}\n`); },
    receive: (line, gone) => {
      createInterface({ input: child.stdout }).on('line', line);
      child.on('error', (e) => { gone(e.message); });
      child.on('exit', (code, signal) => { gone(`stopped (${signal ?? String(code)}): ${errors}`); });
    },
  }, () => undefined, MOST_MS);
  const notices: Notice[] = [];
  server.watch((n) => { notices.push(n); });
  const hello = await server.call('initialize', { clientInfo: { name: 'briefy', title: 'briefy', version: 'source' }, capabilities: { experimentalApi: true } });
  if (!hello.ok) { await ended(child); throw new Error(`the handshake: ${hello.error}`); }
  child.stdin.write(`${JSON.stringify({ method: 'initialized' })}\n`);
  return { server, child, notices, errors: () => errors };
};
const idOf = (answer: Settings): string => (isObject(answer['thread']) ? String(answer['thread']['id']) : '');

export const openPeer = async (root: string, place: Place, servers: Settings): Promise<Peer> => {
  const from = performance.now(), { server, child, notices, errors } = await processOn(place, servers);
  const answer = await server.call('thread/start', threadOn(root, {})), openMs = performance.now() - from;
  const starts = (): readonly Settings[] => notices.flatMap((n) => (n.method === 'mcpServer/startupStatus/updated' && n.params['status'] !== 'starting' ? [n.params] : []));
  const complaints = (): readonly string[] => [
    ...starts().flatMap((s) => (s['status'] === 'ready' ? [] : [`server ${String(s['name'])} ${String(s['status'])}: ${String(s['error'])}`])),
    ...errors().split('\n').filter((line) => line.trim() !== '').map((line) => `stderr: ${line}`),
  ];
  if (!answer.ok) { await ended(child); throw new Error([`thread/start: ${answer.error}`, ...complaints()].join(' | ')); }
  const id = idOf(answer.value);
  return {
    pid: child.pid ?? 0, openMs, complaints,
    say: (text) => say(server, id, text),
    settled: () => until(() => Object.keys(servers).every((name) => starts().some((s) => s['name'] === name))),
    close: () => ended(child),
  };
};

/** Past the bracket and the space after it, and where the parent stands from there. */
const PAST_NAME = 2;
const PARENT = 1;
const field = (text: string, name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, 'mu').exec(text)?.[1] ?? 0);
/** Every process under `roots`, themselves too. */
const treeOf = (roots: readonly number[]): readonly number[] => {
  const parents = new Map(readdirSync('/proc').flatMap((name): [number, number][] => {
    const stat = /^\d+$/u.test(name) ? attempt(() => readFileSync(`/proc/${name}/stat`, 'utf8')) : null;
    // The program's own name stands in brackets and may hold anything, so the fields are read after the last one.
    return stat?.ok === true ? [[Number(name), Number(stat.value.slice(stat.value.lastIndexOf(')') + PAST_NAME).split(' ')[PARENT])]] : [];
  }));
  const tree = new Set(roots);
  // A set hands out what is added to it on the way.
  for (const pid of tree) for (const [child, parent] of parents) if (parent === pid) tree.add(child);
  return [...tree];
};
export type Held = { readonly pssKb: number; readonly rssKb: number; readonly processes: number };
/** What the process trees of these peers hold now; null on a machine that has no `/proc`. */
export const heldBy = (peers: readonly Peer[]): Held | null => {
  if (process.platform !== 'linux') return null;
  const rollups = treeOf(peers.map((p) => p.pid)).map((pid) => readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8'));
  const sum = (name: string): number => rollups.reduce((all, text) => all + field(text, name), 0);
  return { pssKb: sum('Pss'), rssKb: sum('Rss'), processes: rollups.length };
};

export type Resumed = { readonly before: boolean; readonly after: boolean; readonly tells: string };
type Limit = keyof typeof LIMITS;
/** One thread opened on a limit, archived with `HOLDS` tokens in it and resumed on another: whether each turn compacted. */
export const limitProbe = async (root: string, place: Place): Promise<{ readonly run: (from: Limit, to: Limit) => Promise<Resumed>; readonly close: () => Promise<void> }> => {
  const { server, child, notices } = await processOn(place, {});
  const on = (limit: Limit): Settings => threadOn(root, { model_auto_compact_token_limit: LIMITS[limit] });
  const compacted = async (id: string): Promise<boolean> => {
    const at = notices.length, { why } = await say(server, id, 'Go on.');
    if (why !== '') throw new Error(why);
    return notices.slice(at).some(({ method, params }) => method === 'item/started' && isObject(params['item']) && params['item']['type'] === 'contextCompaction');
  };
  const run = async (from: Limit, to: Limit): Promise<Resumed> => {
    const threadId = idOf(must(await server.call('thread/start', on(from)), 'thread/start')), before = await compacted(threadId);
    must(await server.call('thread/archive', { threadId }), 'thread/archive');
    must(await server.call('thread/unarchive', { threadId }), 'thread/unarchive');
    const answer = must(await server.call('thread/resume', { threadId, ...on(to), excludeTurns: true }), 'thread/resume');
    const after = await compacted(threadId), named = JSON.stringify([answer, ...notices.filter((n) => n.params['threadId'] === threadId)]);
    return { before, after, tells: /"[^"]*compact[^"]*limit[^"]*":[^,}]*/iu.exec(named)?.[0] ?? 'nothing' };
  };
  return { run, close: () => ended(child) };
};

/** The lanes' programs, the home and the model, everything under `root`. */
export const standFor = async (root: string, lanes: number): Promise<{ readonly places: readonly Place[]; readonly version: string }> => {
  const found = must(codexBinary(), 'codex'), bin = realpathSync(found), home = join(root, 'codex');
  const node = (process.env['PATH'] ?? '').split(delimiter).map((dir) => attempt(() => realpathSync(join(dir, 'node')))).find((at) => at.ok);
  if (node?.ok !== true) throw new Error('no node on the PATH for the tool servers');
  for (const dir of [home, join(root, 'work')]) mkdirSync(dir);
  writeFileSync(join(root, 'server.mjs'), TOOL_SERVER);
  writeFileSync(join(home, 'config.toml'), `model = "gpt-6.1-sol"\nmodel_provider = "stand"\ncheck_for_update_on_startup = false\n[analytics]\nenabled = false\n[model_providers.stand]\nname = "stand"\nbase_url = "${await standInModel()}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  process.env['CODEX_HOME'] = home;
  const places = Array.from({ length: lanes }, (_, i): Place => {
    const lane = join(root, `lane-${String(i)}`);
    cpSync(dirname(bin), join(lane, 'bin'), { recursive: true });
    cpSync(node.value, join(lane, 'node'));
    return { codex: join(lane, 'bin', 'codex'), node: join(lane, 'node') };
  });
  const version = await cliVersion(bin);
  return { places, version: `${bin}: ${version.ok ? version.value : version.error}` };
};
