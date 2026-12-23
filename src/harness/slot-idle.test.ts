// Front-door E6: slot time left idle, off the daemon's `wip.changed` record, counted only while its `daemon.up` marks hold
// it up. Each scenario is written out by hand with its sums worked in the comment, so every number below is the
// scenario's, not the code's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { waitFor, type Wait } from '../core/wait.js';
import { idleLine, idleOf } from './slot-idle.js';
import { BOOT_AT } from '../core/boot.js';
import { keepUpMarks, UP } from './up-marks.js';
import { err } from '../core/result.js';
import { rowSaved } from './task-row.js';
import { moveOf } from './slot-waits.js';
import { recording } from './fixture.js';
import type { Lane, Places } from '../core/semaphore.js';

const MINUTE = 60_000;
const HOUR = 3_600_000;
/** The record at `at`; its seq is its moment, so the order written is the order in time. */
const slots = (at: number, taken: number, waiting: number, limit: number): Stamped => ({ type: 'wip.changed', taken, waiting, limit, at, seq: at, repo: '' });
/** A record at `at` with the workers' places and the review places beside them. */
const lanes = (at: number, work: Places, reviews: Places): Stamped => ({ type: 'wip.changed', ...work, reviews, at, seq: at, repo: '' });
/** One life of the daemon: started at `since`, its mark there and a beat every `UP.beatMs` until `last`. */
const life = (since: number, last: number): readonly Stamped[] =>
  Array.from({ length: Math.floor((last - since) / UP.beatMs) + 1 }, (_, i): Stamped => ({ type: 'daemon.up', since, at: since + i * UP.beatMs, seq: since + i * UP.beatMs, repo: '' }));
/** Task `taskId`'s queued alert at `at`: with its typed wait, or none, as one written before waits were typed. */
const alert = (at: number, taskId: string, wait?: Wait): Stamped => ({ type: 'task.alert', taskId, kind: 'no-start', detail: 'queued', ...(wait === undefined ? {} : { wait }), at, seq: at, repo: 'r' });
/** Records and marks in the order they were written. */
const written = (...parts: readonly (readonly Stamped[])[]): readonly Stamped[] => parts.flat().sort((a, b) => a.seq - b.seq);

afterEach(() => {
  vi.useRealTimers();
});

describe('slot time left idle', () => {
  it('keeps refused task, goal and PR writes out of slot waits and their idle attribution', () => {
    const { bus, seen: heard } = recording();
    for (const id of ['done-task', 'merged-task', 'g1', 'pr-work']) {
      expect(rowSaved(bus, id, err(new Error('stale lifecycle write')))).toBe(false);
    }
    expect(heard).toHaveLength(4);
    expect(heard.every((event) => event.type === 'task.alert' && event.kind === 'declared')).toBe(true);
    expect(heard.map(moveOf)).toEqual([undefined, undefined, undefined, undefined]);
    const events = written(life(0, HOUR), [slots(0, 0, 1, 1), alert(0, 'actually-queued', waitFor.capacity('count'))],
      heard.map((event) => ({ ...event, at: HOUR / 2, seq: HOUR / 2 })));
    expect(Object.keys(idleOf(events, { from: 0, to: HOUR }).why)).toEqual(['slot']);
  });

  // The window is 0–10 h and the daemon up through it. Before it (at -1 h): 1 of 2 taken, nothing waiting — it holds
  // 0–2 h: 4 slot-hours, 2 free. 2 h: the cap is 4, 1 taken, 3 wait (held by a repo cap or memory) — 2–5 h: 12
  // slot-hours, 9 free, all 9 while work waited. 5 h: the cap drops to 2 under 3 running — 5–6 h: 2 slot-hours, none
  // free, 1 taken past the cap. 6 h: a cap of 0 — 6–8 h has no share to give: 2 h unavailable. 8 h: 2 of 2 taken, 1
  // waiting — 8–10 h: 4, none free. In all: 22 slot-hours, 11 free (50%), 9 while work waited (41%), 2 with nothing
  // waiting (9%).
  // No alert in the log names the 3 that wait at 2–5 h: their 9 free slot-hours are held by a wait of unknown kind.
  const week = [slots(2 * HOUR, 1, 3, 4), slots(5 * HOUR, 3, 0, 2), slots(6 * HOUR, 0, 0, 0), slots(8 * HOUR, 2, 1, 2)];

  it('integrates the cap once over each stretch, apart from free while work waited, past a lowered cap, and at a cap of 0', () => {
    const up = life(-HOUR, 10 * HOUR);
    const idle = idleOf(written(week, up.filter((m) => m.at >= 0)), { from: 0, to: 10 * HOUR }, [slots(-HOUR, 1, 0, 2), ...up.filter((m) => m.at < 0).slice(-1)]);
    expect(idle).toEqual({ slotMs: 22 * HOUR, freeMs: 11 * HOUR, waitedMs: 9 * HOUR, overMs: HOUR, downMs: 0, unknownMs: 0, noCapMs: 2 * HOUR, why: { unknown: 9 * HOUR } });
    expect(idleLine(idle, 7)).toBe('slot time, last 7 days: 50% free of 22.0 slot-hours — 41% while work waited, 9% with nothing waiting · of the free slot-hours while work waited: 9.0 held by a wait of unknown kind · 1.0 slot-hours taken past a lowered cap · 2.0 h at a cap of 0, unavailable');
  });

  // Up through 0–2 h. 0–1 h: a record from before reviews had places of their own, 1 of 2 workers' taken and nothing
  // waiting — 2 slot-hours, 1 free; the reviews' hour is unknown. 1–2 h: 1 of 2 workers' places free while a build waits
  // on a slot, and 1 of 2 review places free while a review waits on memory. Each lane sets its free place against its
  // own task's wait: the workers' 4 slot-hours, 2 free, 1 while the build waited; the reviews' 2, 1 free, 1 while the
  // review waited.
  it('counts the review places apart from the workers’, each against its own tasks’ waits', () => {
    const events = written(life(0, 2 * HOUR), [slots(0, 1, 0, 2), lanes(HOUR, { taken: 1, waiting: 1, limit: 2 }, { taken: 1, waiting: 1, limit: 2 })], [alert(HOUR, 'b1', waitFor.capacity('count')), alert(HOUR, 'r1', waitFor.capacity('memory'))]);
    const laneOf = (id: string): Lane => (id === 'r1' ? 'review' : 'work');
    expect(idleOf(events, { from: 0, to: 2 * HOUR }, [], { lane: 'work', laneOf })).toEqual({ slotMs: 4 * HOUR, freeMs: 2 * HOUR, waitedMs: HOUR, overMs: 0, downMs: 0, unknownMs: 0, noCapMs: 0, why: { slot: HOUR } });
    const reviews = idleOf(events, { from: 0, to: 2 * HOUR }, [], { lane: 'review', laneOf });
    expect(reviews).toEqual({ slotMs: 2 * HOUR, freeMs: HOUR, waitedMs: HOUR, overMs: 0, downMs: 0, unknownMs: HOUR, noCapMs: 0, why: { memory: HOUR } });
    expect(idleLine(reviews, 7, 'review place time')).toMatch(/^review place time, last 7 days: 50% free of 2\.0 slot-hours — 50% while work waited/u);
  });

  // Up through 0–2 h at a cap of 2, 1 taken, 1 review waiting on memory. 0–1 h: a record that says no review places, so
  // the review waited for one of the only places there were, 1 of them free: its wait is the workers' places', known as
  // memory. 1–2 h: a record that says both, the review waiting for a review place: the workers' free place waits for
  // nobody. The review places are unknown for the first hour and counted for the second.
  it('sets a review’s wait against the workers’ places only where the record says no review places', () => {
    const events = written(life(0, 2 * HOUR), [slots(0, 1, 1, 2), alert(0, 'r1', waitFor.capacity('memory')), lanes(HOUR, { taken: 1, waiting: 0, limit: 2 }, { taken: 0, waiting: 1, limit: 2 })]);
    const laneOf = (id: string): Lane => (id === 'r1' ? 'review' : 'work');
    const idle = (lane: Lane) => idleOf(events, { from: 0, to: 2 * HOUR }, [], { lane, laneOf });
    expect(idle('work')).toMatchObject({ slotMs: 4 * HOUR, freeMs: 2 * HOUR, waitedMs: HOUR, unknownMs: 0, why: { memory: HOUR } });
    expect(idle('review')).toMatchObject({ slotMs: 2 * HOUR, freeMs: 2 * HOUR, waitedMs: 2 * HOUR, unknownMs: HOUR, why: { memory: HOUR, beyond: HOUR } });
  });

  // Up through 0–4 h. No record before the window: 0–3 h is unknown, never idle. 3–4 h: 0 of 1 taken, nothing waiting —
  // 1 slot-hour, free. A record after the window's end changes nothing. With no record and no mark at all, the whole
  // window is the daemon not known up, and there is no share to give.
  it('says the time before any record is unavailable, and with no record at all gives no share', () => {
    const idle = idleOf(written([slots(3 * HOUR, 0, 0, 1), slots(5 * HOUR, 1, 0, 1)], life(0, 4 * HOUR)), { from: 0, to: 4 * HOUR });
    expect(idle).toEqual({ slotMs: HOUR, freeMs: HOUR, waitedMs: 0, overMs: 0, downMs: 0, unknownMs: 3 * HOUR, noCapMs: 0, why: {} });
    expect(idleLine(idleOf([], { from: 0, to: 4 * HOUR }), 7)).toBe('slot time, last 7 days: unavailable — no time up with a slot record and a cap above 0 · 4.0 h the daemon was down or not known up, unavailable');
  });

  // 2 h up, 1 h down, 1 h up. The first life starts at 0 with 1 of 2 taken and beats until 2 h, when it stops; the next
  // starts at 3 h with none of 2 taken. 0–2 h: 4 slot-hours, 2 free. 2–3 h: down, unavailable — not 1 h more at the
  // first life's last record. 3–4 h: 2 slot-hours, 2 free. In all: 6 slot-hours, 4 free (67%), none while work waited.
  it('says the hour the daemon was down as unavailable, never idle or busy', () => {
    const events = written(life(0, 2 * HOUR), [slots(0, 1, 0, 2)], life(3 * HOUR, 4 * HOUR), [slots(3 * HOUR, 0, 0, 2)]);
    const idle = idleOf(events, { from: 0, to: 4 * HOUR });
    expect(idle).toEqual({ slotMs: 6 * HOUR, freeMs: 4 * HOUR, waitedMs: 0, overMs: 0, downMs: HOUR, unknownMs: 0, noCapMs: 0, why: {} });
    expect(idleLine(idle, 7)).toBe('slot time, last 7 days: 67% free of 6.0 slot-hours — 0% while work waited, 67% with nothing waiting · 1.0 h the daemon was down or not known up, unavailable');
  });

  // The window is 0–10 h, the cap 2 all through. 0–1 h: no mark yet — not known up (60 min). Life A starts at 1 h with
  // none taken and beats to 3 h; at 2 h one is taken and one waits. 1–2 h: 120 slot-minutes, 120 free; 2–3 h: 120, 60
  // free, all 60 while work waited. A stops after its 3 h beat: 3–4 h down (60 min). Life B starts at 4 h with none
  // taken and beats to 5 h, then not again until 7 h — the machine asleep: 5–7 h not known up (120 min) though the life
  // is the same. 4–5 h and 7–8 h: 120 slot-minutes each, all free. B's last beat is at 8 h and life C starts 5 min later
  // — less than a gap, but another life, so 8:00–8:05 is down (5 min). C starts with 1 of 2 taken and beats to 9:55, the
  // window's end 5 min after that beat: 8:05–10:00 is 115 min, 230 slot-minutes, 115 free. In all: 710 slot-minutes,
  // 535 free, 60 while work waited; 245 minutes the daemon was down or not known up.
  it('tells each life apart by its start, and holds a life up only while it beats', () => {
    const lifeA = [...life(HOUR, 3 * HOUR), slots(HOUR, 0, 0, 2), slots(2 * HOUR, 1, 1, 2)];
    const lifeB = [...life(4 * HOUR, 5 * HOUR), ...life(4 * HOUR, 8 * HOUR).filter((m) => m.at >= 7 * HOUR), slots(4 * HOUR, 0, 0, 2)];
    const cStart = 8 * HOUR + 5 * MINUTE;
    const lifeC = [...life(cStart, 9 * HOUR + 55 * MINUTE), slots(cStart, 1, 0, 2)];
    const idle = idleOf(written(lifeA, lifeB, lifeC), { from: 0, to: 10 * HOUR });
    expect(idle).toEqual({ slotMs: 710 * MINUTE, freeMs: 535 * MINUTE, waitedMs: 60 * MINUTE, overMs: 0, downMs: 245 * MINUTE, unknownMs: 0, noCapMs: 0, why: { unknown: 60 * MINUTE } });
  });

  // The daemon's own writer, read back: its boot (a minute into the process here) says the mark and the slots it starts
  // with, 1 of 2 taken, then a beat every ten minutes until it is stopped. Read from the process's start to the third
  // beat: the first minute is up with no slot record yet; the 30 minutes after it are 60 slot-minutes, 30 free.
  it('reads back the marks the daemon writes', () => {
    const said: Stamped[] = [];
    vi.useFakeTimers({ now: BOOT_AT + MINUTE });
    const bus = createBus();
    bus.subscribe((e) => said.push(e));
    const stop = keepUpMarks({ bus, slots: { state: () => ({ taken: 1, waiting: 0, limit: 2 }), reviews: () => ({ taken: 1, waiting: 1, limit: 2 }) } });
    vi.advanceTimersByTime(3 * UP.beatMs);
    stop();
    vi.advanceTimersByTime(UP.beatMs);
    expect(said.map((e) => e.type)).toEqual(['daemon.up', 'wip.changed', 'daemon.up', 'daemon.up', 'daemon.up']);
    // The review places ride beside the workers'; the slot time is the workers' places alone.
    expect(said[1]).toMatchObject({ taken: 1, limit: 2, reviews: { taken: 1, waiting: 1, limit: 2 } });
    const idle = idleOf(said, { from: BOOT_AT, to: BOOT_AT + MINUTE + 3 * UP.beatMs });
    expect(idle).toEqual({ slotMs: 60 * MINUTE, freeMs: 30 * MINUTE, waitedMs: 0, overMs: 0, downMs: 0, unknownMs: MINUTE, noCapMs: 0, why: {} });
  });

  // What held the work that waited beside a free slot, off the typed waits. Up through 0–6 h at a cap of 4.
  // Before the window (-30 min) task 7 is queued by an alert written before waits were typed: unknown kind.
  // 0 h: 2 of 4 taken, 3 waiting; task 8 waits on memory, task 9 on its repo's cap; task 12 waits in the merge queue
  // (a check, no slot) and task 13 says a `pr` alert (no wait) — neither is waiting work. 0–2 h: 2 free. The memory
  // wait takes one (2 slot-hours a free slot could have taken); the other goes to the two that could not take it,
  // one half each: unknown 1, repo 1. 2 h: 8 starts, 7 is dismissed; 3 of 4 taken, 1 waiting (9). 2–4 h: 1 free,
  // repo 2. 4 h: task 11 waits on a vendor window; 1 of 4 taken, 2 waiting (9, 11). 4–6 h: 3 free — repo 2, quota 2,
  // and 2 more free than what waited. 6 h: 9 is resumed, after the window. In all: 24 slot-hours, 12 free, all while
  // work waited — memory 2; repo 5, quota 2; unknown 1; beyond 2.
  it('splits the free time while work waited by what held it, and what a free slot could have taken', () => {
    const up = life(-HOUR, 6 * HOUR);
    const said = written(up.filter((m) => m.at >= 0), [
      slots(0, 2, 3, 4), alert(0, '8', waitFor.capacity('memory')), alert(0, '9', waitFor.capacity('here')),
      alert(0, '12', waitFor.evidence('queue/x')), alert(0, '14', waitFor.vendor('waiting-model')),
      { type: 'task.alert', taskId: '13', kind: 'pr', detail: 'opened', at: 0, seq: 0, repo: 'r' },
      { type: 'task.started', taskId: '8', workerId: 'w', adapter: 'a', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, at: 2 * HOUR, seq: 2 * HOUR, repo: 'r' },
      { type: 'task.dismissed', taskId: '7', at: 2 * HOUR, seq: 2 * HOUR, repo: 'r' }, slots(2 * HOUR, 3, 1, 4),
      alert(4 * HOUR, '11', waitFor.quota(5 * HOUR)), slots(4 * HOUR, 1, 2, 4),
      { type: 'task.resumed', taskId: '9', at: 6 * HOUR, seq: 6 * HOUR, repo: 'r' },
    ]);
    const idle = idleOf(said, { from: 0, to: 6 * HOUR }, [...up.filter((m) => m.at < 0).slice(-1), alert(-HOUR / 2, '7')]);
    expect(idle).toEqual({ slotMs: 24 * HOUR, freeMs: 12 * HOUR, waitedMs: 12 * HOUR, overMs: 0, downMs: 0, unknownMs: 0, noCapMs: 0, why: { memory: 2 * HOUR, repo: 5 * HOUR, quota: 2 * HOUR, unknown: HOUR, beyond: 2 * HOUR } });
    expect(idleLine(idle, 7)).toBe("slot time, last 7 days: 50% free of 24.0 slot-hours — 50% while work waited, 0% with nothing waiting · of the free slot-hours while work waited: 2.0 a free slot could have taken (memory 2.0); 7.0 it could not take anyway (its repo's own cap 5.0, a vendor window 2.0); 1.0 held by a wait of unknown kind; 2.0 more free than what waited");
  });
});
