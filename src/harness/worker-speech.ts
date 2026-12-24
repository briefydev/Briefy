// A worker's prose on the bus: said in whole sentences for the transcript, and shown live while it is being written.
import { WORKER } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { completeSentences } from '../core/sentences.js';
import type { WorkerEvent } from '../workers/adapter.js';

type Thought = { readonly thought?: true };
/** `after`: whether the worker thought since the last row kept, which marks the next one, as nothing keeps the thought. */
export type Speech = { readonly add: (text: string) => void; readonly end: () => void; readonly thinks: () => void; readonly after: () => Thought };

/** Speech ends on a non-thinking event; structured events still follow the ordinary relay. */
export const relaySpeech = (said: Speech, ev: WorkerEvent, relay: (event: Exclude<WorkerEvent, { type: 'text' }>) => void): void => {
  if (ev.type === 'text') { said.add(ev.text); return; }
  if (ev.type === 'thinking') said.thinks();
  else said.end();
  relay(ev);
};

/** A worker's prose, said in whole sentences: deltas gather until one ends (`core/sentences.ts`); anything else the
 *  worker does, and the end of its turn, says what is left. The watcher still reads every raw delta. Words not said yet
 *  go out live each time they grow (`worker.delta`, never stored), so the pane shows them as they are written. */
export const speech = (bus: EventBus, who: { readonly taskId: string; readonly workerId: string }): Speech => {
  let buffer = '', thought: Thought = {};
  const after = (): Thought => { const had = thought; thought = {}; return had; };
  const say = (text: string): void => { bus.emit({ type: 'worker.text', ...who, text, ...after() }); };
  return {
    after, thinks: () => { thought = { thought: true }; },
    add: (text) => {
      const { done, rest } = completeSentences(buffer + text, WORKER.sentenceChars);
      done.forEach(say);
      buffer = rest;
      if (rest.trim() !== '') bus.emit({ type: 'worker.delta', ...who, text: rest });
    },
    end: () => {
      if (buffer.trim() !== '') say(buffer.trim());
      buffer = '';
    },
  };
};
