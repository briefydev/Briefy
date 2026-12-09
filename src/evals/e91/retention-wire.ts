// Faults at E91's existing client/socket boundary, never in the production session or its caches.
import { err, ok, type Result } from '../../core/result.js';
import { DISCONNECTED, type Client } from '../../ui/client.js';

type Reading = { calls: number; answers: number };
type HeldMethod = 'transcript.tail' | 'task.hunks' | 'task.timeline';
type AnswerHold = { readonly waiting: () => number; readonly release: () => void };
const MAX_HELD = 32;
export type RetentionWire = {
  readonly current: () => Client;
  readonly again: () => Promise<Result<Client, string>>;
  readonly disconnect: () => void;
  readonly hold: (method: HeldMethod, answers?: number) => AnswerHold;
  readonly count: (method: string) => Readonly<Reading>;
  readonly calls: () => number;
  readonly connections: () => number;
  readonly close: () => void;
};

/** Counts only, one bounded delayed batch, and the current socket: no call, event or payload archive. */
export const retentionWire = (first: Client, connect: () => Promise<Client>): RetentionWire => {
  const readings = new Map<string, Reading>();
  let calls = 0;
  let connections = 1;
  let closed = false;
  const isClosed = (): boolean => closed;
  let cut: () => void = () => undefined;
  let held: { readonly method: HeldMethod; remaining: number; readonly entered: () => void; readonly ready: Promise<void> } | null = null;
  const wrap = (wire: Client): Client => {
    const deaths = new Set<(reason: string) => void>();
    cut = () => {
      wire.close();
      for (const listener of deaths) listener(`${DISCONNECTED}: E91 retention reconnect`);
    };
    return {
      ...wire,
      call: async (method, params, options) => {
        calls += 1;
        let reading = readings.get(method);
        if (reading === undefined) { reading = { calls: 0, answers: 0 }; readings.set(method, reading); }
        reading.calls += 1;
        const delay = method === held?.method ? held : null;
        if (delay !== null) {
          delay.remaining -= 1;
          if (delay.remaining === 0) held = null;
          delay.entered();
        }
        try {
          const answer = await wire.call(method, params, options);
          await delay?.ready;
          return answer;
        } finally { reading.answers += 1; }
      },
      onClose: (listener) => {
        deaths.add(listener);
        const off = wire.onClose?.(listener);
        return () => { deaths.delete(listener); off?.(); };
      },
    };
  };
  let current = wrap(first);
  let releaseHeld: (() => void) | null = null;
  return {
    current: () => current,
    again: async () => {
      if (closed) return err('retention wire is closed');
      try {
        const next = await connect();
        if (isClosed()) { next.close(); return err('retention wire is closed'); }
        current = wrap(next);
        connections += 1;
        return ok(current);
      } catch (error) {
        return err(error instanceof Error ? error.message : String(error));
      }
    },
    disconnect: () => { cut(); },
    hold: (method, answers = 1) => {
      if (!['transcript.tail', 'task.hunks', 'task.timeline'].includes(method)
        || !Number.isSafeInteger(answers) || answers < 1 || answers > MAX_HELD) {
        throw new Error('retention: hold needs a supported method and 1–32 answers');
      }
      if (closed) throw new Error('retention wire is closed');
      if (releaseHeld !== null) throw new Error('retention: an answer batch is already held');
      let waiting = 0;
      let release: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => { release = resolve; });
      const finish = (): void => {
        if (releaseHeld === finish) { held = null; releaseHeld = null; }
        release();
      };
      releaseHeld = finish;
      held = { method, remaining: answers, ready, entered: () => { waiting += 1; } };
      return { waiting: () => waiting, release: finish };
    },
    count: (method) => ({ ...readings.get(method) ?? { calls: 0, answers: 0 } }),
    calls: () => calls,
    connections: () => connections,
    close: () => { closed = true; releaseHeld?.(); current.close(); },
  };
};
