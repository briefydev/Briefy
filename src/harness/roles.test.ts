// The role table is the one decider (16.5, plan.md 25.18): what it says here is what assignment ranks by, what
// the review files against and what the supervisor's call opens on. Vendor names stay out (R18): two adapters
// from the live list, with made-up models.
import { describe, expect, it } from 'vitest';
import { ADAPTER_IDS, familyOfAdapter, identityOf } from '../workers/adapter.js';
import { pricedIds } from '../providers/models.js';
import { NO_PRICES, setPrices } from '../providers/prices.js';
import { collapseWarning, collapses, modelForRole, roleRows, roleRunsSaid, sizesSaid, tableRows, unnamedWriter, workerModelOn, type RoleInput, type RoleRow } from './roles.js';

const [ONE = 'codex', TWO = 'raw-openai'] = ADAPTER_IDS;
const frontOn = (id: typeof ONE, model: string): string => `${familyOfAdapter(id) ?? id}:${model}`;

const machine: RoleInput = {
  chosen: {},
  taskPin: '',
  repoPin: '',
  measured: [TWO],
  adapters: [
    { id: ONE, models: ['one-strong', 'one-small'] },
    { id: TWO, models: ['two-only'] },
  ],
  fronts: [frontOn(ONE, 'one-small'), frontOn(TWO, 'two-only')],
  front: frontOn(ONE, 'one-small'),
};

const model = (i: RoleInput, role: string, against?: string): string => roleRows(i, against).find((r) => r.role === role)?.model ?? '';
const by = (i: RoleInput, role: string): string => roleRows(i).find((r) => r.role === role)?.by ?? '';

describe('the model a spare is warmed on', () => {
  // Proof run 12: warmed on the model answering chat, every spare was closed and respawned once a task named the
  // worker's own choice — and the spare's model is what the row has to promise.
  it('is the worker’s choice where it is on this adapter, and the model answering you elsewhere', () => {
    const chosen = { ...machine, chosen: { worker: identityOf(ONE, 'one-strong') } };
    expect(workerModelOn(chosen, ONE)).toBe('one-strong');
    expect(workerModelOn(chosen, TWO)).toBe('two-only');
    expect(workerModelOn(machine, ONE)).toBe('one-small');
    // A choice the machine no longer has warms nothing on it.
    expect(workerModelOn({ ...machine, chosen: { worker: identityOf(ONE, 'gone') } }, ONE)).toBe('one-small');
  });
});

describe('a model per role — everything follows the model you chose', () => {
  it('the worker is the family answering chat, above what has finished more work here', () => {
    // The row names the model, never the bare vendor: the front is on `one-small` and so is the worker.
    expect(model(machine, 'worker')).toBe(identityOf(ONE, 'one-small'));
    expect(by(machine, 'worker')).toBe('follows the model you chose');
  });

  it('the supervisor is the front itself until chosen', () => {
    expect(model(machine, 'supervisor')).toBe(machine.front);
    expect(model({ ...machine, chosen: { supervisor: frontOn(TWO, 'two-only') } }, 'supervisor')).toBe(frontOn(TWO, 'two-only'));
  });

  it('the reviewer stays in the family that wrote the work, on its other model — never the other vendor', () => {
    expect(model(machine, 'reviewer', identityOf(ONE, 'one-small'))).toBe(identityOf(ONE, 'one-strong'));
    expect(model(machine, 'reviewer', identityOf(ONE, 'one-strong'))).toBe(identityOf(ONE, 'one-small'));
    expect(model(machine, 'reviewer', identityOf(ONE, 'one-strong-20260901'))).toBe(identityOf(ONE, 'one-small'));
  });

  it('a writer whose model is unknown gets the family\'s first model when there is a second to differ by', () => {
    expect(model(machine, 'tester', ONE)).toBe(identityOf(ONE, 'one-strong'));
    // …and the reviewer the next one, apart from the tester (§25.79 row 4).
    expect(model(machine, 'reviewer', ONE)).toBe(identityOf(ONE, 'one-small'));
  });

  it('a family with one model reviews itself, says so, and the table collapses', () => {
    const one: RoleInput = { ...machine, adapters: [{ id: TWO, models: ['two-only'] }], front: frontOn(TWO, 'two-only'), fronts: [frontOn(TWO, 'two-only')] };
    const rows = roleRows(one);
    expect(rows.find((r) => r.role === 'reviewer')?.model).toBe(identityOf(TWO, 'two-only'));
    expect(rows.find((r) => r.role === 'reviewer')?.why).toContain('reviews itself');
    // The tester collapses with it, and the table says both — it used to ask about the reviewer alone (§25.79 row 2).
    expect(collapses(rows)).toEqual(['tester', 'reviewer']);
    expect(rows.find((r) => r.role === 'tester')?.why).toContain('not independent');
    expect(collapseWarning(rows)).toContain('tester and reviewer run on');
    expect(collapses(roleRows(machine))).toEqual([]);
    expect(collapseWarning(roleRows(machine))).toBe('');
  });

  it('a family of three keeps the reviewer apart from the tester too; a family of two shares, and the row says so', () => {
    const three: RoleInput = { ...machine, adapters: [{ id: ONE, models: ['one-strong', 'one-small', 'one-third'] }] };
    const wrote = identityOf(ONE, 'one-small');
    expect(model(three, 'tester', wrote)).toBe(identityOf(ONE, 'one-strong'));
    expect(model(three, 'reviewer', wrote)).toBe(identityOf(ONE, 'one-third'));
    // A tester you chose is kept apart from in the same way.
    expect(model({ ...three, chosen: { tester: identityOf(ONE, 'one-third') } }, 'reviewer', wrote)).toBe(identityOf(ONE, 'one-strong'));
    const shared = roleRows(machine, wrote).find((r) => r.role === 'reviewer');
    expect(shared?.model).toBe(model(machine, 'tester', wrote));
    expect(shared?.why).toContain('shares the tester’s model');
    expect(roleRows(three, wrote).find((r) => r.role === 'reviewer')?.why).not.toContain('shares');
  });

  it('the most specific word wins: a task pin above a role choice, a choice above the repo pin, the repo pin above the family', () => {
    // A pin names a vendor, not a downgrade: TWO does not run `one-small`, so it answers on its strongest.
    expect(model({ ...machine, repoPin: TWO }, 'worker')).toBe(identityOf(TWO, 'two-only'));
    expect(model({ ...machine, repoPin: ONE, chosen: { worker: identityOf(TWO, 'two-only') } }, 'worker')).toBe(identityOf(TWO, 'two-only'));
    expect(model({ ...machine, taskPin: ONE, chosen: { worker: identityOf(TWO, 'two-only') } }, 'worker')).toBe(identityOf(ONE, 'one-small'));
  });

  it('a chosen model the adapter lists nothing like is a typo, not a choice; an adapter listing none takes any', () => {
    expect(roleRows({ ...machine, chosen: { reviewer: identityOf(ONE, 'one-typo') } }).find((r) => r.role === 'reviewer')?.by).toBe('fell back');
    expect(roleRows({ ...machine, chosen: { reviewer: identityOf(ONE, 'one-strong-20260901') } }).find((r) => r.role === 'reviewer')?.by).toBe('chosen for this role');
    const bare: RoleInput = { ...machine, adapters: [...machine.adapters, { id: 'raw-ollama', models: [] }] };
    expect(roleRows({ ...bare, chosen: { reviewer: 'raw-ollama:anything' } }).find((r) => r.role === 'reviewer')?.by).toBe('chosen for this role');
  });

  it('a pin never reaches the reviewer: it follows what it reviews', () => {
    expect(model({ ...machine, repoPin: TWO }, 'reviewer', identityOf(ONE, 'one-small'))).toBe(identityOf(ONE, 'one-strong'));
  });

  it('a choice the machine no longer has falls back and names what it lost', () => {
    const row = roleRows({ ...machine, chosen: { reviewer: 'gone:x' } }).find((r) => r.role === 'reviewer');
    expect(row?.by).toBe('fell back');
    expect(row?.why).toContain('gone:x');
    expect(row?.model).not.toBe('gone:x');
  });

  it('with nothing chosen and no front, the measured adapter is the worker; with nothing measured, headroom decides', () => {
    // No front to follow: the measured adapter, on the strongest model it declares.
    expect(model({ ...machine, front: '' }, 'worker')).toBe(identityOf(TWO, 'two-only'));
    const row = roleRows({ ...machine, front: '', measured: [] }).find((r) => r.role === 'worker');
    expect(row?.model).toBe('');
    expect(row?.by).toBe('detected default');
  });
});

// Task row 63 review: the fetched list prices every older version too, and "the dearest model priced no higher than the
// writer's" took an older, pricier one over the dated row it was built on.
describe('a small task’s tester is the cheaper mind, by the dated prices alone', () => {
  it('a model only the fetched list prices is never taken for a dated one', () => {
    const dated = pricedIds();
    const writer = dated.at(-1) ?? '';
    const cheaper = dated.at(-2) ?? '';
    setPrices({ at: 'today', from: 'models.dev', models: { 'older-pricey': { provider: 'openai', usdPerMTok: { input: 1, cachedInput: 0.1, output: 15 }, maxOutput: null, context: null } } });
    try {
      const i: RoleInput = { ...machine, measured: [], adapters: [{ id: ONE, models: [writer, 'older-pricey', cheaper] }], fronts: [frontOn(ONE, writer)], front: frontOn(ONE, writer) };
      expect(roleRows(i, identityOf(ONE, writer), { cheapTester: true }).find((r) => r.role === 'tester')?.model).toBe(identityOf(ONE, cheaper));
    } finally {
      setPrices(NO_PRICES);
    }
  });
});

// Task row 109: a role on a key you switched off waits for `/key on`, and the row says so — "not installed" read like a fault.
describe('a choice on a key switched off', () => {
  const parked: RoleInput = { chosen: { worker: identityOf(TWO, 'model-k') }, taskPin: '', repoPin: '', measured: [], adapters: [{ id: ONE, models: ['model-p'] }], fronts: [], front: '' };

  it('says the key is off, and how to bring it back', () => {
    const row = roleRows({ ...parked, parked: [TWO] }).find((r) => r.role === 'worker');
    expect(row?.by).toBe('key off');
    expect(row?.why).toContain('switched off — /key on brings it back');
  });

  it('still says fell back where no key parked it', () => {
    expect(roleRows(parked).find((r) => r.role === 'worker')?.by).toBe('fell back');
  });
});

// The worker model (the owner, 2026-10-16; routed by size 2026-10-18): `auto` by default, and the table is where it
// lands — on your plan's login, and on a key only where you chose that key for the role and named no model.
// Made-up models whose lines end in the setting's words (R18).
describe('the worker model on the role table', () => {
  const OPUS = 'x-opus-5-5', SONNET = 'x-sonnet-5', HAIKU = 'x-haiku-5-5';
  const plan: RoleInput = { ...machine, measured: [], adapters: [{ id: ONE, models: ['x-opus-4-1', OPUS, SONNET, 'x-haiku-4-5', HAIKU] }], fronts: [frontOn(ONE, SONNET)], front: frontOn(ONE, SONNET) };
  const row = (i: RoleInput, role: string, against?: string): RoleRow => roleRows(i, against).find((r) => r.role === role) ?? { role: 'front', model: '', by: 'detected default', why: '' };
  const reviewing = (i: RoleInput, wrote: string): string | null => modelForRole(i, { role: 'reviewer', adapter: ONE, against: identityOf(ONE, wrote) });

  it('puts the worker on opus by default, even where the front answers on sonnet, and says why', () => {
    expect(row(plan, 'worker').model).toBe(identityOf(ONE, OPUS));
    expect(row(plan, 'worker').why).toContain('auto: unsized work runs on opus');
    expect(row({ ...plan, size: 'large' }, 'worker')).toMatchObject({ model: identityOf(ONE, OPUS), line: 'opus' });
  });

  it('puts small work on sonnet, trivial work on the newest haiku, and a small fix round back on opus', () => {
    expect(row({ ...plan, size: 'small' }, 'worker')).toMatchObject({ model: identityOf(ONE, SONNET), line: 'sonnet' });
    expect(row({ ...plan, size: 'small' }, 'worker').why).toContain('auto: small work runs on sonnet');
    expect(row({ ...plan, size: 'trivial' }, 'worker').model).toBe(identityOf(ONE, HAIKU));
    expect(row({ ...plan, size: 'trivial', fix: true }, 'worker').model).toBe(identityOf(ONE, OPUS));
    expect(row({ ...plan, size: 'small', fix: true }, 'worker').why).toContain('auto: a fix round runs on opus');
  });

  it('runs an explicit haiku pick on the newest haiku the adapter lists', () => {
    expect(row({ ...plan, workerModel: 'haiku', size: 'large' }, 'worker').model).toBe(identityOf(ONE, HAIKU));
  });

  it('puts a review on sonnet, unless that is the writer\'s own model: independence comes first', () => {
    expect(row(plan, 'reviewer', identityOf(ONE, OPUS)).model).toBe(identityOf(ONE, SONNET));
    expect(row(plan, 'reviewer', identityOf(ONE, SONNET)).model).not.toBe(identityOf(ONE, SONNET));
  });

  it('gives way to an explicit pick, whatever the size', () => {
    expect(row({ ...plan, workerModel: 'sonnet', size: 'large' }, 'worker').model).toBe(identityOf(ONE, SONNET));
    expect(row({ ...plan, workerModel: 'opus', size: 'trivial' }, 'worker').model).toBe(identityOf(ONE, OPUS));
  });

  it('leaves a model you chose for the role, and an adapter that bills your key, as they were', () => {
    const chosen = row({ ...plan, chosen: { worker: identityOf(ONE, SONNET) }, size: 'large' }, 'worker');
    expect(chosen).toMatchObject({ model: identityOf(ONE, SONNET), by: 'chosen for this role' });
    const keyed: RoleInput = { ...plan, adapters: [{ id: ONE, models: [OPUS, SONNET], billed: true }] };
    expect(row(keyed, 'worker').model).toBe(identityOf(ONE, SONNET));
    expect(workerModelOn(keyed, ONE)).toBe(SONNET);
  });

  // The owner, 2026-10-18, on the key: "switch workers as per task like opus 5.5 for complex tasks and haiku for
  // smaller", then "Sonnet 5.5 is also good". `/role worker <key adapter>` names the adapter and leaves the model to the line.
  const key: RoleInput = { ...plan, adapters: [{ id: ONE, models: [OPUS, SONNET, HAIKU], billed: true }], chosen: { worker: ONE, reviewer: ONE } };

  it('routes by size on a key you chose for the role without naming a model', () => {
    expect(row({ ...key, size: 'large' }, 'worker')).toMatchObject({ model: identityOf(ONE, OPUS), by: 'chosen for this role', line: 'opus' });
    expect(row({ ...key, size: 'large' }, 'worker').why).toContain('auto: large work runs on opus');
    expect(row({ ...key, size: 'small' }, 'worker')).toMatchObject({ model: identityOf(ONE, SONNET), line: 'sonnet' });
    expect(row({ ...key, size: 'trivial' }, 'worker')).toMatchObject({ model: identityOf(ONE, HAIKU), line: 'haiku' });
    expect(row({ ...key, size: 'trivial', fix: true }, 'worker').model).toBe(identityOf(ONE, OPUS));
    expect(workerModelOn({ ...key, size: 'trivial' }, ONE)).toBe(HAIKU);
    expect(modelForRole({ ...key, size: 'trivial' }, { role: 'worker', adapter: ONE, against: '' })).toBe(HAIKU);
  });

  it('puts a review on the key on sonnet, never on the model it reviews', () => {
    expect(row(key, 'reviewer', identityOf(ONE, OPUS))).toMatchObject({ model: identityOf(ONE, SONNET), line: 'sonnet' });
    expect(row(key, 'reviewer', identityOf(ONE, SONNET)).model).not.toBe(identityOf(ONE, SONNET));
    expect(reviewing(key, HAIKU)).toBe(SONNET);
    expect(reviewing(key, SONNET)).not.toBe(SONNET);
  });

  it('keeps a model you named on the key over the line, and a key chosen for one role off the other', () => {
    expect(row({ ...key, chosen: { worker: identityOf(ONE, OPUS) }, size: 'small' }, 'worker')).toMatchObject({ model: identityOf(ONE, OPUS), by: 'chosen for this role' });
    expect(row({ ...key, chosen: { worker: identityOf(ONE, OPUS) }, size: 'small' }, 'worker').line).toBeUndefined();
    expect(row({ ...key, chosen: { worker: ONE } }, 'reviewer', identityOf(ONE, OPUS)).line).toBeUndefined();
  });

  it('routes within your plan\'s login and never onto a key beside it', () => {
    const both: RoleInput = { ...plan, adapters: [{ id: ONE, models: [OPUS, SONNET] }, { id: TWO, models: [HAIKU], billed: true }] };
    expect(row({ ...both, size: 'trivial' }, 'worker').model).toBe(identityOf(ONE, SONNET));
    expect(row({ ...both, size: 'trivial' }, 'worker').line).toBeUndefined();
    expect(row({ ...both, size: 'large' }, 'worker').model).toBe(identityOf(ONE, OPUS));
  });

  it('leaves an adapter that lists no model of the line on its own rule', () => {
    expect(row({ ...machine, size: 'trivial' }, 'worker').model).toBe(identityOf(ONE, 'one-small'));
  });

  it('warms a spare and walks every adapter by the same rule', () => {
    expect(workerModelOn(plan, ONE)).toBe(OPUS);
    expect(workerModelOn({ ...plan, size: 'trivial' }, ONE)).toBe(HAIKU);
    expect(modelForRole({ ...plan, size: 'trivial' }, { role: 'worker', adapter: ONE, against: '' })).toBe(HAIKU);
    expect(reviewing(plan, OPUS)).toBe(SONNET);
    expect(reviewing(plan, SONNET)).not.toBe(SONNET);
  });

  // First-time walk, 2026-11-28: doctor and the picker named opus for the worker and sonnet for the reviewer, while every
  // small task ran sonnet and its review the model kept apart from it. The table asked about no task names big work,
  // and carries what each smaller size runs — the very answer the table gives that size's spawn.
  it('says what each smaller size runs, where it is not the row’s own model, from the table the spawn asks', () => {
    const rows = roleRows(plan);
    for (const role of ['worker', 'reviewer', 'tester'] as const) {
      const said = rows.find((r) => r.role === role)?.sizes ?? [];
      for (const size of ['small', 'trivial'] as const) {
        const spawned = row({ ...plan, size }, role).model;
        expect(said.find((s) => s.size === size)?.model ?? row(plan, role).model).toBe(spawned);
      }
    }
    expect(rows.find((r) => r.role === 'worker')?.sizes).toEqual([{ size: 'small', model: identityOf(ONE, SONNET) }, { size: 'trivial', model: identityOf(ONE, HAIKU) }]);
    expect(sizesSaid(rows.find((r) => r.role === 'worker')?.sizes ?? [])).toBe(`small tasks run ${SONNET} · tiny tasks run ${HAIKU}`);
    // A task asks with its size, and an explicit pick runs one model at every size: neither carries sizes.
    expect(row({ ...plan, size: 'small' }, 'worker').sizes).toBeUndefined();
    expect(row({ ...plan, workerModel: 'opus' }, 'worker').sizes).toBeUndefined();
  });

  it('keeps the tester and reviewer apart from the writer a worker row naming nothing sends work to', () => {
    const none: RoleInput = { ...plan, front: '', fronts: [] };
    const wrote = unnamedWriter(none);
    expect(wrote).toBe(identityOf(ONE, OPUS));
    expect(row(none, 'worker').model).toBe('');
    expect(row(none, 'reviewer').model).toBe(row(none, 'reviewer', wrote).model);
    expect(row(none, 'tester').model).toBe(row(none, 'tester', wrote).model);
    const shown = tableRows(none);
    expect(shown.find((r) => r.role === 'worker')).toMatchObject({ model: wrote, line: 'opus', sizes: [{ size: 'small', model: identityOf(ONE, SONNET) }, { size: 'trivial', model: identityOf(ONE, HAIKU) }] });
    expect(shown.filter((r) => r.role !== 'worker')).toEqual(roleRows(none).filter((r) => r.role !== 'worker'));
  });

  // Walk 2, 2026-11-28: `/model` said "worker: no line — nothing named — headroom decides among what is installed" and
  // "reviewer: sonnet line — … · difference — it must not be the model it reviews — the same family's other model · auto: a
  // review reads, so it runs on sonnet · for big tasks — small tasks run opus-5". One sentence a role, in plain words.
  it('says which model each role runs at each size, and the one reason, in a newcomer\'s words', () => {
    const none: RoleInput = { ...plan, front: '', fronts: [] };
    const rows = tableRows(none);
    const said = (role: string): string => roleRunsSaid(rows.find((r) => r.role === role) ?? rows[0] ?? { role: 'front', model: '', by: 'detected default', why: '' }, rows);
    expect(said('worker')).toBe(`worker: ${OPUS} big · ${SONNET} small · ${HAIKU} tiny`);
    expect(said('reviewer')).toMatch(/^reviewer: \S+ big · \S+ small — never the writer's model$/u);
    const all = rows.map((r) => roleRunsSaid(r, rows)).join('\n');
    expect(all).not.toMatch(/headroom|line —|difference —|auto:|for big tasks —/u);
    expect(all).not.toContain(`${ONE}:`);
    expect(roleRunsSaid({ role: 'worker', model: '', by: 'detected default', why: '' }, [])).toBe('worker: nothing signed in here can run it');
  });
});
