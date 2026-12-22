// Start a holder only when a native room needs one. One link per daemon to the holder of this protocol; a crash closes
// it, while the detached process continues to own every terminal and forwarder opened through it. A holder of an older
// protocol still holding rooms is reached too, never started (scale step 3): its rooms move from it at their idle.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { readConfig } from '../core/config.js';
import { isSecret } from './env.js';
import { asLaunched } from './owner-mark.js';
import { sleep } from '../core/time.js';
import { keeperPeer, type KeeperPeer } from './keeper-peer.js';
import { claimOf, placeOf, PROTOCOL, type Place } from './keeper-place.js';
import { holderCommand, keepSnapshots } from './keeper-snapshot.js';

const START_MS = 10_000;
const STEP_MS = 20;
type Handler = Parameters<typeof keeperPeer>[1];
const connecting = new Map<number, Promise<Result<KeeperPeer, string>>>();

/** The holder's token, read the moment it is claimed: a holder started since wrote a new one. Protocol 1 had none. */
const tokenAt = async (place: Place): Promise<Result<string, string>> => {
  if (place.protocol === 1) return ok('');
  const read = await tryCatch(() => readFile(place.token, 'utf8'));
  return read.ok ? ok(read.value) : err('the room holder’s token is unreadable');
};

const connectAt = (place: Place, handle: Handler): Promise<Result<KeeperPeer, string>> => new Promise((resolve) => {
  const socket = createConnection(place.socket);
  const deadline = setTimeout(() => { socket.destroy(); resolve(err('the room holder did not answer its claim')); }, START_MS);
  socket.once('close', () => { clearTimeout(deadline); });
  socket.once('error', (error: Error) => { socket.destroy(); resolve(err(error.message)); });
  socket.once('connect', () => { void tokenAt(place).then((token) => {
    if (!token.ok) { socket.destroy(); resolve(token); return; }
    const peer = keeperPeer(socket, handle, () => { connecting.delete(place.protocol); void handle('lost', null); });
    void peer.call('claim', claimOf(place.protocol, token.value)).then((claimed) => {
      if (claimed.ok) { clearTimeout(deadline); resolve(ok(peer)); }
      else { peer.close(); resolve(claimed); }
    });
  }); });
});

const start = async (handle: Handler): Promise<Result<KeeperPeer, string>> => {
  const place = placeOf(PROTOCOL);
  const old = await connectAt(place, handle);
  if (old.ok) return old;
  const made = await holderCommand({ bundle: (await readConfig(paths.config)).scale.holderBundle });
  if (!made.ok) { connecting.delete(PROTOCOL); return made; }
  const command = made.value;
  const child = spawn(command.file, [...command.args], { detached: true, cwd: paths.home, stdio: 'ignore', env: Object.fromEntries(Object.entries(asLaunched(command.env)).filter(([name]) => !isSecret(name))) });
  child.on('error', () => { connecting.delete(PROTOCOL); void handle('lost', null); });
  child.unref();
  const until = Date.now() + START_MS;
  while (Date.now() < until) {
    await sleep(STEP_MS);
    const linked = await connectAt(place, handle);
    if (linked.ok) { void keepSnapshots(); return linked; }
  }
  connecting.delete(PROTOCOL);
  return err('the room holder did not start within ten seconds');
};

/** The holder this daemon runs, started where none answers. */
export const linkKeeper = (handle: Handler): Promise<Result<KeeperPeer, string>> => {
  const linked = connecting.get(PROTOCOL) ?? start(handle);
  connecting.set(PROTOCOL, linked);
  return linked;
};


/** A holder of an older protocol, where one still answers; never started. A failed link is forgotten, so the next asks
 *  again. */
export const linkOlder = (protocol: number, handle: Handler): Promise<Result<KeeperPeer, string>> => {
  const had = connecting.get(protocol);
  if (had !== undefined) return had;
  const linked = connectAt(placeOf(protocol), handle).then((r) => { if (!r.ok) connecting.delete(protocol); return r; });
  connecting.set(protocol, linked);
  return linked;
};
