import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshStore } from './fixture.js';
import { fleetCounts, fleetOf } from './fleet-counts.js';
import { tempDir } from '../workers/fixture.js';

type Row = Parameters<typeof fleetOf>[0][number];
let filed = 0;
const row = (patch: Partial<Row>): Row => ({ id: String((filed += 1)), state: 'queued', reviewOf: null, room: '', lastAction: '', summary: '', dismissedAt: 0, ...patch });
const room = (lastAction: string, patch: Partial<Row> = {}): Row => row({ state: 'running', room: 's', lastAction, ...patch });

describe('the fleet, by the phone\'s rules', () => {
  it('counts cards and rooms that ask as needing you, work apart from rooms, and leaves out what is dismissed', () => {
    const rows = [
      row({ state: 'running' }), row({ state: 'verifying' }), row({ state: 'done' }), row({ state: 'done', reviewOf: '1' }), row({}), row({ state: 'failed' }), row({ state: 'merged' }),
      row({ state: 'running', dismissedAt: 5 }),
      room('needs you · allow Edit?'), room('working · Edit a.ts'), room('idle · your turn'), room('checks failed: test — fix it'), room('', { state: 'done' }), room('', { state: 'failed', summary: 'exit 3' }),
      room('', { state: 'merged' }), room('', { state: 'failed', summary: 'killed by you: stopped from the board' }),
    ];
    expect(fleetOf(rows, [{}, {}])).toEqual({ needsYou: 3, working: 2, ready: 1, rooms: 6, end: false });
  });

  it('counts a room whose card is open by its card, once', () => {
    const asking = room('needs you · allow Edit?');
    expect(fleetOf([asking], [{ taskId: asking.id }])).toEqual({ needsYou: 1, working: 0, ready: 0, rooms: 0, end: false });
  });

  it('ends only where nothing needs you, works, is ready, and no room is more than at rest', () => {
    expect(fleetOf([], []).end).toBe(true);
    expect(fleetOf([row({}), room('closed · exit 3'), room('unknown · quiet')], [])).toEqual({ needsYou: 0, working: 0, ready: 0, rooms: 2, end: true });
    for (const one of [room('starting'), room('idle · your turn'), room('', { state: 'done' }), row({ state: 'done' })]) expect(fleetOf([one], []).end).toBe(false);
  });

  it('reads the projects the Mac lists: not one that left the sidebar, nor one whose folder is gone', async () => {
    const store = freshStore();
    const [here, left] = [await tempDir(), await tempDir()];
    for (const repo of [here, left, join(here, 'gone')]) {
      const id = store.addTask('work', 'implement');
      if (!id.ok) throw id.error;
      const saved = store.updateTask(id.value, { repo, state: 'running' });
      if (!saved.ok) throw saved.error;
    }
    expect(await fleetCounts({ store, archived: () => [left], cards: () => [] })).toEqual({ needsYou: 0, working: 1, ready: 0, rooms: 0, end: false });
    store.close();
  });
});
