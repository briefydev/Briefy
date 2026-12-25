// **What a turn of an open Codex worker leaves running is ended with it**: its sub-agents' turns, which run on threads of their
// own, and the commands left in the background, which outlive the turn that started them.
import { isObject } from '../core/schema.js';
import type { AppServer, Notice } from '../providers/codex-app.js';
import { drainNative, nativeIdOf } from './native-lease.js';

export type Threads = {
  /** Ends every turn and every background command; false where Codex did not confirm it. */
  readonly end: () => Promise<boolean>;
  readonly close: () => void;
};

export const threadsOf = (server: AppServer): Threads => {
  /** The turn of each thread that runs one, and every thread open. */
  const running = new Map<string, string>(), open = new Set<string>();
  let quiet: (() => void) | null = null;
  const heard = ({ method, params }: Notice): void => {
    const thread = params['threadId'], turn = isObject(params['turn']) ? nativeIdOf(params['turn']) : null;
    if (typeof thread !== 'string') return;
    open.add(thread);
    if (method === 'turn/started' && turn !== null) running.set(thread, turn);
    if (method === 'turn/completed') running.delete(thread);
    if (method === 'thread/closed') { running.delete(thread); open.delete(thread); }
    if (running.size === 0) quiet?.();
  };
  const close = server.watch(heard);
  return {
    close,
    end: async () => {
      const ended = new Promise<void>((resolve) => { quiet = resolve; if (running.size === 0) resolve(); });
      for (const [threadId, turnId] of running) void server.call('turn/interrupt', { threadId, turnId });
      if (!await drainNative(ended)) return false;
      const cleaned = await Promise.all([...open].map((threadId) => server.call('thread/backgroundTerminals/clean', { threadId })));
      return cleaned.every((one) => one.ok);
    },
  };
};
