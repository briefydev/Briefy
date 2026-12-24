// The six limits: how the four sources fold, and the ceiling the machine keeps whatever the owner asks for.
import { describe, expect, it } from 'vitest';
import { KILL } from './budgets.js';
import { asLimitPatch, DEFAULT_LIMITS, fleetLine, holdsNote, limitLines, checkLanes, firstLine, doorLine, heldLine, holderOf, machineBytes, machineHolds, queuedLine, startBytes, resolveLimits, type Machine } from './limits.js';

const GB = 1024 * 1024 * 1024;
/** A machine no ceiling binds on: enough RAM and cores for anything these cases ask for. */
const ROOMY: Machine = { totalBytes: 64 * GB, cores: 64 };
const THREE = 3;
const EIGHT = 8;
/** A laptop: eight cores, and enough RAM that cores are what binds — the machine the addendum describes. */
const LAPTOP: Machine = { totalBytes: 16 * GB, cores: 9 };

describe('where a limit comes from', () => {
  it('is the default until something says otherwise, with as many workers as the machine holds', () => {
    expect(resolveLimits({ global: {}, repo: {}, settings: {}, machine: ROOMY })).toEqual({ ...DEFAULT_LIMITS, workers: machineHolds(ROOMY), here: machineHolds(ROOMY) });
    expect(machineHolds(ROOMY)).toBeGreaterThan(DEFAULT_LIMITS.workers);
    expect(resolveLimits({ global: {}, repo: {}, settings: {}, machine: LAPTOP })).toMatchObject({ workers: EIGHT, here: EIGHT });
    expect(resolveLimits({ global: {}, repo: {}, settings: {}, machine: { totalBytes: 64 * GB, cores: 3 } })).toMatchObject({ workers: 2, here: 2 });
  });

  it('takes the owner’s setting over the config, and the repo’s own declaration over both', () => {
    const folded = resolveLimits({ global: { workers: EIGHT, here: EIGHT }, repo: { here: THREE }, settings: { here: 4 }, machine: ROOMY });
    expect(folded.here).toBe(THREE);
    expect(folded.workers).toBe(EIGHT);
    expect(resolveLimits({ global: { here: EIGHT }, repo: {}, settings: { here: 4 }, machine: ROOMY }).here).toBe(4);
  });

  it('lets a repo lower the person’s daily money ceiling, never raise it', () => {
    const day = (repo: number): number => resolveLimits({ global: { dayUsd: 20 }, repo: { dayUsd: repo }, settings: {}, machine: ROOMY }).dayUsd;
    expect([day(5), day(500)]).toEqual([5, 20]);
  });

  it('follows the daemon’s number with the repo’s when nothing named one', () => {
    // Raising the daemon to eight must not leave every repo silently capped at the old six.
    expect(resolveLimits({ global: { workers: EIGHT }, repo: {}, settings: {}, machine: ROOMY }).here).toBe(EIGHT);
  });

  it('drops a field a file did not write rather than carrying it as nothing', () => {
    expect(asLimitPatch({ workers: EIGHT })).toEqual({ workers: EIGHT });
    expect(asLimitPatch({ workers: 0 })).toEqual({});
    expect(asLimitPatch('not an object')).toEqual({});
    expect(asLimitPatch({ spares: 0 })).toEqual({ spares: 0 });
    // The token limits of 2026-11-16 went on 2026-12-15: a file that still names one says nothing.
    expect(asLimitPatch({ taskRequestTokens: 3_000_000, goalRequestTokens: 9_000_000 })).toEqual({});
  });
});

const TWENTY = 20;
/** A box with cores to spare and almost no memory: the other bound, so neither is decoration. */
const THIN: Machine = { totalBytes: 2 * GB, cores: 32 };

describe('the ceiling the machine keeps', () => {
  it('holds what memory and cores allow, whichever is smaller', () => {
    expect(machineHolds(LAPTOP)).toBe(EIGHT);
    expect(machineHolds(THIN)).toBe(6);
    // Never zero: a machine that can hold no worker at all cannot run briefy.
    expect(machineHolds({ totalBytes: 0, cores: 1 })).toBe(1);
  });

  it('keeps its own number when the owner asks for more, and says both', () => {
    const folded = resolveLimits({ global: { workers: TWENTY }, repo: {}, settings: {}, machine: LAPTOP });
    expect(folded.workers).toBe(EIGHT);
    expect(folded.here).toBe(EIGHT);
    expect(holdsNote(TWENTY, machineHolds(LAPTOP))).toBe('you asked for 20; this machine holds about 8 at once — the rest queue');
    // Nothing to say when what was asked for fits.
    expect(holdsNote(THREE, EIGHT)).toBe('');
  });

  it('shares half the RAM in bytes, books only the worker at start, and runs checks two threads a lane', () => {
    const MB = 1024 * 1024;
    expect(machineBytes(LAPTOP)).toBe(8 * GB);
    // The measured 151 MB worker until one is weighed here; check bytes belong to running check lanes.
    expect(startBytes()).toBe(151 * MB);
    expect(startBytes(400 * MB)).toBe(400 * MB);
    expect(checkLanes(LAPTOP.cores)).toBe(4);
    expect(checkLanes(1)).toBe(1);
  });
});

describe('what the rows and the bar say', () => {
  const ROOM = { holds: TWENTY };

  it('names the repo’s own cap when that is what is holding the task', () => {
    expect(queuedLine({ here: { running: THREE, limit: THREE }, all: { taken: 4, limit: EIGHT }, place: 1, ...ROOM })).toBe('queued · 3 of 3 running here');
  });

  it('names the daemon’s when the repo has room and the daemon does not', () => {
    expect(queuedLine({ here: { running: 2, limit: EIGHT }, all: { taken: EIGHT, limit: EIGHT }, place: THREE, ...ROOM })).toBe('queued · 3rd for a slot · 8 of 8 running');
  });

  // A two-core box holds one worker. `here` follows `workers`, so the repo "at its cap" is the machine's ceiling and
  // not a cap of the repo's: the row read `1 of 1 running here`, and Briefy looked idle for no reason it gave.
  it('names the machine when its ceiling is the limit in the way, and never calls that the repo’s cap', () => {
    expect(queuedLine({ here: { running: 1, limit: 1 }, all: { taken: 1, limit: 1 }, place: 2, holds: 1 })).toBe('queued · 2nd for a slot · this machine holds 1');
    expect(queuedLine({ here: { running: 1, limit: 1 }, all: { taken: 1, limit: 1 }, place: 1, holds: 1 })).toBe('queued · next for a slot · this machine holds 1');
    // The owner's own lower limit is theirs to raise, not the machine's.
    expect(queuedLine({ here: { running: 2, limit: 2 }, all: { taken: 2, limit: 2 }, place: 1, holds: EIGHT })).toBe('queued · next for a slot · 2 of 2 running');
  });

  // Pressure is raised by no number the owner sets, so the row names the pressure and not a limit to raise.
  it('names the plan’s pace or the machine’s load when pressure is what slows the start', () => {
    expect(queuedLine({ here: { running: 1, limit: EIGHT }, all: { taken: 1, limit: 1 }, place: 1, ...ROOM, slowed: 'plan 88% used' })).toBe('queued · next for a slot · slowed: plan 88% used');
    // Nothing pressing reads exactly as before.
    expect(queuedLine({ here: { running: 1, limit: EIGHT }, all: { taken: EIGHT, limit: EIGHT }, place: 1, ...ROOM, slowed: '' })).toBe('queued · next for a slot · 8 of 8 running');
    expect(queuedLine({ here: { running: 4, limit: 9 }, all: { taken: 4, limit: 9 }, place: 1, holds: 9, blocked: 'memory' })).toBe('queued · next for a slot · memory budget in use');
    expect(queuedLine({ here: { running: 4, limit: 9 }, all: { taken: 4, limit: 4 }, place: 1, holds: 9, blocked: 'count', slowed: 'load 2.0 a core' })).toBe('queued · next for a slot · slowed: load 2.0 a core');
    expect(queuedLine({ here: { running: 4, limit: 4 }, all: { taken: 4, limit: 4 }, place: 1, holds: 9, blocked: 'count', slowed: 'memory 5% free' })).toBe('queued · next for a slot · 4 of 4 running');
  });

  it('reads back what holds a row without its rank, its place or the word slowed', () => {
    const slot = { here: { running: 1, limit: EIGHT }, all: { taken: 1, limit: 1 }, place: THREE, ...ROOM };
    expect([
      queuedLine({ ...slot, rank: 'build', slowed: 'plan 85% used' }), queuedLine({ ...slot, slowed: 'plan 85% used, memory 12% free' }),
      queuedLine({ ...slot, rank: 'review', lane: 'review', all: { taken: 4, limit: 4 } }), queuedLine({ ...slot, rank: 'build', here: { running: 1, limit: 1 }, all: { taken: 1, limit: 4 } }),
      queuedLine({ ...slot, rank: 'first', blocked: 'memory' }), queuedLine({ ...slot, slowed: 'task #7 on card "Wait for a slot · or not?"' }),
      heldLine('goal g3 paused'), doorLine('pid 412 ×200'), 'after #131', 'starting', '',
    ].map(holderOf)).toEqual([
      'plan 85% used', 'plan 85% used, memory 12% free', '4 of 4 reviews running', '1 of 1 running here',
      'memory budget in use', 'task #7 on card "Wait for a slot · or not?"', 'held: goal g3 paused', 'waits for a door', '', '', '',
    ]);
  });

  // S58: a row behind better-ranked work read `2nd for a slot` and nothing said why that went first.
  it('says the rank it waits in first, on the slot line and on the repo’s own', () => {
    expect(queuedLine({ here: { running: 2, limit: EIGHT }, all: { taken: EIGHT, limit: EIGHT }, place: 2, ...ROOM, rank: 'build' })).toBe('queued · build · 2nd for a slot · 8 of 8 running');
    expect(queuedLine({ here: { running: 2, limit: EIGHT }, all: { taken: EIGHT, limit: EIGHT }, place: 1, ...ROOM, rank: 'first' })).toBe('queued · put first by you · next for a slot · 8 of 8 running');
    expect(queuedLine({ here: { running: THREE, limit: THREE }, all: { taken: 4, limit: EIGHT }, place: 1, ...ROOM, rank: 'review' })).toBe('queued · review · 3 of 3 running here');
  });

  // 2026-11-03: `/first` frees no slot and stops nothing, so its reply never says it starts now; a login whose sessions
  // all run is named, since only one of them ending lets the task start.
  it('says /first moves the task ahead and starts it on the next slot, naming the login whose sessions all run', () => {
    const head = 'task #7 goes ahead of every waiter and starts when the next slot frees; nothing running is stopped for it';
    expect(firstLine({ taskId: '7', ahead: 0, held: '' })).toBe(head);
    expect(firstLine({ taskId: '7', ahead: 0, held: '', login: { adapter: 'codex-native', cap: 4 } })).toBe(`${head} · all 4 codex-native sessions are running, so it starts only when one of them ends`);
    expect(firstLine({ taskId: '7', ahead: 0, held: 'goal g3 paused' })).toBe(`${head} · held: goal g3 paused, so no slot goes to it until that lifts`);
    expect(firstLine({ taskId: '7', ahead: 2, held: '' })).toBe('task #7 goes ahead of every waiter but the 2 tasks you put first before it, and starts when the next slot frees; nothing running is stopped for it');
  });

  it('says a place the way it is read aloud', () => {
    const at = (place: number): string => queuedLine({ here: { running: 0, limit: EIGHT }, all: { taken: EIGHT, limit: EIGHT }, place, ...ROOM });
    expect([4, 11, 12, 13, 21, 22, 23, 111].map((place) => at(place).split(' · ')[1])).toEqual(['4th for a slot', '11th for a slot', '12th for a slot', '13th for a slot', '21st for a slot', '22nd for a slot', '23rd for a slot', '111th for a slot']);
  });

  it('gives the bar its fleet in the six words it has room for', () => {
    expect(fleetLine({ taken: 6, waiting: THREE, limit: EIGHT })).toBe('6/8 running · 3 queued');
  });

  it('says every limit on /status, and where a setting set one', () => {
    const lines = limitLines({ limits: { ...DEFAULT_LIMITS, here: THREE, fanOut: 0 }, note: 'you asked for 20; this machine holds about 8 at once — the rest queue', settings: { here: THREE } });
    expect(lines[0]).toBe(`limits · ${String(KILL.wipLimit)} workers at once · 3 workers in this repo · 1 warm spare · no sub-agents`);
    expect(lines[1]).toContain('$20 a goal · $50 a day');
    expect(lines[2]).toBe('set by you: at most 3 workers at once');
  });
});

// Scale step 5 (`scale.countFollowsMemory`): the count is the byte budget over one worker,
// with no fixed six and no cores−1; a number the config, a setting or the repo asks for still holds.
describe('the count by memory (scale step 5)', () => {
  const MB = 1_048_576;
  const MAC = { totalBytes: 16 * 1024 * MB, cores: 2, workerBytes: 250 * MB };
  it('holds what the bytes hold, whatever the cores, and the fixed count as before', () => {
    expect([machineHolds(MAC, { count: 'memory' }), machineHolds(MAC), machineHolds({ ...MAC, totalBytes: MB }, { count: 'memory' })]).toEqual([32, 1, 1]);
  });
  it('makes that the default, under any number asked for, as the fixed count makes memory and cores−1 its own', () => {
    const none = resolveLimits({ global: {}, repo: {}, settings: {}, machine: MAC, count: 'memory' });
    const asked = resolveLimits({ global: { workers: 4 }, repo: {}, settings: {}, machine: MAC, count: 'memory' });
    const fixed = resolveLimits({ global: {}, repo: {}, settings: {}, machine: { ...MAC, cores: 32 } });
    expect([none.workers, none.here, asked.workers, fixed.workers]).toEqual([32, 32, 4, 31]);
  });
});

