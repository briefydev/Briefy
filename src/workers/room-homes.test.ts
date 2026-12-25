// An ended room's home is given back a week on (task row 82), and no other home is touched.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORKER } from '../core/budgets.js';
import type { Store } from '../memory/store.js';
import { freshStore } from '../harness/fixture.js';
import { tempDir } from './fixture.js';
import { homeAside, homeBack, sweepRoomHomes } from './room-homes.js';

const WEEK_ON = Date.now() + (WORKER.reclaimAfterDays + 1) * 86_400_000;

/** One task per case, each with a home under a fresh vendor directory — and a home no row names. */
const setUp = async (): Promise<{ readonly store: Store; readonly vendor: string; readonly id: Readonly<Record<string, string>> }> => {
  const store = freshStore();
  const vendor = await tempDir();
  const cases = { killed: ['failed', 's1'], merged: ['merged', 's2'], open: ['running', 's3'], standing: ['done', 's4'], blocked: ['blocked', 's5'], task: ['failed', ''] } as const;
  const id: Record<string, string> = {};
  for (const [name, [state, room]] of Object.entries(cases)) {
    const t = store.addTask(name, 'implement');
    if (!t.ok) throw t.error;
    store.updateTask(t.value, { state, room });
    id[name] = t.value;
  }
  for (const home of [...Object.values(id), 'nobody']) {
    mkdirSync(join(vendor, `room-${home}`, 'sessions'), { recursive: true });
    writeFileSync(join(vendor, `room-${home}`, 'sessions', 'one.jsonl'), '{}\n');
  }
  return { store, vendor, id };
};

const homeOf = (vendor: string, id: string | undefined): boolean => existsSync(join(vendor, `room-${id ?? ''}`));

describe('sweepRoomHomes', () => {
  it('removes the home of a room killed or merged a week ago, and keeps every other', async () => {
    const { store, vendor, id } = await setUp();
    const removed = await sweepRoomHomes(store, vendor, WEEK_ON);
    expect([...removed].sort()).toEqual([`room-${id['killed'] ?? ''}`, `room-${id['merged'] ?? ''}`].sort());
    expect(homeOf(vendor, id['killed']) || homeOf(vendor, id['merged'])).toBe(false);
    // A room that comes back (open, past /done), a blocked one, a plain task's id, and a home no row names: kept.
    for (const kept of [id['open'], id['standing'], id['blocked'], id['task'], 'nobody']) expect(homeOf(vendor, kept)).toBe(true);
  });

  it('keeps an ended room’s home inside the week', async () => {
    const { store, vendor, id } = await setUp();
    expect(await sweepRoomHomes(store, vendor)).toEqual([]);
    expect(homeOf(vendor, id['killed'])).toBe(true);
  });

  // Task row 113: a switch sets the home its CLI ran on aside — never shared with the next CLI — and the sweep takes those
  // with the room's own.
  it('sets a switched room’s home aside, one per CLI, and gives them back with the room’s', async () => {
    const { store, vendor, id } = await setUp();
    const killed = id['killed'] ?? '';
    await homeAside(killed, 'codex', vendor);
    expect([homeOf(vendor, killed), existsSync(join(vendor, `room-${killed}~codex`, 'sessions', 'one.jsonl'))]).toEqual([false, true]);
    mkdirSync(join(vendor, `room-${killed}`), { recursive: true });
    await homeAside(killed, 'codex', vendor);
    expect(existsSync(join(vendor, `room-${killed}~codex`, 'sessions'))).toBe(false);
    await homeAside(id['open'] ?? '', 'gemini', vendor);
    const removed = await sweepRoomHomes(store, vendor, WEEK_ON);
    expect(removed).toContain(`room-${killed}~codex`);
    expect([existsSync(join(vendor, `room-${killed}~codex`)), existsSync(join(vendor, `room-${id['open'] ?? ''}~gemini`))]).toEqual([false, true]);
  });

  it('gives a room its home back where a switch is not made, the other CLI’s set aside', async () => {
    const { vendor, id } = await setUp(), open = id['open'] ?? '', at = (home: string): boolean => existsSync(join(vendor, home, 'sessions', 'one.jsonl'));
    await homeAside(open, 'codex', vendor);
    mkdirSync(join(vendor, `room-${open}`), { recursive: true });
    await homeBack(open, { cli: 'codex', other: 'gemini' }, vendor);
    expect([at(`room-${open}`), existsSync(join(vendor, `room-${open}~codex`)), existsSync(join(vendor, `room-${open}~gemini`))]).toEqual([true, false, true]);
  });

  it('says nothing where there is no vendor directory', async () => {
    const { store, vendor } = await setUp();
    expect(await sweepRoomHomes(store, join(vendor, 'no-such-vendor'), WEEK_ON)).toEqual([]);
  });
});
