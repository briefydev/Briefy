import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { bareMadeRepo, madeIn, quietWorker, readyToMerge, untilEvent } from './kit.js';
import { bootScripted } from './scripted.js';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshStore } from '../harness/fixture.js';
import { forRepo } from '../memory/store-repo.js';
import { err } from '../core/result.js';

afterEach(() => { vi.useRealTimers(); });

const watching = (type: string) => {
  vi.useFakeTimers();
  return { bus: createBus(), match: vi.fn((e: { readonly type: string }) => e.type === type), ended: vi.fn() };
};

it('seeds merge-ready work with durable evidence in its attachment, and refuses receipt-save failure', () => {
  const store = freshStore(':memory:');
  const scoped = forRepo(store, '/scripted');
  try {
    readyToMerge({ store: scoped }, { id: '1', branch: 'feat/fake', summary: 'scripted work' });
    expect(scoped.task('1')).toMatchObject({ value: { state: 'done', branch: 'feat/fake', repo: '/scripted', summary: 'scripted work' } });
    const events = scoped.events('1', 10, ['task.done']);
    if (!events.ok) throw events.error;
    const event = events.value[0];
    if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('scripted completion proof missing');
    expect(scoped.findReceipt(event.completion.receipt)).toMatchObject({ value: { name: 'task-completion' } });
    const saving = vi.spyOn(scoped, 'keepReceipt').mockReturnValue(err(new Error('disk full')));
    expect(() => { readyToMerge({ store: scoped }, { id: '2', branch: 'feat/failed', summary: 'unsaved' }); }).toThrow('disk full');
    expect(scoped.task('2')).toMatchObject({ value: { state: 'queued' } });
    saving.mockRestore();
  } finally { store.close(); }
});

describe('eval event waits (S238)', () => {
  it('reports a failed start immediately and stops listening, rather than waiting for an impossible started event', async () => {
    const { bus, match, ended } = watching('task.started');
    const waiting = untilEvent({ bus }, match, { ms: 60_000, failed: (e) => e.type === 'task.failed' ? e.message : null }).catch(ended);
    bus.emit({ type: 'task.failed', taskId: '1', message: 'worker could not start' });
    await Promise.resolve();
    expect(ended).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledWith(new Error('worker could not start'));
    const calls = match.mock.calls.length;
    bus.emit({ type: 'task.failed', taskId: '1', message: 'a later failure' });
    expect(match).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
    await waiting;
  });

  it('bounds a missing event and removes the listener and timer on either ending', async () => {
    const { bus, match, ended } = watching('chat.cleared');
    const missing = untilEvent({ bus }, match, { ms: 60_000 }).catch(ended);
    await vi.advanceTimersToNextTimerAsync();
    expect(ended).toHaveBeenCalledWith(new Error('timed out waiting for eval event after 60000 ms'));
    bus.emit({ type: 'chat.cleared' });
    expect(match).not.toHaveBeenCalled();
    await missing;

    const accepted = untilEvent({ bus }, match, { ms: 60_000 });
    bus.emit({ type: 'chat.cleared' });
    await accepted;
    bus.emit({ type: 'chat.cleared' });
    expect(match).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    for (const ms of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(untilEvent({ bus }, match, { ms })).rejects.toThrow('event wait budget must be positive finite milliseconds');
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

// The owner, 2026-11-30: the Reel may be cut here or handed on, so its case passes on a film made in the folder.
it('lists the files a run made in a folder that match, and none of git’s own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'made-in-'));
  mkdirSync(join(dir, 'Exports'));
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, 'Exports', 'reel.mp4'), '');
  writeFileSync(join(dir, '.git', 'x.mp4'), '');
  writeFileSync(join(dir, 'brief.md'), '');
  expect(madeIn(dir, /\.mp4$/u)).toEqual([join('Exports', 'reel.mp4')]);
  expect(madeIn(join(dir, 'none'), /\.mp4$/u)).toEqual([]);
});

// The bank run of 2026-12-05: in a plain folder the arm said "no worker available: log into a worker CLI first" with the
// worker signed in. A bare folder has no workers until it is a repo; it is made one as a full-auto line makes it, no card.
it('makes a plain folder a repo with no card, and its workers start', async () => {
  const bare = mkdtempSync(join(tmpdir(), 'briefy-bare-'));
  writeFileSync(join(bare, 'notes.txt'), 'a plain folder\n');
  const b = await bootScripted(quietWorker(), bare);
  const asked: string[] = [];
  b.bus.subscribe((e) => { if (e.type === 'question.asked') asked.push(e.text); });
  try {
    expect([b.repo, Boolean(b.runner)]).toEqual(['', false]);
    await bareMadeRepo(b, bare);
    expect([b.repo !== '', Boolean(b.runner), existsSync(join(bare, '.git')), asked]).toEqual([true, true, true, []]);
  } finally { await b.stop(); }
});
