import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { createBus } from '../core/events.js';
import { freshStore } from '../harness/fixture.js';
import { tempDir } from '../workers/fixture.js';
import { onHost, saidBy } from '../workers/jail-fixture.js';
import { endLeftTurns } from './left-turns.js';
import type { Store } from './store.js';

/** Each turn the store holds, oldest first: where and what it was, and the ends kept for it. */
const turnsIn = (store: Store): readonly (readonly [repo: string, kind: string, input: string, ends: readonly string[]])[] => {
  const read = store.recent(['turn.started', 'turn.done', 'turn.error'], 1000, undefined, { order: 'oldest' });
  if (!read.ok) throw read.error;
  const turns: { readonly repo: string; readonly id: string; readonly kind: string; readonly input: string; readonly ends: string[] }[] = [];
  for (const e of read.value) {
    if (e.type === 'turn.started') turns.push({ repo: e.repo ?? '', id: e.turnId, kind: e.kind, input: e.input, ends: [] });
    else if (e.type === 'turn.done' || e.type === 'turn.error') turns.findLast((t) => t.id === e.turnId && t.repo === (e.repo ?? ''))?.ends.push(e.type === 'turn.done' ? 'done' : `error: ${e.message}`);
  }
  return turns.map((t) => [t.repo, t.kind, t.input, t.ends]);
};

describe('a turn the last daemon was killed in the middle of', () => {
  onHost('keeps each line typed before its answer began, and is ended exactly once by the next boot, in its own repo, with what its browser goal pressed', async () => {
    const db = join(await tempDir(), 'briefy.sqlite');
    const child = await saidBy([join(import.meta.dirname, 'left-turns-fixture.ts'), db], 'running');
    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));

    const store = freshStore(db);
    const open = [...['memory', 'command', 'task', 'unknown', 'event'].map((kind) => ['/repos/a', kind, `line of ${kind}`] as const), ['/repos/a', 'chat', 'line left'] as const, ['/repos/b', 'chat', 'line left'] as const];
    // As the killed daemon left it: every line is there, typed before any answer, and seven turns have no end.
    expect(turnsIn(store)).toEqual([['/repos/a', 'chat', 'line first', ['done']], ['/repos/a', 'command', '/status', ['done']], ...open.map((turn) => [...turn, []])]);

    const bus = createBus((event) => store.nextSeq(event, { persist: true }), undefined, { told: store.lastSeq() });
    expect(endLeftTurns(store, bus, 'stopped')).toEqual({ ok: true, value: 7 });
    expect(turnsIn(store)).toEqual([['/repos/a', 'chat', 'line first', ['done']], ['/repos/a', 'command', '/status', ['done']], ...open.map((turn) => [...turn, [turn[0] === '/repos/a' && turn[1] === 'chat' ? 'error: stopped · these may have run: click "Send"' : 'error: stopped']])]);
    // The boot after that finds nothing left to end.
    expect(endLeftTurns(store, bus, 'stopped')).toEqual({ ok: true, value: 0 });
    expect(turnsIn(store).filter(([, , , ends]) => ends.length !== 1)).toEqual([]);
    store.close();
  });
});
