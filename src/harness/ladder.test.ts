// The supervisor's ladder (M17 E6): cheapest rung first, one budgeted attempt each, then a park with a default.
// Fake providers throughout — the point of a ladder is what it does when a model is unsure, and a real one is
// not reliably unsure on demand.
import { describe, expect, it } from 'vitest';
import { LADDER } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { billingOf, chosenFirst, climb, loginOf, PARKED, quickDoor, quickest, rungsOf, type Rung } from './ladder.js';
import type { Once } from './answerer.js';
import { pricedIds } from '../providers/models.js';

const says = (text: string): Once => (): Promise<Result<string, string>> => Promise.resolve(ok(text));

const rung = (name: string): Rung => ({ name, ask: says(name) });

/** Unsure until the named rung answers; records the repair text each rung was handed. */
const answering = (at: string, heard: string[]): Parameters<typeof climb<string>>[1] => (r, last) => {
  heard.push(last);
  return Promise.resolve(r.name === at ? { answer: r.name, said: r.name } : { answer: null, said: `${r.name} is unsure` });
};

describe('the supervisor climbs one rung at a time', () => {
  it('stops at the cheapest rung that answers, and spends nothing above it', async () => {
    const heard: string[] = [];
    const out = await climb(['a', 'b', 'c'].map(rung), answering('a', heard));
    expect(out.answer).toBe('a');
    expect(out.rung).toBe('a');
    expect(out.tried).toEqual(['a']);
  });

  it('climbs when a rung is unsure, and hands the next one what the junior said', async () => {
    const heard: string[] = [];
    const out = await climb(['a', 'b', 'c'].map(rung), answering('b', heard));
    expect(out.answer).toBe('b');
    expect(out.tried).toEqual(['a', 'b']);
    // One budgeted attempt each: the first rung is asked cold, the second is handed the first's failure.
    expect(heard).toEqual(['', 'a is unsure']);
  });

  it('parks with the caller’s default after the last rung, rather than retrying for ever', async () => {
    const heard: string[] = [];
    const out = await climb(['a', 'b'].map(rung), answering('nobody', heard));
    expect(out.answer).toBeNull();
    expect(out.rung).toBe(PARKED);
    expect(out.tried).toEqual(['a', 'b']);
  });

  it('never burns more than LADDER.rungs of them, however many the machine has', async () => {
    const heard: string[] = [];
    const many = Array.from({ length: LADDER.rungs * 2 }, (_, i) => rung(`r${String(i)}`));
    const out = await climb(many, answering('nobody', heard));
    expect(out.tried).toHaveLength(LADDER.rungs);
    expect(out.rung).toBe(PARKED);
  });

  it('parks at once when the machine can field nothing at all', async () => {
    const out = await climb([], answering('a', []));
    expect(out).toEqual({ answer: null, rung: PARKED, tried: [] });
  });
});

type Cand = { id: string; model: string; quota: 'plan' | 'api' | 'local' };
const of = (id: string, model: string, quota: Cand['quota']): Cand => ({ id, model, quota });
/** A candidate as detection names one: its login's path, then its model (`providers/index.ts`). */
const on = (login: string, model: string, quota: Cand['quota']): Cand => of(`${login}:${model}`, model, quota);
// The two ends of the priced table, named by the table rather than by hand: R18 forbids a vendor's word in a tracked
// file outside `src/providers` and `src/workers`, and the pre-commit hook is the one that checks.
const priced = pricedIds();
const [cheapest = ''] = priced;
const dearest = priced.at(-1) ?? '';

describe('the order of the rungs', () => {
  // Cheapest is the only ordering a program can defend: a metered model is priced per output token from the R23
  // table, and a model the table does not price is not cheap.
  it('orders a key’s models by what they cost, unknown last', () => {
    expect(cheapest).not.toBe(dearest);
    const supervisor = on('key', dearest, 'api');
    const names = rungsOf(
      [supervisor, on('key', 'something-nobody-priced', 'api'), on('key', cheapest, 'api')],
      (c) => says(c.id),
      supervisor,
    ).map((r) => r.name);
    expect(names).toEqual([`key:${cheapest}`, `key:${dearest}`, 'key:something-nobody-priced']);
  });
});

const named = (rungs: readonly Rung[]): readonly string[] => rungs.map((r) => r.name);
const unsure = (): Promise<{ readonly answer: null; readonly said: string }> => Promise.resolve({ answer: null, said: 'unsure' });

describe('a climb never crosses between a key and a plan (task 190)', () => {
  // One key and one plan sign-in, each with two models, the plan's detected first and its cheap model first of all.
  const machine = [on('plan', cheapest, 'plan'), on('key', dearest, 'api'), on('plan', dearest, 'plan'), on('key', cheapest, 'api'), on('local', 'on-this-machine', 'local')];

  it('reads a candidate’s billing off its quota, and says when it cannot tell', () => {
    expect(billingOf(of('a', cheapest, 'api'))).toBe('key');
    expect(billingOf(of('b', cheapest, 'plan'))).toBe('plan');
    expect(billingOf(of('c', 'on-this-machine', 'local'))).toBeNull();
  });

  it('a supervisor on a key climbs past its own rung to another model on the key, never to the plan login next in line', async () => {
    const supervisor = on('key', dearest, 'api');
    const rungs = chosenFirst(rungsOf(machine, (c) => says(c.id), supervisor), supervisor.id);
    expect(named(rungs)).toEqual([`key:${dearest}`, `key:${cheapest}`]);
    // The supervisor's rung is unsure: the climb lands on the key, and no plan rung is ever tried.
    const out = await climb(rungs, (r) => (r.name === supervisor.id ? unsure() : Promise.resolve({ answer: r.name, said: r.name })));
    expect(out.rung).toBe(`key:${cheapest}`);
    expect(out.tried).toEqual([`key:${dearest}`, `key:${cheapest}`]);
    // Every rung unsure: it parks on the key rather than reaching for the plan.
    const parked = await climb(rungs, unsure);
    expect(parked.rung).toBe(PARKED);
    expect(parked.tried).toEqual([`key:${dearest}`, `key:${cheapest}`]);
  });

  it('a supervisor on a plan climbs only among plan logins, never to the key', async () => {
    const supervisor = on('plan', dearest, 'plan');
    const rungs = chosenFirst(rungsOf(machine, (c) => says(c.id), supervisor), supervisor.id);
    expect(named(rungs)).toEqual([`plan:${dearest}`, `plan:${cheapest}`]);
    const out = await climb(rungs, unsure);
    expect(out.tried).toEqual([`plan:${dearest}`, `plan:${cheapest}`]);
  });

  it('drops a candidate whose billing cannot be told, and gives a supervisor whose own cannot be told no rung', () => {
    expect(named(rungsOf(machine, (c) => says(c.id), on('key', cheapest, 'api')))).not.toContain('local:on-this-machine');
    expect(rungsOf(machine, (c) => says(c.id), on('local', 'on-this-machine', 'local'))).toEqual([]);
  });
});

describe('a climb stays on the supervisor’s own login (S116)', () => {
  // 2026-10-15, 14:17:09: the supervisor on one vendor's plan, an aside on the other vendor's — detected first, and
  // `plan` to `billingOf` all the same.
  const machine = [
    on('their-plan', cheapest, 'plan'),
    on('their-plan', dearest, 'plan'),
    on('our-plan', dearest, 'plan'),
    on('our-plan', 'default', 'plan'),
    on('their-key', cheapest, 'api'),
    on('our-key', dearest, 'api'),
    on('our-key', 'something-nobody-priced', 'api'),
    on('endpoint:own', cheapest, 'api'),
  ];

  it('reads the login off the id ahead of its model, and refuses what it cannot name', () => {
    expect(loginOf(on('our-plan', dearest, 'plan'))).toBe('our-plan');
    expect(loginOf(on('endpoint:own', cheapest, 'api'))).toBe('endpoint:own');
    expect(loginOf(on('local', 'on-this-machine', 'local'))).toBeNull();
    expect(loginOf(of('no-model-here', cheapest, 'plan'))).toBeNull();
    expect(loginOf(of(`:${cheapest}`, cheapest, 'plan'))).toBeNull();
    expect(loginOf(of('plan:', '', 'plan'))).toBeNull();
    expect(rungsOf(machine, (c) => says(c.id), of('no-model-here', cheapest, 'plan'))).toEqual([]);
  });

  it('a supervisor on one plan never climbs onto another vendor’s plan, even the one detected first', async () => {
    const supervisor = on('our-plan', 'default', 'plan');
    const rungs = chosenFirst(rungsOf(machine, (c) => says(c.id), supervisor), supervisor.id);
    expect(named(rungs)).toEqual(['our-plan:default', `our-plan:${dearest}`]);
    const out = await climb(rungs, unsure);
    expect(out.tried.every((r) => r.startsWith('our-plan:'))).toBe(true);
    expect(out.rung).toBe(PARKED);
  });

  it('a supervisor on a key stays on that key: never a plan, never another vendor’s key or a server of its own, however cheap', async () => {
    const supervisor = on('our-key', dearest, 'api');
    const rungs = chosenFirst(rungsOf(machine, (c) => says(c.id), supervisor), supervisor.id);
    expect(named(rungs)).toEqual([`our-key:${dearest}`, 'our-key:something-nobody-priced']);
    const out = await climb(rungs, unsure);
    expect(out.tried).toEqual([`our-key:${dearest}`, 'our-key:something-nobody-priced']);
    // A server of the developer's own is its own login too: its rungs are its own, and no key's.
    expect(named(rungsOf(machine, (c) => says(c.id), on('endpoint:own', cheapest, 'api')))).toEqual([`endpoint:own:${cheapest}`]);
  });
});

describe('the model the developer chose answers first (T60 row 2)', () => {
  // The drive, 2026-09-21: `/use` moved the front to the second vendor, `/models` said the supervisor followed
  // it, and the spec calls for the next two tasks went on opening on the first — two plan logins, both free
  // inside their window, ordered by the order detection happened to find them in.

  it('puts the chosen rung at the head and leaves the rest in their cheap order', () => {
    expect(named(chosenFirst(['a', 'b', 'c'].map(rung), 'c'))).toEqual(['c', 'a', 'b']);
    expect(named(chosenFirst(['a', 'b', 'c'].map(rung), 'a'))).toEqual(['a', 'b', 'c']);
  });

  it('changes nothing where the choice is not a rung at all — a local model, a candidate with no sealed session', () => {
    expect(named(chosenFirst(['a', 'b'].map(rung), 'nothing-here'))).toEqual(['a', 'b']);
    expect(named(chosenFirst([], 'a'))).toEqual([]);
  });

  it('is still a climb: a chosen rung that is unsure falls to the cheapest of the rest', async () => {
    const heard: string[] = [];
    const out = await climb(chosenFirst(['cheap', 'dear'].map(rung), 'dear'), answering('cheap', heard));
    expect(out.tried).toEqual(['dear', 'cheap']);
    expect(out.answer).toBe('cheap');
  });
});

// Browser speed (2026-10-05): a goal's validator and choose rung went to the supervisor, a vendor CLI at 3.6–5 s a call.
describe('the quick door', () => {
  const [small, middle, large] = [pricedIds()[0] ?? '', pricedIds()[1] ?? '', pricedIds().at(-1) ?? ''];
  it('answers on the smallest model below the supervisor’s on its own login', () => {
    const sup = on('plan', large, 'plan');
    expect(quickest([sup, on('plan', middle, 'plan'), on('plan', small, 'plan')], sup).id).toBe(`plan:${small}`);
  });

  // S116: the quick door picked the smallest model signed in, whoever's it was — a key supervisor's small calls on
  // another vendor's plan, a plan's on a key. It reads the ladder's own filter now.
  it('never leaves the supervisor’s login, however small the model elsewhere: another plan detected first, a key, a plan', () => {
    const plan = on('our-plan', large, 'plan');
    const machine = [on('their-plan', small, 'plan'), on('our-key', small, 'api'), on('our-plan', middle, 'plan'), plan, on('our-key', middle, 'api'), on('our-key', large, 'api')];
    expect(quickest(machine, plan).id).toBe(`our-plan:${middle}`);
    const key = on('our-key', large, 'api');
    expect(quickest(machine, key).id).toBe(`our-key:${small}`);
    // Nothing smaller on its own login: the supervisor itself, never the smaller model on another.
    const alone = on('alone', large, 'plan');
    expect(quickest([alone, ...machine], alone).id).toBe(`alone:${large}`);
  });

  it('stays on the supervisor where nothing is smaller, where its own size is unmeasured, or its login cannot be named', () => {
    const sup = on('plan', small, 'plan');
    expect(quickest([sup, on('plan', large, 'plan')], sup).id).toBe(`plan:${small}`);
    const unknown = on('plan', 'a-model-nobody-priced', 'plan');
    expect(quickest([unknown, on('plan', small, 'plan')], unknown).id).toBe('plan:a-model-nobody-priced');
    const unnamed = of('sup', large, 'plan');
    expect(quickest([unnamed, of('small', small, 'plan')], unnamed).id).toBe('sup');
  });

  it('asks the quick model and says so, and the supervisor where that model is the supervisor or did not answer', async () => {
    const asked: string[] = [];
    let called = 0;
    const door = (quick: string, o: { readonly answers: boolean }): ReturnType<typeof quickDoor> =>
      quickDoor({ quick: () => ({ id: quick }), supervisor: () => ({ id: 'sup' }), on: (who) => () => { asked.push(who.id); return Promise.resolve(o.answers ? ok(who.id) : err('no answer')); }, sealed: () => { asked.push('sup'); return Promise.resolve(ok('sup')); }, called: () => { called += 1; } });
    expect(await door('small', { answers: true })('p', 8)).toEqual(ok('small'));
    expect(await door('small', { answers: false })('p', 8)).toEqual(ok('sup'));
    expect(await door('sup', { answers: true })('p', 8)).toEqual(ok('sup'));
    expect([asked, called]).toEqual([['small', 'small', 'sup', 'sup'], 2]);
  });
});
