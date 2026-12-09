// A worker's prose on the bus: said in whole sentences for the transcript, and shown live while it is being written.
import { WORKER } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { completeSentences } from '../core/sentences.js';
import type { WorkerEvent } from '../workers/adapter.js';

export type Speech = { readonly add: (text: string) => void; readonly end: () => void };

/** Speech ends on a non-thinking event; structured events still follow the ordinary relay. */
export const relaySpeech = (said: Speech, ev: WorkerEvent, relay: (event: Exclude<WorkerEvent, { type: 'text' }>) => void): void => {
  if (ev.type === 'text') said.add(ev.text);
  else {
    if (ev.type !== 'thinking') said.end();
    relay(ev);
  }
};

/** A worker's prose, said in whole sentences: deltas gather until one ends (core/sentences.ts); anything else the
 *  worker does, and the end of its turn, says what is left. The watcher still reads every raw delta. What is not said
 *  yet goes out live each time it grows (`worker.delta`, never stored), so the pane shows the words as they are
 *  written (the owner, 2026-10-21) while the transcript keeps only the sentences, as before. */
export const speech = (bus: EventBus, who: { readonly taskId: string; readonly workerId: string }): Speech => {
  let buffer = '';
  const say = (text: string): void => {
    bus.emit({ type: 'worker.text', taskId: who.taskId, workerId: who.workerId, text });
  };
  return {
    add: (text) => {
      const { done, rest } = completeSentences(buffer + text, WORKER.sentenceChars);
      done.forEach(say);
      buffer = rest;
      if (rest.trim() !== '') bus.emit({ type: 'worker.delta', taskId: who.taskId, workerId: who.workerId, text: rest });
    },
    end: () => {
      if (buffer.trim() !== '') say(buffer.trim());
      buffer = '';
    },
  };
};
