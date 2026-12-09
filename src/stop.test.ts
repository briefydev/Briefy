// What `briefy stop` refuses for, and how it names it (the first-time walk, 2026-11-28): "1 task is running on this
// daemon" came for an agent tab closed days before, its resume failed, no program running — counted from the board's
// lanes — and named no task.
import { describe, expect, it } from 'vitest';
import { fakeClient } from './evals/frame-fixture.js';
import { heldTasks, holdsWork } from './stop.js';
import { busyNote } from './stop-note.js';

const lanes = [{ repo: '/Users/dev/linkbox', name: 'linkbox', attached: true, tasks: 1, counts: { running: 0, 'needs you': 1 } }];

describe('what a stop would cut', () => {
  it('is what the daemon says holds a worker, never a row that needs you with no process', async () => {
    const idle = fakeClient((method) => (method === 'daemon.held' ? [] : method === 'repos.list' ? lanes : null));
    const held = await heldTasks(idle.client);
    expect([held, holdsWork(held), idle.calls]).toEqual([{ count: 0, named: [] }, false, ['daemon.held']]);
  });

  it('names each task: where it is, what it is doing, and for how long', async () => {
    const now = 1_000_000;
    const named = [{ id: '12', repo: 'linkbox', doing: 'running', since: now - 131_000 }, { id: '14', repo: 'api', doing: 'waiting on your answer', since: now - 5_000 }, { id: '18', repo: 'linkbox', doing: 'agent tab, working' }];
    const busy = fakeClient((method) => (method === 'daemon.held' ? named : null));
    const held = await heldTasks(busy.client);
    expect(holdsWork(held)).toBe(true);
    expect(busyNote(held, now)).toBe('3 tasks hold a worker on this daemon — #12 in linkbox: running 2m11s · #14 in api: waiting on your answer 5s · #18 in linkbox: agent tab, working — stopping pauses them where they stand, resumable by id; `briefy stop --force` stops it anyway');
  });

  // A live walk, 2026-11-30: a review held the stop, "running" said nothing of what stopping it cost, and the walk forced it.
  it('says plainly that a review only reads, and still leaves the daemon running', async () => {
    const reviews = fakeClient((method) => (method === 'daemon.held' ? [{ id: '7', repo: 'linkbox', doing: 'reviewing', since: 0 }] : null));
    const held = await heldTasks(reviews.client);
    expect([holdsWork(held), held?.count]).toEqual([true, 1]);
    expect(busyNote(held, 0)).toBe('1 task holds a worker on this daemon — #7 in linkbox: reviewing 0s — a review only reads, so stopping changes nothing of yours: it loses the review so far, and `/review <task> again` asks for a fresh one. wait for it to finish, or `briefy stop --force` stops it now');
  });

  it('counts the lanes of a daemon too old to name them, as before', async () => {
    const old = fakeClient((method) => (method === 'repos.list' ? lanes : null), (method) => (method === 'daemon.held' ? 'unknown method: daemon.held' : null));
    const held = await heldTasks(old.client);
    expect(held).toEqual({ count: 1, named: [] });
    expect(busyNote(held, 0)).toContain('1 task is running on this daemon — stopping pauses it where it stands');
  });

  it('is unknown, not idle, for a daemon that answered nothing readable', async () => {
    const said = fakeClient((method) => (method === 'daemon.held' ? 'not a list' : null));
    const held = await heldTasks(said.client);
    expect([held, holdsWork(held)]).toEqual([null, true]);
    expect(busyNote(held, 0)).toContain('did not say whether tasks are running');
  });
});
