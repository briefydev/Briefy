// A disposable daemon-side owner. Killing it closes the real connection, without touching the holder.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { ok } from '../core/result.js';
import { self } from '../core/runtime.js';
import type { KeeperSent } from './keeper-wire.js';
import { claimOf, placeOf, PROTOCOL } from './keeper-place.js';
import { keeperPeer, type KeeperPeer } from './keeper-peer.js';
import type { SessionsHeld } from './keeper-start.js';
import { workerEnv } from './env.js';
import { signalPid } from './jail-fixture.js';

const STOP_MS = 2_000;

/** What a holder does itself for its open sessions, where a test is about none of it. */
export const SESSIONS_HELD: SessionsHeld = { way: () => Promise.resolve(ok('config')), pushes: () => Promise.resolve({ env: {}, done: () => undefined }), weigh: () => () => Promise.resolve(null), whole: () => false };

export const keeperOwner = (home: string, packets: readonly KeeperSent[]): ChildProcess => {
  const code = `
import { residentWorker } from ${JSON.stringify(new URL('./keeper-client.ts', import.meta.url).pathname)};
import { keeperRoom } from ${JSON.stringify(new URL('./keeper-packet.ts', import.meta.url).pathname)};
import { keeperOpen } from ${JSON.stringify(new URL('./keeper-wire.ts', import.meta.url).pathname)};
import { roomAdapters } from ${JSON.stringify(new URL('./index.ts', import.meta.url).pathname)};
import { jailFor } from ${JSON.stringify(new URL('./jail.ts', import.meta.url).pathname)};
import { createBus } from ${JSON.stringify(new URL('../core/events.ts', import.meta.url).pathname)};
let input = ''; for await (const chunk of process.stdin) input += chunk;
const packets = JSON.parse(input);
for (const value of packets) {
  const s = keeperOpen.parse(value);
  const adapter = roomAdapters([]).find((a) => a.capability.id === s.adapter);
  const options = { ...s, jail: jailFor(s.jail), bus: createBus(), model: s.model ?? undefined, ground: s.ground ?? undefined,
    forbid: () => null, onPermission: () => Promise.resolve('deny'), onAsk: () => Promise.resolve('no'), vendorHome: s.vendorHome };
  const worker = residentWorker(adapter, options, { room: { ...(s.open === null ? {} : { open: s.open }), ...keeperRoom(s.room, (news) => {
    if (news.kind === 'exit') process.stderr.write(news.said);
    if (news.kind === 'setup') process.stderr.write('told the daemon: ' + news.said);
  }) }, jail: s.jail, own: undefined });
  const answer = await worker.screen.view();
  if (!answer.ok) { process.stderr.write(answer.error); process.exit(1); }
}
`;
  const owner = spawn(process.execPath, ['-e', code], { env: { ...workerEnv(), BRIEFY_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
  owner.stdin.end(JSON.stringify(packets));
  return owner;
};

/** Briefy as a process of its own: this checkout, or the binary a run names. */
export const runAs = (verb: 'keeper' | 'daemon'): { readonly file: string; readonly args: readonly string[] } => {
  const command = self(verb);
  const binary = process.env['BRIEFY_KEEPER_BINARY'];
  return binary === undefined ? command : { file: binary, args: [verb] };
};
/** A claim on `home`'s holder, as `claim` says it — the daemon's, by default — and what the holder answered. */
export const claimed = (home: string, forbidden: () => string | null, claim?: Readonly<Record<string, unknown>>): Promise<{ readonly peer: KeeperPeer; readonly ok: boolean }> => new Promise((resolve, reject) => {
  const place = placeOf(PROTOCOL, home);
  const socket = createConnection(place.socket);
  socket.once('error', reject);
  socket.once('connect', () => {
    const peer = keeperPeer(socket, (method) => Promise.resolve(ok(method === 'token' ? { token: null, held: false, lapsed: false } : method === 'judge' ? forbidden() : null)), () => undefined);
    void peer.call('claim', claim ?? claimOf(PROTOCOL, readFileSync(place.token, 'utf8'))).then((answer) => { resolve({ peer, ok: answer.ok }); });
  });
});
const killPid = (pid: number): void => {
  if (pid === process.pid) return;
  try { signalPid(pid, 'SIGKILL'); } catch { /* It already ended or had no safe PID. */ }
};

// A CLI's own PID is namespace-local on Linux; locate its unique script from the host's process table. A jail that
// refuses `ps` leaves no output, and so finds none.
export const cliPid = (file: string): number => {
  const table = spawnSync('ps', ['-Ao', 'pid=,args='], { encoding: 'utf8' });
  const found = (table.error === undefined ? table.stdout : '').split('\n').map((line) => /^\s*(\d+)\s+\S+\s+(\S+)/u.exec(line)).find((m) => m?.[2] === file);
  return Number(found?.[1] ?? 0);
};

/** A stand-in holder listening where `home`'s holder of `protocol` would, each connection handed to `serve`. */
export const holderAt = (home: string, serve: (socket: Socket) => void, protocol: number = PROTOCOL): Promise<Server> => new Promise((resolve) => {
  const server = createServer(serve);
  server.listen(placeOf(protocol, home).socket, () => { resolve(server); });
});

// A holder that is gone, or accepts and never answers, is not waited on past this.
const askStop = (home: string): Promise<void> => new Promise((resolve) => {
  const socket = createConnection(placeOf(PROTOCOL, home).socket);
  const done = (): void => { clearTimeout(timer); socket.destroy(); resolve(); };
  const timer = setTimeout(done, STOP_MS);
  socket.once('error', done);
  socket.once('connect', () => {
    const peer = keeperPeer(socket, () => Promise.resolve(ok(null)), () => undefined);
    void peer.call('stop', { force: true }).then(done);
  });
});

/** Ends what a room test started under `home`, passed or failed, even before it read a PID: the holder is asked to
 *  close its rooms, so its proxies and terminals end with them, then the holder (by its pid file, so one a link started
 *  detached too), each child and each CLI found by its script are killed. */
export const endRooms = async (home: string, started: { readonly children: readonly (ChildProcess | null)[]; readonly clis: readonly string[] }): Promise<void> => {
  const named = placeOf(PROTOCOL, home).pid;
  // Read before the stop: the holder's own cleanup removes it.
  const holder = existsSync(named) ? Number(readFileSync(named, 'utf8')) : 0;
  await askStop(home);
  for (const child of started.children) child?.kill('SIGKILL');
  killPid(holder);
  for (const file of started.clis) killPid(cliPid(file));
};
