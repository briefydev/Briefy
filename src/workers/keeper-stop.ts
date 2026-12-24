// What ends the holder, and what it stays for: a program that a closed session left running asks through it at each push.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import type { LeftAsking } from './keeper-left.js';
import { endRoom, type HeldRoom } from './keeper-operations.js';

/** `leave`, from `briefy stop`: the holder stays without a daemon while such a program runs. A daemon that leaves an older
 *  holder does not send it, and is refused meanwhile. */
const request = z.object({ force: z.boolean(), leave: z.boolean().default(false) });
const LEFT = 'a program that a closed session left running still asks through the holder at each push';

export type HolderEnd = {
  readonly stop: (value: unknown) => Promise<Result<unknown, string>>;
  /** From a stop's start: nothing new is opened. */
  readonly stopping: () => boolean;
  /** A daemon that left this holder was refused only for what still ran on it. */
  readonly wanted: () => boolean;
};
type Holding = {
  readonly rooms: Map<string, HeldRoom>; readonly left: LeftAsking;
  /** Drops the daemon, and resolves once nothing it asked for is under way. */
  readonly quiet: () => Promise<void>;
  /** Forgets what is kept for sessions to come. */
  readonly forget: () => void;
  readonly over: () => void;
};
export const holderEnd = ({ rooms, left, quiet, forget, over }: Holding): HolderEnd => {
  let at: 'runs' | 'wanted' | 'stopping' = 'runs';
  const refused = ({ force, leave }: z.infer<typeof request>): string | null => {
    if (force) return null;
    if ([...rooms.values()].some((h) => h.worker.screen?.live() === true)) return 'rooms still run on the holder — `briefy stop --force` closes them';
    return !leave && left.any() ? LEFT : null;
  };
  return {
    stopping: () => at === 'stopping', wanted: () => at === 'wanted',
    stop: async (value) => {
      const asked = request.parse(value), { force, leave } = asked, why = refused(asked);
      if (why !== null) { if (!leave) at = 'wanted'; return err(why); }
      at = 'stopping';
      await quiet();
      for (const [workerId, h] of rooms) await endRoom(rooms, workerId, h, force ? undefined : left.closing);
      forget();
      if (!force) await left.look();
      if (!force && left.any()) { at = 'runs'; return ok({ left: left.names() }); }
      left.clear();
      over();
      return ok('stopped');
    },
  };
};
