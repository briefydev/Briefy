// Owner-only control without taking a daemon's claim. Uncertain state is an error, never permission to clean up.
import { createConnection } from 'node:net';
import { lockHeld } from '../core/flock.js';
import { err, ok, type Result } from '../core/result.js';
import { alive, pidIn } from './keeper-lock.js';
import { keeperPeer } from './keeper-peer.js';
import type { Place } from './keeper-place.js';

const PROBE_MS = 1000;
const STOP_MS = 30_000;

/** The pid of a living holder — or null where none lives; an error where one may and its pid cannot be read. Whether
 *  one lives is the kernel's word: the lock it holds (`keeper-lock.ts`), its pid file naming it. A holder from before
 *  that lock is alive while the pid its own file names is. */
export const lockedBy = async (place: Place): Promise<Result<number | null, string>> => {
  const held = (await lockHeld(place.flock)) === true;
  const pid = await pidIn(held ? place.pid : place.lock);
  if (!pid.ok) return err('the holder lock is unreadable; its live files were kept');
  if (pid.value !== null && alive(pid.value)) return ok(pid.value);
  return held ? err('the room holder has not named its pid yet; its live files were kept') : ok(null);
};
const absent = async (place: Place, error: NodeJS.ErrnoException): Promise<Result<null, string>> => {
  if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') return err(error.message);
  const locked = await lockedBy(place);
  if (!locked.ok) return locked;
  return locked.value === null ? ok(null) : err('the room holder is still running but did not answer; its live files were kept');
};
export const contactKeeper = (place: Place, method: 'identity' | 'stop', value: unknown = null): Promise<Result<unknown, string>> => new Promise((resolve) => {
  const socket = createConnection(place.socket);
  const done = (answer: Result<unknown, string>): void => { clearTimeout(deadline); socket.destroy(); resolve(answer); };
  const deadline = setTimeout(() => { done(err('the room holder did not answer; its live files were kept')); }, method === 'identity' ? PROBE_MS : STOP_MS);
  socket.once('error', (error: NodeJS.ErrnoException) => { void absent(place, error).then(done); });
  socket.once('connect', () => {
    const peer = keeperPeer(socket, () => Promise.resolve(err('a control probe answers no calls')), () => undefined);
    void peer.call(method, value).then(done);
  });
});
