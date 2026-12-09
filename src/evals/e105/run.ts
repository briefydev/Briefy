// E105 — the port forward and the recording cap (T12). A `run` task's worker serves its build on `$PORT`
// inside the jail the pool builds, and the host reaches it: on macOS because seatbelt shares the one loopback,
// on Linux because the daemon carries the port into the worker's own network namespace over a unix socket
// (`workers/forward.ts`). Gated on the real jail of this machine — `sandbox-exec` here, bubblewrap on ubuntu —
// with a fixture server spawned exactly as an adapter spawns the worker (`wrapWorker`): it answers the host
// within two seconds of the spawn, eight callers at once, a megabyte whole; a command in a second jail of the
// same spec reaches it only where the loopback is the host's (seatbelt), never on Linux, where the namespace is
// the worker's own — the forward opened no hole; killed, the worker leaves the port silent and, once the pool
// lets it go, refused and its bridge directory gone. A rotation puts the next worker on the same port and it
// answers as the first did. And the recorder keeps twenty visits of one app: the twenty-first drops the oldest,
// and the cockpit's browser row says `recording · 20 · <size>` (T7's cap, T12's gate).
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createCalls } from '../../browser/calls.js';
import { exited } from '../../browser/cdp.js';
import type { Answer, RecordedEvent } from '../../browser/protocol.js';
import { browsed, meta } from '../../browser/recording-fixture.js';
import { createRecorder } from '../../browser/sessions.js';
import { createBus } from '../../core/events.js';
import { paths } from '../../core/paths.js';
import { ok, type Result } from '../../core/result.js';
import { SESSIONS_PER_APP } from '../../memory/store-sessions.js';
import { openStore } from '../../memory/store.js';
import { browserEntry } from '../../ui/screens/browser-row.js';
import { freePort, spawnEnv } from '../../workers/env.js';
import { tempDir } from '../../workers/fixture.js';
import { forwardsOn, type Forwards } from '../../workers/forward.js';
import { detectedJail, type Jail } from '../../workers/jail.js';
import { all, caseGroup, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';

const CASE_COUNT = 3;
const ANSWER_WITHIN_MS = 2000;
const CALLERS = 8;
const KB = 1024;
const MEGABYTE = KB * KB;
const OK = 200;
const POLL_MS = 25;
const PROBE_MS = 500;
const SETTLE_MS = 300;
const REPO = '/home/me/app';
const APP = 'http://localhost:5173';

/** The fixture dev server, as a worker would start it: on `$PORT`, on the loopback, with a megabyte on `/big`. */
const SERVER = `const h=require('node:http');h.createServer((q,r)=>{r.end(q.url==='/big'?Buffer.alloc(${String(MEGABYTE)},'x'):'served by pid '+process.pid+' on :'+process.env.PORT)}).listen(Number(process.env.PORT),'127.0.0.1')`;
/** A command of a worker's, asking the port from inside its own jail: what it saw, on one line. */
const PROBE = `require('node:http').get('http://127.0.0.1:'+process.env.PORT+'/',(r)=>{console.log('status '+r.statusCode)}).on('error',(e)=>{console.log('error '+e.code)})`;

type Got = { readonly status: number; readonly body: string } | { readonly error: string };

/** One GET on the host's port: the answer, or how it failed. */
const get = (port: number, path = '/'): Promise<Got> =>
  new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', timeout: PROBE_MS }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => { resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }); });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e: NodeJS.ErrnoException) => { resolve({ error: e.code ?? e.message }); });
    req.end();
  });

const bodyOf = (g: Got): string => ('body' in g ? g.body : `error ${g.error}`);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type RunJail = { readonly port: number; readonly jail: Jail };

/** The jail the pool builds for a `run` task on this machine, with a free port in it and its bridge held by the
 *  worker's name on the host — the pool's spawn, in order. */
const runJail = async (f: Forwards, holder: string): Promise<RunJail> => {
  const port = await freePort();
  const jail = detectedJail({ worktree: await tempDir(), writable: [], guarded: [], vendor: [], net: 'loopback', home: homedir(), denied: [], port });
  if (!jail.ok) throw new Error(jail.error);
  f.open(holder, jail.value.bridge);
  return { port, jail: jail.value };
};

type Served = { readonly child: ChildProcess; readonly first: Got; readonly ms: number };

/** The server spawned as an adapter spawns the worker, and the host polled until it answers or the budget ends. */
const serve = async (jail: Jail, port: number): Promise<Served> => {
  const { file, args } = jail.wrapWorker(process.execPath, ['-e', SERVER]);
  const started = Date.now();
  const child = spawn(file, [...args], { env: spawnEnv({ port }), stdio: 'ignore' });
  let first: Got = { error: 'never asked' };
  while (Date.now() - started < ANSWER_WITHIN_MS) {
    first = await get(port);
    if ('status' in first) break;
    await sleep(POLL_MS);
  }
  return { child, first, ms: Date.now() - started };
};

/** A command in a second jail of the same spec asks the port: one line, what it saw. */
const probeFromAnotherJail = (jail: Jail, port: number): Promise<string> =>
  new Promise((resolve) => {
    const { file, args } = jail.wrap(process.execPath, ['-e', PROBE]);
    execFile(file, [...args], { env: spawnEnv({ port }) }, (e, stdout) => { resolve(e === null ? stdout.trim() : `spawn failed: ${e.message}`); });
  });

const killed = (child: ChildProcess): Promise<void> => {
  const gone = exited(child);
  child.kill();
  return gone;
};

/** The server started inside the pool's jail answers the host within two seconds, whole and in parallel; the
 *  namespace is the worker's own on Linux and the host's on macOS; the port goes quiet with the worker and is
 *  refused once the pool lets it go. */
const insideJail = async (f: Forwards): Promise<Checks & { readonly ok: boolean }> => {
  const { port, jail } = await runJail(f, 'w1');
  const s = await serve(jail, port);
  const many = await Promise.all(Array.from({ length: CALLERS }, () => get(port)));
  const big = await get(port, '/big');
  const other = await probeFromAnotherJail(jail, port);
  await killed(s.child);
  await sleep(SETTLE_MS);
  const dead = await get(port);
  f.drop('w1');
  await sleep(SETTLE_MS);
  const dropped = await get(port);
  const bridgeDir = join(paths.bridges, String(port));
  write(`  ${jail.backend}: first answer ${String(s.ms)} ms after the spawn — ${bodyOf(s.first)}`);
  return held([
    [`answers within ${String(ANSWER_WITHIN_MS)} ms: ${String(s.ms)} ms, "${bodyOf(s.first)}"`, 'status' in s.first && s.first.status === OK && s.first.body.startsWith('served by pid ') && s.ms < ANSWER_WITHIN_MS],
    [`${String(CALLERS)} callers at once all answered: ${many.map((g) => ('status' in g ? String(g.status) : g.error)).join(' ')}`, many.every((g) => 'status' in g && g.status === OK)],
    [`a megabyte whole: ${String('body' in big ? big.body.length : bodyOf(big))}`, 'body' in big && big.body.length === MEGABYTE],
    [`a command in another jail of the same spec ${jail.backend === 'bwrap' ? 'reaches nothing — the namespace is the worker\'s own' : 'reaches it — the loopback is the host\'s'}: ${other}`, jail.backend === 'bwrap' ? other === 'error ECONNREFUSED' : other === 'status 200'],
    [`the worker killed, the port answers nothing: ${bodyOf(dead)}`, 'error' in dead],
    [`the pool let it go, the port is refused: ${bodyOf(dropped)}`, 'error' in dropped && dropped.error === 'ECONNREFUSED'],
    [`no bridge directory left: ${bridgeDir}`, !existsSync(bridgeDir)],
  ]);
};

/** The next worker on the same port — a rotation — answers as the first did. */
const rotation = async (f: Forwards): Promise<Checks & { readonly ok: boolean }> => {
  const { port, jail } = await runJail(f, 'a');
  const a = await serve(jail, port);
  f.drop('a');
  await killed(a.child);
  f.open('b', jail.bridge);
  const b = await serve(jail, port);
  const pids = [a.first, b.first].map((g) => /pid (\d+)/u.exec(bodyOf(g))?.[1] ?? '?');
  f.drop('b');
  await killed(b.child);
  await sleep(SETTLE_MS);
  const after = await get(port);
  return held([
    [`the first worker answered in ${String(a.ms)} ms: ${bodyOf(a.first)}`, 'status' in a.first && a.ms < ANSWER_WITHIN_MS],
    [`the next worker on the same port answered in ${String(b.ms)} ms: ${bodyOf(b.first)}`, 'status' in b.first && b.ms < ANSWER_WITHIN_MS],
    [`two workers, not one: pids ${pids.join(' and ')}`, all([pids[0] !== '?', pids[1] !== '?', jail.backend === 'bwrap' || pids[0] !== pids[1]])],
    [`both gone, the port is refused: ${bodyOf(after)}`, 'error' in after && after.error === 'ECONNREFUSED'],
  ]);
};

/** A visit of the fixture app that tests something of its own: a route per visit, so no two hash alike. */
const visit = (i: number): readonly RecordedEvent[] => [meta(`http://127.0.0.1:5173/list?visit=${String(i)}`), ...browsed().slice(1)];

/** Twenty-one visits recorded on one app: twenty kept, the first gone, the row's word saying so. */
const recordingCap = async (): Promise<Checks & { readonly ok: boolean }> => {
  const opened = openStore(join(await tempDir(), 'e105.sqlite'));
  if (!opened.ok) throw new Error(opened.error.message);
  const calls = createCalls();
  const words: string[] = [];
  const link = { ask: (): Promise<Result<Answer, string>> => Promise.resolve(ok<Answer>({ of: 'record', tabs: 1 })), onRecorded: calls.onRecorded, recording: (w: string) => { words.push(w); } };
  const r = createRecorder({ link: () => link, store: () => opened.value, bus: createBus(), shots: () => false, log: () => undefined });
  const on = await r.on(`${APP}/list`, REPO);
  const total = SESSIONS_PER_APP + 1;
  for (let i = 1; i <= total; i += 1) {
    calls.recorded({ type: 'recorded', tabId: i, origin: APP, events: [...visit(i)], end: true });
    await sleep(1);
  }
  const rows = opened.value.sessionsOf('http://127.0.0.1', REPO);
  const kept = rows.ok ? rows.value : [];
  const hrefs = kept.map((row) => row.href);
  const bytes = kept.reduce((n, row) => n + row.bytes, 0);
  const word = words.at(-1) ?? '';
  const row = browserEntry({ state: 'connected', tabs: 1, port: 0, recording: word, own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 });
  opened.value.close();
  return held([
    [`recording on: ${on.ok ? on.value : on.error}`, on.ok],
    [`${String(total)} visits recorded, ${String(SESSIONS_PER_APP)} kept: ${String(kept.length)}`, kept.length === SESSIONS_PER_APP],
    [`the oldest dropped: ${hrefs.at(-1) ?? 'none'} is the oldest kept`, !hrefs.includes('http://127.0.0.1:5173/list?visit=1') && hrefs.at(-1) === 'http://127.0.0.1:5173/list?visit=2'],
    [`the newest kept first: ${hrefs[0] ?? 'none'}`, hrefs[0] === `http://127.0.0.1:5173/list?visit=${String(total)}`],
    [`the link's word carries the count and the size: ${word}`, word === `recording · ${String(SESSIONS_PER_APP)} · ${String(Math.round(bytes / KB))} kB` && bytes > 0],
    [`the cockpit's browser row says it: ${row.branch}`, row.branch === word],
  ]);
};

await runEval<Checks>({
  id: 'e105',
  casesPath: 'src/evals/sets/e105.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a fixture dev server started inside the jail answers on the host within 2 s · on Linux the namespace stays the worker\'s own · the 21st recording drops the oldest and the row says the size',
  run: async () => {
    const f = forwardsOn();
    return [await caseGroup('e105', 'forward', [
      ['e105-inside-jail', () => insideJail(f)],
      ['e105-rotation', () => rotation(f)],
      ['e105-recording-cap', recordingCap],
    ])];
  },
});
