// The six limits: what a written one reads as, how the four sources fold, and the ceiling the machine keeps
// whatever the owner asks for (P14).
import { describe, expect, it } from 'vitest';
import { BUDGET, KILL } from './budgets.js';
import { asLimitPatch, DEFAULT_LIMITS, fleetCountOf, fleetLine, fleetWorkersOf, holdsNote, limitLines, limitMeant, limitOfRule, limitSaid, limitsOfRules, checkLanes, firstLine, machineBytes, machineHolds, queuedLine, startBytes, resolveLimits, type LimitPatch, type Machine } from './limits.js';

const GB = 1024 * 1024 * 1024;
/** A machine no ceiling binds on: enough RAM and cores for anything these cases ask for. */
const ROOMY: Machine = { totalBytes: 64 * GB, cores: 64 };

/** Each line reads as no limit, said with the line so a failure names it. */
const readsNone = (lines: readonly string[]): void => {
  for (const line of lines) expect([line, limitOfRule(line)]).toEqual([line, null]);
};

describe('a limit the owner wrote', () => {
  it('reads the three forms the owner actually types', () => {
    expect(limitOfRule('run at most 3 workers here')).toEqual({ here: 3 });
    expect(limitOfRule('up to 8 in parallel')).toEqual({ workers: 8 });
    expect(limitOfRule('one at a time on this project')).toEqual({ here: 1 });
  });

  it('leaves money to the one grammar that already parses it', () => {
    // `spend up to $100 a goal` is P12's lift (`memory/rules.ts` liftOf), enforced by the floors. A second
    // reading of one sentence is how two surfaces come to disagree about one ceiling (R7).
    expect(limitOfRule('spend up to $100 a goal')).toBeNull();
    expect(limitOfRule('at most $10 a day')).toBeNull();
  });

  // Row 41: read anywhere in a row, "up to N … workers" made a note a limit — "the bot ran up to 9 workers at once" set
  // the fleet to 9. A limit is an order or a leave about the fleet, said whole; a statement about the past or about
  // someone else never is one.
  it('reads a limit off an order or a leave, never off a statement', () => {
    const SET: Readonly<Record<string, LimitPatch>> = {
      'run up to 9 workers at once': { workers: 9 },
      'you may run 9 workers': { workers: 9 },
      'limit workers to 4': { workers: 4 },
      'Run at most 3 workers here.': { here: 3 },
      'no more than 3 tasks at once': { workers: 3 },
      'at most 3 workers': { workers: 3 },
      'only 2 agents in parallel on this project': { here: 2 },
      'one task at a time': { workers: 1 },
    };
    for (const [line, limit] of Object.entries(SET)) expect([line, limitOfRule(line)]).toEqual([line, limit]);
    readsNone(['the bot ran up to 9 workers at once', 'we ran up to 9 workers', 'CI runs up to 9 workers in parallel', 'up to 9 workers ran at once yesterday', 'they run at most 3 workers here', 'run at most 3 workers here?', 'split the goal into at most 3 tasks']);
  });

  it('is not a limit just because it has a number in it', () => {
    // Every one of these is a real rule of some other kind: the grammar must not claim them.
    for (const line of ['never merge to main', 'always run npm test before every commit', 'at most 3 retries', 'ask me before deploy to production']) {
      expect(limitOfRule(line)).toBeNull();
    }
  });

  it('reads back as the sentence the ack puts after "kept for F_0:"', () => {
    expect(limitSaid({ here: 3 })).toBe('at most 3 workers at once');
    expect(limitSaid({ workers: 1 })).toBe('at most 1 worker at once');
    expect(limitSaid({ dayUsd: 40, goalUsd: 5 })).toBe('at most $5 a goal · at most $40 a day');
    expect(limitSaid({})).toBe('');
  });

  it('lets the newest rule win over an older one', () => {
    expect(limitsOfRules(['up to 8 in parallel', 'up to 2 in parallel'])).toEqual({ workers: 2 });
  });
});

/** Rule #1212, word for word as the owner's chat stored it (S198). */
const RULE_1212 = 'Until the owner says otherwise, run at most 2 workers globally and at most 2 workers in this repo: workers 2, here 2';

describe('a line that says several limits (S198)', () => {
  it('reads rule #1212 as two workers across the daemon and two in this repo', () => {
    expect(limitOfRule(RULE_1212)).toEqual({ workers: 2, here: 2 });
  });

  it('reads the owner’s short form and a count said globally', () => {
    expect([limitOfRule('workers 2'), limitOfRule('here 2'), limitOfRule('run at most 2 workers globally')]).toEqual([{ workers: 2 }, { here: 2 }, { workers: 2 }]);
  });

  it('sets nothing when its clauses give one field two numbers, or when any clause is no limit', () => {
    readsNone(['workers 2, workers 3', 'never merge to main, and run at most 3 workers', 'run at most 2 workers here and the bot ran up to 9 workers']);
  });

  it('takes the daemon’s count from a rule kept everywhere, or one that says globally or beside its own here', () => {
    expect([
      fleetCountOf({ text: 'run at most 2 workers at once', everywhere: true, own: true }),
      fleetCountOf({ text: 'run at most 2 workers at once', everywhere: false, own: true }),
      fleetCountOf({ text: 'run at most 2 workers globally', everywhere: false, own: true }),
      fleetCountOf({ text: RULE_1212, everywhere: false, own: true }),
      fleetCountOf({ text: 'run at most 3 workers here', everywhere: true, own: true }),
    ]).toEqual([2, null, 2, 2, null]);
  });

  it('takes no daemon count from a line the owner did not say, kept anywhere', () => {
    expect([fleetCountOf({ text: 'run at most 2 workers globally', everywhere: false, own: false }), fleetCountOf({ text: 'run at most 2 workers at once', everywhere: true, own: false })]).toEqual([null, null]);
  });

  // Scale step 5: the owner's "Run at most 9 workers globally" (#1625), kept for one repo, could only lower the count — a
  // rule's own "globally" is every repo's now, wherever it was kept; any other count kept for one repo only lowers it.
  it('lets a rule that says globally set the daemon’s count wherever it was kept, and any other one-repo count only lower it', () => {
    const repo = (text: string): { text: string; everywhere: boolean; own: boolean } => ({ text, everywhere: false, own: true });
    expect([
      fleetWorkersOf([repo('run at most 2 workers globally')], 6),
      fleetWorkersOf([repo('run at most 9 workers globally')], 6),
      fleetWorkersOf([{ text: 'run at most 4 workers at once', everywhere: true, own: true }, repo('run at most 9 workers globally')], 6),
      fleetWorkersOf([repo('run at most 3 workers globally'), { text: 'run at most 8 workers at once', everywhere: true, own: true }], 6),
      fleetWorkersOf([repo('run at most 3 workers here')], 6),
    ]).toEqual([{ workers: 2 }, { workers: 9 }, { workers: 9 }, { workers: 8 }, {}]);
    expect(fleetWorkersOf([repo('Run at most 9 workers globally and at most 9 workers in this repo: workers 9, here 9')], 6)).toEqual({ workers: 9 });
    expect(fleetWorkersOf([repo('run at most 9 workers here: workers 9, here 9')], 6)).toEqual({ workers: 6 });
  });

  it('knows a line that means a worker limit from one that asks, names none, or only counts workers', () => {
    expect([limitMeant('run at most 3 workers, and never merge to main'), limitMeant('workers 2'), limitMeant('can we run 2 workers?'), limitMeant('never merge to main')]).toEqual([true, true, false, false]);
    expect(['keep 2 workers busy', 'use 2 agents for every review', 'run vitest with 4 workers', 'split big goals across 2 workers', 'the bot ran up to 9 workers at once'].map(limitMeant)).toEqual([false, false, false, false, false]);
  });

  it('says both back, the repo’s with where it holds', () => {
    expect(limitSaid({ workers: 2, here: 2 })).toBe('at most 2 workers at once · at most 2 workers here');
  });
});

const THREE = 3;
const EIGHT = 8;

describe('where a limit comes from', () => {
  it('is the default until something says otherwise', () => {
    expect(resolveLimits({ global: {}, repo: {}, rules: {}, machine: ROOMY })).toEqual(DEFAULT_LIMITS);
  });

  it('takes the owner’s rule over the config, and the repo’s own declaration over both', () => {
    // A rule is global memory (A7), so it is the standing word wherever a repo has not said otherwise; a
    // declaration is about one repo and nothing else, so it wins there.
    const folded = resolveLimits({ global: { workers: EIGHT, here: EIGHT }, repo: { here: THREE }, rules: { here: 4 }, machine: ROOMY });
    expect(folded.here).toBe(THREE);
    expect(folded.workers).toBe(EIGHT);
    expect(resolveLimits({ global: { here: EIGHT }, repo: {}, rules: { here: 4 }, machine: ROOMY }).here).toBe(4);
  });

  it('follows the daemon’s number with the repo’s when nothing named one', () => {
    // Raising the daemon to eight must not leave every repo silently capped at the old six.
    expect(resolveLimits({ global: { workers: EIGHT }, repo: {}, rules: {}, machine: ROOMY }).here).toBe(EIGHT);
  });

  it('drops a field a file did not write rather than carrying it as nothing', () => {
    expect(asLimitPatch({ workers: EIGHT })).toEqual({ workers: EIGHT });
    expect(asLimitPatch({ workers: 0 })).toEqual({});
    expect(asLimitPatch('not an object')).toEqual({});
    expect(asLimitPatch({ spares: 0 })).toEqual({ spares: 0 });
    // A request's allowance is the owner's number too, read from the same file, and the goal ceiling until written.
    expect(asLimitPatch({ taskRequestTokens: 3_000_000 })).toEqual({ taskRequestTokens: 3_000_000 });
    expect(asLimitPatch({ goalRequestTokens: 0 })).toEqual({});
    expect([DEFAULT_LIMITS.taskRequestTokens, DEFAULT_LIMITS.goalRequestTokens]).toEqual([BUDGET.perTaskRequestTokens, BUDGET.perGoalRequestTokens]);
  });

  // Day ≥ request ≥ task: a request's allowance under a task's own cap stops every task of it before that cap, and the
  // cap's hand-on never runs (decision 19's first 2.0M, corrected to 3.5M on 2026-11-16).
  it('keeps every request allowance at or above a task’s own cap', () => {
    expect(DEFAULT_LIMITS.taskRequestTokens).toBeGreaterThanOrEqual(KILL.maxTaskTokens);
    expect(DEFAULT_LIMITS.goalRequestTokens).toBeGreaterThanOrEqual(KILL.maxTaskTokens);
  });
});

const TWENTY = 20;
/** A laptop: eight cores, and enough RAM that cores are what binds — the machine the addendum describes. */
const LAPTOP: Machine = { totalBytes: 16 * GB, cores: 9 };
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
    const folded = resolveLimits({ global: { workers: TWENTY }, repo: {}, rules: {}, machine: LAPTOP });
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

  // S58: a row behind a heal read `2nd for a slot` and nothing said why the heal went first.
  it('says the rank it waits in first, on the slot line and on the repo’s own', () => {
    expect(queuedLine({ here: { running: 2, limit: EIGHT }, all: { taken: EIGHT, limit: EIGHT }, place: 2, ...ROOM, rank: 'build' })).toBe('queued · build · 2nd for a slot · 8 of 8 running');
    expect(queuedLine({ here: { running: 2, limit: EIGHT }, all: { taken: EIGHT, limit: EIGHT }, place: 1, ...ROOM, rank: 'first' })).toBe('queued · put first by you · next for a slot · 8 of 8 running');
    expect(queuedLine({ here: { running: THREE, limit: THREE }, all: { taken: 4, limit: EIGHT }, place: 1, ...ROOM, rank: 'heal' })).toBe('queued · fixes a red branch · 3 of 3 running here');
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

  it('says every limit on /status, and where a rule set one', () => {
    const lines = limitLines({ limits: { ...DEFAULT_LIMITS, here: THREE }, note: 'you asked for 20; this machine holds about 8 at once — the rest queue', rules: { here: THREE } });
    expect(lines[0]).toBe(`limits · ${String(KILL.wipLimit)} workers at once · 3 workers in this repo · 1 warm spare · no sub-agents · 12 legs a task`);
    expect(lines[1]).toContain('$20 a goal · $50 a day');
    expect(lines[2]).toBe('kept from your rules: at most 3 workers at once');
  });
});

// Scale step 5 (`scale.countFollowsMemory`): the count is the byte budget over one worker,
// with no fixed six and no cores−1; a number the config, a rule or the repo asks for still holds.
describe('the count by memory (scale step 5)', () => {
  const MB = 1_048_576;
  const MAC = { totalBytes: 16 * 1024 * MB, cores: 2, workerBytes: 250 * MB };
  it('holds what the bytes hold, whatever the cores, and the fixed count as before', () => {
    expect([machineHolds(MAC, { count: 'memory' }), machineHolds(MAC), machineHolds({ ...MAC, totalBytes: MB }, { count: 'memory' })]).toEqual([32, 1, 1]);
  });
  it('makes that the default, under any number asked for', () => {
    const none = resolveLimits({ global: {}, repo: {}, rules: {}, machine: MAC, count: 'memory' });
    const asked = resolveLimits({ global: { workers: 4 }, repo: {}, rules: {}, machine: MAC, count: 'memory' });
    const fixed = resolveLimits({ global: {}, repo: {}, rules: {}, machine: { ...MAC, cores: 32 } });
    expect([none.workers, none.here, asked.workers, fixed.workers]).toEqual([32, 32, 4, DEFAULT_LIMITS.workers]);
  });
});

