// A chat door's seat on the daemon's socket, shared by Telegram's relay and Slack's door: kept for as long as the door
// is open, so a daemon that restarts is reached again, and a line that did not get through is said, never dropped.
import { err, type Result } from '../core/result.js';
import type { Image } from '../providers/types.js';
import { DISCONNECTED, saidOnTheBus, type Client } from '../ui/client.js';
import { waitAfter } from './telegram-door.js';

type SeatDeps = {
  /** A fresh connection, ready to take lines and already heard by the door. */
  readonly open: () => Promise<Result<Client, string>>;
  /** The connection went away: what the door had half heard on it ends there. */
  readonly lost: () => void;
  readonly log: (line: string) => void;
  readonly sleep: (ms: number) => Promise<void>;
};

export type Seat = {
  /** Connected now, or tried once now; a failure is tried again on its own until the seat is closed. */
  readonly ready: () => Promise<Result<Client, string>>;
  /** A typed line as a turn: null where the daemon's own events say the rest, else the words to say back. */
  readonly line: (input: string, via: 'telegram' | 'slack', images?: readonly Image[]) => Promise<string | null>;
  readonly call: Client['call'];
  readonly close: () => void;
};

export const keepSeat = (d: SeatDeps): Seat => {
  let client: Client | null = null;
  let opening: Promise<Result<Client, string>> | null = null;
  let [closed, waiting] = [false, false];
  const seeking = (): boolean => !closed && client === null;
  const opened = async (): Promise<Result<Client, string>> => {
    const c = await d.open();
    opening = null;
    if (!c.ok) {
      void again(c.error);
      return c;
    }
    if (closed) {
      c.value.close();
      return err(DISCONNECTED);
    }
    client = c.value;
    c.value.onClose?.((why) => {
      client = null;
      d.lost();
      void again(why);
    });
    return c;
  };
  const ready = (): Promise<Result<Client, string>> => {
    if (client !== null) return Promise.resolve({ ok: true, value: client });
    opening ??= opened();
    return opening;
  };
  const again = async (why: string): Promise<void> => {
    if (waiting || !seeking()) return;
    waiting = true;
    d.log(`Briefy is out of reach: ${why} — trying again, each wait longer than the last`);
    for (let failures = 0; seeking(); failures += 1) {
      await d.sleep(waitAfter(failures));
      if (seeking()) await ready();
    }
    waiting = false;
    if (client !== null) d.log('Briefy is reached again');
  };
  return {
    ready,
    line: async (input, via, images = []) => {
      const at = await ready();
      if (!at.ok) return `Briefy did not get that: ${at.error}`;
      const r = await at.value.call('turn.run', { input, door: 'remote', via, ...(images.length === 0 ? {} : { images }) });
      if (r.ok || saidOnTheBus('turn.run', r.error)) return null;
      return r.error.startsWith(DISCONNECTED) ? 'Briefy stopped before it finished that. Send it again if no answer comes.' : `error: ${r.error}`;
    },
    call: async (method, params, o) => {
      const at = await ready();
      return at.ok ? at.value.call(method, params, o) : at;
    },
    close: () => {
      closed = true;
      client?.close();
    },
  };
};
