// The digest as somebody coming back reads it (part E item 4): the spend first, `^Z` beside what can still be
// taken back, routine decisions folded into a count, and the rest ranked by the cost of reversing them.
import { describe, expect, it } from 'vitest';
import type { EventBus } from '../core/events.js';
import { bootHarness, busyDayOverLedger, gateOverLedger, tailOf } from './fixture.js';
import { digestBody, digestText } from './digest.js';
import { costOf } from './reversal.js';

/** Twenty is the number the item names, and twenty is what a busy hour of full-auto really looks like. */
const TWENTY = 20;
const A_RULE = 'never ask me';

/** A decision as the gate writes it. `routine` is the gate's to say (B4): an edit inside the worktree is, a push
 *  and a park are not, whatever rule is named beside them. */
const decided = (bus: EventBus, what: string, o: { readonly rule: string; readonly outcome: 'allowed' | 'parked'; readonly routine?: boolean }): void => {
  bus.emit({ type: 'supervisor.decided', taskId: '3', what, outcome: o.outcome, rule: o.rule, lift: o.outcome === 'parked' ? 'API_KEY may be read' : '', until: 0, routine: o.routine ?? false });
};

/** A busy hour of ordinary edits under one rule, as the gate writes them. */
const twentyEdits = (bus: EventBus): void => {
  for (let i = 0; i < TWENTY; i += 1) decided(bus, `wrote src/a${String(i)}.ts`, { rule: A_RULE, outcome: 'allowed', routine: true });
};

describe('what `^Z` stands beside', () => {
  it('stands beside a decision the undo table can really take back, and marks how dear it is', () => {
    const merged = tailOf((bus) => {
      bus.emit({ type: 'task.merged', taskId: '3', branch: 'b', files: [], auto: true });
    });
    const one = merged[0];
    expect(one).toBeDefined();
    // A merge can be taken back, but taking it back is itself a commit on your branch — so it asks first.
    expect(one && costOf(one)).toBe('confirmed');
  });

  it('stands beside nothing on a park: nothing was done, so there is nothing to put back', () => {
    const parked = tailOf((bus) => {
      decided(bus, 'would have sent API_KEY out of the jail', { rule: A_RULE, outcome: 'parked' });
    });
    const one = parked[0];
    expect(one && costOf(one)).toBe('nothing');
    expect(digestBody(parked)[0]).not.toContain('^Z');
  });

  it('stands beside nothing on an act nobody can undo from here', () => {
    const spent = tailOf((bus) => {
      decided(bus, 'pushed to origin', { rule: '', outcome: 'allowed' });
    });
    const one = spent[0];
    expect(one && costOf(one)).toBe('spent');
    expect(digestBody(spent)[0]).not.toContain('^Z');
  });

  it('stands beside a merge briefy made on its own — the one decision `^Z` really does put back', () => {
    const merged = tailOf((bus) => {
      bus.emit({ type: 'task.merged', taskId: '3', branch: 'briefy/3', files: ['src/a.ts'], auto: true });
    });
    const body = digestBody(merged);
    expect(body[0]).toContain('merged briefy/3 on its own');
    expect(body[0]).toContain('^Z');
  });

  it('knows a kill is a keystroke away, whether or not the digest prints it yet', () => {
    const killed = tailOf((bus) => {
      bus.emit({ type: 'task.failed', taskId: '3', message: 'killed by you: stopped from the board' });
    });
    const one = killed[0];
    expect(one && costOf(one)).toBe('keystroke');
  });
});

describe('folding the routine', () => {
  it(`folds ${String(TWENTY)} decisions under one standing rule into one clause`, () => {
    const many = tailOf((bus) => {
      twentyEdits(bus);
    });
    const body = digestBody(many);
    expect(body).toHaveLength(1);
    expect(body[0]).toBe(`${String(TWENTY)} routine decisions under “${A_RULE}”`);
  });

  it('never folds a park, whatever rule is named beside it: a park is still waiting for you', () => {
    const mixed = tailOf((bus) => {
      twentyEdits(bus);
      decided(bus, 'would have sent API_KEY out of the jail', { rule: A_RULE, outcome: 'parked' });
    });
    const body = digestBody(mixed);
    expect(body).toHaveLength(2);
    expect(body[0]).toContain('API_KEY');
    expect(body[1]).toContain('routine decisions');
  });

  it('never folds what the gate did not call routine, under the very same rule — a push stands first (B4)', () => {
    const body = digestBody(tailOf((bus) => {
      twentyEdits(bus);
      decided(bus, 'run: git push --force origin main', { rule: A_RULE, outcome: 'allowed' });
    }));
    expect(body).toHaveLength(2);
    expect(body[0]).toContain('git push --force origin main');
    expect(body[1]).toBe(`${String(TWENTY)} routine decisions under “${A_RULE}”`);
  });

  it('keeps a decision nobody had a standing rule for on its own line', () => {
    const body = digestBody(tailOf((bus) => {
      decided(bus, 'paid $6.20 against a $5.00 budget', { rule: '', outcome: 'allowed' });
    }));
    expect(body).toHaveLength(1);
    expect(body[0]).toContain('$6.20');
  });
});

describe('ranking by the cost of reversal', () => {
  it('puts what nobody can take back above what a keystroke puts back, above what never happened', () => {
    const body = digestBody(tailOf((bus) => {
      decided(bus, 'would have sent API_KEY out of the jail', { rule: A_RULE, outcome: 'parked' });
      bus.emit({ type: 'task.merged', taskId: '3', branch: 'briefy/3', files: [], auto: true });
      decided(bus, 'pushed to origin', { rule: '', outcome: 'allowed' });
    }));
    // Newest last going in; dearest first coming out.
    expect(body[0]).toContain('pushed to origin');
    expect(body[1]).toContain('merged briefy/3 on its own');
    expect(body[1]).toContain('^Z');
    expect(body[2]).toContain('API_KEY');
  });
});

const A_DOLLAR = 1;
const A_DIME = 0.1;

describe('the day’s spend', () => {
  it('is the digest’s first line when the day’s ceiling is reached, off a seeded ledger', () => {
    const h = bootHarness();
    // A busy hour in front of it: without one the spend would be the first line whatever hoisted it.
    expect(busyDayOverLedger(h, { usd: A_DOLLAR, dayUsd: A_DIME, decisions: TWENTY }).overToday({ taskId: '3', mode: 'implement' })).not.toBe('');

    const text = digestText(h.store, h.repo);
    const first = text.split('\n')[0] ?? '';
    expect(first).toContain('$1.00 spent today');
    expect(first).toContain('$0.1 daily ceiling');
  });

  // S115: $182 of a key's spend from before every role moved to a plan held each new plan worker against $50.
  it('holds a task on a key against the day’s dollars, and lets one on a plan through, with no park', () => {
    const LEDGER = { usd: 182, dayUsd: 50 };
    const task = { taskId: '313', mode: 'implement' as const };
    const keyed = bootHarness();
    expect(gateOverLedger(keyed, LEDGER).overToday(task)).toMatch(/^— held by the day’s ceiling: \$182\.00 spent today, of a \$50 daily ceiling/u);
    const plan = bootHarness();
    const parks: string[] = [];
    plan.bus.subscribe((e) => { if (e.type === 'supervisor.decided') parks.push(e.what); });
    expect(gateOverLedger(plan, { ...LEDGER, placed: [{ adapter: 'codex', model: null }] }).overToday(task)).toBe('');
    expect(parks).toEqual([]);
  });
});
