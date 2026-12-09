// Owner-only control without taking a daemon's claim. Uncertain state is an error, never permission to clean up.
import { createConnection } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { attempt, err, ok, type Result } from '../core/result.js';
import { keeperPeer } from './keeper-peer.js';
import type { Place } from './keeper-place.js';

const PROBE_MS = 1000;
const STOP_MS = 30_000;

/** The pid a holder's lock names, alive — or null where there is no lock, or its holder is gone; an error where the lock
 *  cannot be read. */
export const lockedBy = (place: Place): Result<number | null, string> => {
  if (!existsSync(place.lock)) return ok(null);
  const pid = attempt(() => Number(readFileSync(place.lock, 'utf8')));
  if (!pid.ok || !Number.isSafeInteger(pid.value) || pid.value <= 0) return err('the holder lock is unreadable; its live files were kept');
  return attempt(() => process.kill(pid.value, 0)).ok ? ok(pid.value) : ok(null);
};
const absent = (place: Place, error: NodeJS.ErrnoException): Result<null, string> => {
  if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') return err(error.message);
  const locked = lockedBy(place);
  if (!locked.ok) return locked;
  return locked.value === null ? ok(null) : err('the room holder is still running but did not answer; its live files were kept');
};
export const contactKeeper = (place: Place, method: 'identity' | 'stop', value: unknown = null): Promise<Result<unknown, string>> => new Promise((resolve) => {
  const socket = createConnection(place.socket);
  const done = (answer: Result<unknown, string>): void => { clearTimeout(deadline); socket.destroy(); resolve(answer); };
  const deadline = setTimeout(() => { done(err('the room holder did not answer; its live files were kept')); }, method === 'identity' ? PROBE_MS : STOP_MS);
  socket.once('error', (error: NodeJS.ErrnoException) => { done(absent(place, error)); });
  socket.once('connect', () => {
    const peer = keeperPeer(socket, () => Promise.resolve(err('a control probe answers no calls')), () => undefined);
    void peer.call(method, value).then(done);
  });
});
