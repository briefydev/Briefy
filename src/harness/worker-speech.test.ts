// A worker's prose on the bus: the transcript keeps whole sentences, and what is not said yet goes out live.
import { expect, it } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { speech } from './worker-speech.js';
import { observe, oneStepWorker } from '../evals/kit.js';
import { emptyWatched, reduceWatched } from '../ui/screens/live-worker.js';

it('shows the words not yet said live, and says each sentence once it ends', () => {
  const heard: string[] = [];
  const words = (e: Stamped): void => {
    if (e.type === 'worker.text' || e.type === 'worker.delta') heard.push(`${e.type} ${e.text}`);
  };
  const said = speech(createBus(0, words), { taskId: '7', workerId: 'w7' });
  said.add('Hello wor');
  expect(heard).toEqual(['worker.delta Hello wor']);
  said.add('ld. Next');
  expect(heard.slice(1)).toEqual(['worker.text Hello world. ', 'worker.delta Next']);
  said.add(' ');
  said.end();
  expect(heard.slice(3)).toEqual(['worker.delta Next ', 'worker.text Next']);
  said.add('Done.\n');
  expect(heard.slice(5)).toEqual(['worker.text Done.\n']);
});

it('marks what a worker keeps right after a thought, once each, and never keeps the thought', async () => {
  const { b, seen } = await observe(oneStepWorker(async function* thinking() {
    await Promise.resolve();
    const read = (id: string): { readonly type: 'tool'; readonly name: string; readonly input: unknown; readonly parent: null; readonly id: string } => ({ type: 'tool', name: 'Read', input: { file_path: 'a.ts' }, parent: null, id });
    yield { type: 'thinking', subject: 'the budget', ended: true, tokens: 0 };
    yield read('r1');
    yield read('r2');
    yield { type: 'thinking', subject: '', ended: false, tokens: 0 };
    yield { type: 'text', text: 'Found it.\n' };
    yield read('r3');
  }));
  try {
    const outcome = await b.runner?.run('1', 'read the notes', 'implement');
    expect(outcome?.ok).toBe(true);
    const kept = b.store.events('1', 100, ['worker.tool', 'worker.text', 'worker.thinking']);
    if (!kept.ok) throw kept.error;
    expect(kept.value.map((e) => [e.type, 'thought' in e])).toEqual([['worker.tool', true], ['worker.tool', false], ['worker.text', true], ['worker.tool', false]]);
  } finally {
    await b.stop();
  }
  expect(seen.filter((e) => e.type === 'worker.thinking')).toHaveLength(2);
});

// The owner, 2026-10-23 ("everything should look alive"): what streams between a worker's calls — the call it is writing,
// a running call's output, a thought's running estimate — reaches the bus live, and the pane holds it until what it was
// about lands.
it('relays the call being written, a running call’s output and a thought’s estimate, live, to the pane', async () => {
  const { b, seen } = await observe(oneStepWorker(async function* streaming() {
    await Promise.resolve();
    yield { type: 'thinking', subject: '', ended: false, tokens: 0 };
    yield { type: 'thinking', subject: '', ended: false, tokens: 640 };
    yield { type: 'calling', id: 'w1', name: 'Write', input: { file_path: 'notes.md' }, lines: 12 };
    yield { type: 'progress', id: 'w1', lines: ['line 11', 'line 12'] };
  }));
  try {
    const outcome = await b.runner?.run('1', 'write the notes', 'implement');
    expect(outcome?.ok).toBe(true);
  } finally {
    await b.stop();
  }
  const live = seen.filter((e) => (e.type === 'worker.thinking' || e.type === 'worker.calling' || e.type === 'worker.progress') && e.taskId === '1');
  expect(live.map((e) => e.type)).toEqual(['worker.thinking', 'worker.thinking', 'worker.calling', 'worker.progress']);
  expect(live[1]).toMatchObject({ tokens: 640 });
  expect(live[2]).toMatchObject({ callId: 'w1', name: 'Write', input: { file_path: 'notes.md' }, lines: 12 });
  const upTo = (type: string): Stamped[] => seen.slice(0, seen.findIndex((e) => e.type === type) + 1);
  expect(upTo('worker.calling').reduce(reduceWatched, emptyWatched).calling?.['1']).toMatchObject({ name: 'Write', lines: 12 });
  expect(upTo('worker.progress').reduce(reduceWatched, emptyWatched).progress?.['1']).toMatchObject({ id: 'w1', lines: ['line 11', 'line 12'] });
});
