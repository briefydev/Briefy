// The role table is the one decider (16.5, plan.md 25.18): what it says here is what assignment ranks by, what
// the review files against and what the supervisor's call opens on. Vendor names stay out (R18): two adapters
// from the live list, with made-up models.
import { describe, expect, it } from 'vitest';
import { ADAPTER_IDS, familyOfAdapter, identityOf } from '../workers/adapter.js';
import { KEYS } from '../providers/keys.js';
import { collapseWarning, collapses, modelForRole, reasonOf, roleRows, roleRunsSaid, sameAsWriter, tableRows, unnamedWriter, workerModelOn, type RoleInput, type RoleRow } from './roles.js';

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
  it('is the worker’s choice where it is on this adapter, the model answering you where that runs, and else its CLI’s own', () => {
    const chosen = { ...machine, chosen: { worker: identityOf(ONE, 'one-strong') } };
    expect(workerModelOn(chosen, ONE)).toBe('one-strong');
    expect(workerModelOn(chosen, TWO)).toBeNull();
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

  it('says the model answering you does not run on a worker, but for the CLI whose own row answers', () => {
    const plan = KEYS[0]?.plan;
    if (plan === undefined) throw new Error('an installed CLI answers the chat');
    const why = (over: Partial<RoleInput>): string | undefined =>
      roleRows({ ...machine, adapters: [{ id: plan.adapter, models: [] }, { id: TWO, models: [] }], front: `${plan.installed.family}:cli`, ...over }).find((r) => r.role === 'worker')?.why;
    const own = 'on the model its CLI is set to', other = `${own} — the model answering you does not run here`;
    expect(why({})).toBe(`the family answering you, ${own}`);
    expect(why({ repoPin: TWO })).toBe(`the repo pin speaks for every worker — ${other}`);
    for (const front of ['acp:an-agent', 'openai-compat:mine:a-model', 'codex-native-thread:cli']) expect(why({ front })).toBe(`it finishes the most of what it is given here — ${other}`);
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
    expect(model(machine, 'reviewer', ONE)).toBe(identityOf(ONE, 'one-strong'));
  });

  it('a family with one model reviews itself, says so, and the table collapses', () => {
    const one: RoleInput = { ...machine, adapters: [{ id: TWO, models: ['two-only'] }], front: frontOn(TWO, 'two-only'), fronts: [frontOn(TWO, 'two-only')] };
    const rows = roleRows(one);
    expect(rows.find((r) => r.role === 'reviewer')?.model).toBe(identityOf(TWO, 'two-only'));
    expect(rows.find((r) => r.role === 'reviewer')?.why).toContain('reviews itself');
    expect(collapses(rows)).toEqual(['reviewer']);
    expect(collapseWarning(rows)).toContain('reviewer runs on');
    expect(collapses(roleRows(machine))).toEqual([]);
    expect(collapseWarning(roleRows(machine))).toBe('');
  });

  // What a surface says asks whether the reviewer is known to be the writer's model; `collapses`, the gate's question,
  // fails closed on a writer that names only its CLI and stays as it is.
  describe('says the reviewer runs on the writer’s model only where that is known', () => {
    const one: RoleInput = { ...machine, adapters: [{ id: TWO, models: ['two-only'] }], front: frontOn(TWO, 'two-only'), fronts: [frontOn(TWO, 'two-only')] };
    const worker = (model: string): RoleRow => ({ role: 'worker', model, by: 'detected default', why: '' });
    const reviewerOf = (i: RoleInput, against: string): RoleRow => roleRows(i, against).find((r) => r.role === 'reviewer') ?? worker('');
    const picked = (model: string): RoleRow => ({ role: 'reviewer', model, by: 'chosen for this role', why: 'the picker (/model)' });
    const said = (rows: readonly RoleRow[]): readonly unknown[] => [collapses(rows), sameAsWriter(rows), reasonOf(rows[1] ?? worker(''), rows), collapseWarning(rows)];
    const itself = 'the same model as the worker, so it reviews itself — /role reviewer <model> names another';
    const notKnown = 'the writer\'s model is not known yet, so it is kept apart per task';
    it.each([
      ['a bare writer in a family of two', [worker(ONE), reviewerOf(machine, ONE)], [['reviewer'], [], notKnown, `reviewer: ${notKnown}`]],
      ['a bare writer in a family of one', [worker(TWO), reviewerOf(one, TWO)], [['reviewer'], ['reviewer'], itself, `reviewer runs on ${TWO}, the model that writes — not independent; /role reviewer <adapter:model> names another`]],
      ['both named, the same model', [worker(identityOf(ONE, 'one-small')), { ...reviewerOf(machine, ONE), model: identityOf(ONE, 'one-small') }], [['reviewer'], ['reviewer'], itself, `reviewer runs on ${identityOf(ONE, 'one-small')}, the model that writes — not independent; /role reviewer <adapter:model> names another`]],
      ['both named, different models', [worker(identityOf(ONE, 'one-small')), reviewerOf(machine, identityOf(ONE, 'one-small'))], [[], [], 'never the writer\'s model', '']],
      ['a chosen reviewer and a bare writer', [worker(ONE), picked(identityOf(ONE, 'one-strong'))], [['reviewer'], [], 'you chose it', 'reviewer: the writer\'s model is not known yet, so a review that lands on it is marked not independent']],
    ] satisfies readonly (readonly [string, readonly RoleRow[], readonly unknown[]])[])('%s', (_case, rows, expected) => {
      expect(said(rows)).toEqual(expected);
    });
  });

  it('a family of three reviews on its strongest model that is not the writer’s', () => {
    const three: RoleInput = { ...machine, adapters: [{ id: ONE, models: ['one-strong', 'one-small', 'one-third'] }] };
    expect(model(three, 'reviewer', identityOf(ONE, 'one-small'))).toBe(identityOf(ONE, 'one-strong'));
    expect(model(three, 'reviewer', identityOf(ONE, 'one-strong'))).toBe(identityOf(ONE, 'one-small'));
  });

  it('the most specific word wins: a task pin above a role choice, a choice above the repo pin, the repo pin above the family', () => {
    // A pin names a vendor, not a downgrade: TWO does not run `one-small`, so it runs the model its CLI is set to.
    expect(model({ ...machine, repoPin: TWO }, 'worker')).toBe(TWO);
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
    // No front to follow: the measured adapter, on the model its CLI is set to.
    expect(model({ ...machine, front: '' }, 'worker')).toBe(TWO);
    const row = roleRows({ ...machine, front: '', measured: [] }).find((r) => r.role === 'worker');
    expect(row?.model).toBe('');
    expect(row?.by).toBe('detected default');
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

  // A worker that is installed but waits on a sign-in inside Briefy was said to be "not installed any more".
  it('says a worker waiting on a sign-in is not signed in, and how to sign it in', () => {
    const rows = (signedOut: NonNullable<RoleInput['signedOut']>) => roleRows({ ...parked, signedOut }).find((r) => r.role === 'worker');
    const chosen = identityOf(TWO, 'model-k');
    expect([rows([{ id: TWO, signIn: 'sign-in-two' }])?.by, rows([{ id: TWO, signIn: 'sign-in-two' }])?.why]).toEqual(['signed out', `${chosen} is not signed in inside Briefy — sign-in-two signs it in`]);
    expect(rows([{ id: ONE, signIn: 'sign-in-one' }])?.why).toBe(`${chosen} is not installed any more`);
  });
});

// The worker model: `auto` by default, where a worker runs on your own model and a review on another model than its
// writer's — the first the adapter lists, never a line or a name of Briefy's choosing. Made-up models whose lines end
// in the setting's words (R18).
describe('the worker model on the role table', () => {
  const OPUS = 'x-opus-5-5', SONNET = 'x-sonnet-5', HAIKU = 'x-haiku-5-5';
  const plan: RoleInput = { ...machine, measured: [], adapters: [{ id: ONE, models: ['x-opus-4-1', OPUS, SONNET, 'x-haiku-4-5', HAIKU] }], fronts: [frontOn(ONE, SONNET)], front: frontOn(ONE, SONNET) };
  const none: RoleInput = { ...plan, front: '', fronts: [] };
  const row = (i: RoleInput, role: string, against?: string): RoleRow => roleRows(i, against).find((r) => r.role === role) ?? { role: 'front', model: '', by: 'detected default', why: '' };
  const reviewing = (i: RoleInput, wrote: string): string | null => modelForRole(i, { role: 'reviewer', adapter: ONE, against: identityOf(ONE, wrote) });

  it('puts the worker on the model answering you, with no guess at the task’s size', () => {
    expect(row(plan, 'worker')).toMatchObject({ model: identityOf(ONE, SONNET), by: 'follows the model you chose' });
    expect(row(plan, 'worker').line).toBeUndefined();
    expect([workerModelOn(plan, ONE), modelForRole(plan, { role: 'worker', adapter: ONE, against: '' })]).toEqual([SONNET, SONNET]);
  });

  it('names no model where none answers you, so the CLI runs the one its own settings name', () => {
    expect([unnamedWriter(none), workerModelOn(none, ONE), modelForRole(none, { role: 'worker', adapter: ONE, against: '' })]).toEqual([ONE, null, null]);
    const shown = tableRows(none);
    expect(shown.find((r) => r.role === 'worker')).toMatchObject({ model: ONE });
    expect(roleRunsSaid(shown.find((r) => r.role === 'worker') ?? row(none, 'worker'), shown)).toBe('worker: its own default model');
  });

  it('runs an explicit haiku pick on the newest haiku the adapter lists', () => {
    expect(row({ ...plan, workerModel: 'haiku' }, 'worker').model).toBe(identityOf(ONE, HAIKU));
  });

  // A review was put on one line by its role whatever you ran, while its row said it followed your model.
  it('puts a review on the first model its adapter lists that is not the writer\'s, on no line, whoever wrote', () => {
    for (const wrote of [OPUS, SONNET, HAIKU, 'x-opus-4-1']) {
      const first = wrote === 'x-opus-4-1' ? OPUS : 'x-opus-4-1';
      expect(row(plan, 'reviewer', identityOf(ONE, wrote))).toMatchObject({ model: identityOf(ONE, first), by: 'follows the model you chose' });
      expect(row(plan, 'reviewer', identityOf(ONE, wrote)).line).toBeUndefined();
      expect(reviewing(plan, wrote)).toBe(first);
    }
  });

  it('puts a review on the line you picked, unless that is the writer\'s own model: independence comes first', () => {
    const picked: RoleInput = { ...plan, workerModel: 'sonnet' };
    expect(row(picked, 'reviewer', identityOf(ONE, OPUS))).toMatchObject({ model: identityOf(ONE, SONNET), line: 'sonnet' });
    expect(row(picked, 'reviewer', identityOf(ONE, SONNET)).model).toBe(identityOf(ONE, 'x-opus-4-1'));
    expect(reviewing(picked, OPUS)).toBe(SONNET);
    expect(reviewing(picked, SONNET)).toBe('x-opus-4-1');
  });

  it('gives way to an explicit pick', () => {
    expect(row({ ...plan, workerModel: 'opus' }, 'worker')).toMatchObject({ model: identityOf(ONE, OPUS), line: 'opus' });
  });

  it('leaves a model you chose for the role, and an adapter that bills your key, as they were', () => {
    const chosen = row({ ...plan, chosen: { worker: identityOf(ONE, OPUS) } }, 'worker');
    expect(chosen).toMatchObject({ model: identityOf(ONE, OPUS), by: 'chosen for this role' });
    const keyed: RoleInput = { ...plan, adapters: [{ id: ONE, models: [OPUS, SONNET], billed: true }] };
    expect(row(keyed, 'worker').model).toBe(identityOf(ONE, SONNET));
    expect(workerModelOn(keyed, ONE)).toBe(SONNET);
  });

  // `/role worker <key adapter>` names the adapter and leaves the model to the line.
  const key: RoleInput = { ...plan, adapters: [{ id: ONE, models: [OPUS, SONNET, HAIKU], billed: true }], chosen: { worker: ONE, reviewer: ONE } };

  it('runs a key you chose without a model on your own model, and on the line you picked', () => {
    expect(row(key, 'worker')).toMatchObject({ model: identityOf(ONE, SONNET), by: 'chosen for this role' });
    expect(workerModelOn(key, ONE)).toBe(SONNET);
    expect(row({ ...key, workerModel: 'haiku' }, 'worker')).toMatchObject({ model: identityOf(ONE, HAIKU), line: 'haiku' });
  });

  it('puts a review on a key you chose without a model on its first model that is not the one it reviews', () => {
    expect(row(key, 'reviewer', identityOf(ONE, OPUS))).toMatchObject({ model: identityOf(ONE, SONNET), by: 'chosen for this role' });
    expect(row(key, 'reviewer', identityOf(ONE, OPUS)).line).toBeUndefined();
    expect(row(key, 'reviewer', identityOf(ONE, SONNET)).model).toBe(identityOf(ONE, OPUS));
    expect(reviewing(key, HAIKU)).toBe(OPUS);
    expect(reviewing(key, SONNET)).toBe(OPUS);
  });

  it('keeps a model you named on the key over the line, and a key chosen for one role off the other', () => {
    expect(row({ ...key, chosen: { worker: identityOf(ONE, OPUS) }, workerModel: 'haiku' }, 'worker')).toMatchObject({ model: identityOf(ONE, OPUS), by: 'chosen for this role' });
    expect(row({ ...key, chosen: { worker: identityOf(ONE, OPUS) }, workerModel: 'haiku' }, 'worker').line).toBeUndefined();
    expect(row({ ...key, chosen: { worker: ONE } }, 'reviewer', identityOf(ONE, OPUS)).line).toBeUndefined();
  });

  it('moves work within your plan\'s login and never onto a key beside it', () => {
    const both: RoleInput = { ...plan, adapters: [{ id: ONE, models: [OPUS, SONNET] }, { id: TWO, models: [HAIKU], billed: true }] };
    expect(row({ ...both, workerModel: 'haiku' }, 'worker').model).toBe(identityOf(ONE, SONNET));
    expect(row({ ...both, workerModel: 'haiku' }, 'worker').line).toBeUndefined();
  });

  it('leaves an adapter that lists no model of the line on its own rule', () => {
    expect(row({ ...machine, workerModel: 'haiku' }, 'worker').model).toBe(row(machine, 'worker').model);
  });

  it('keeps the reviewer apart from the writer a worker row naming nothing sends work to', () => {
    const wrote = unnamedWriter(none);
    expect(row(none, 'worker').model).toBe('');
    expect(row(none, 'reviewer').model).toBe(row(none, 'reviewer', wrote).model);
    expect(tableRows(none).filter((r) => r.role !== 'worker')).toEqual(roleRows(none).filter((r) => r.role !== 'worker'));
  });

  // Walk 2, 2026-11-28: `/model` said "worker: no line — nothing named — headroom decides among what is installed" and the
  // reviewer row ran on. One sentence a role, in plain words.
  it('says which model each role runs, and the one reason, in a newcomer\'s words', () => {
    const rows = tableRows(plan);
    const said = (role: string): string => roleRunsSaid(rows.find((r) => r.role === role) ?? rows[0] ?? { role: 'front', model: '', by: 'detected default', why: '' }, rows);
    expect(said('worker')).toBe(`worker: ${SONNET} — the same as your chat`);
    expect(said('reviewer')).toMatch(/^reviewer: \S+ — never the writer's model$/u);
    const all = rows.map((r) => roleRunsSaid(r, rows)).join('\n');
    expect(all).not.toMatch(/headroom|line —|difference —|auto:|big/u);
    expect(all).not.toContain(`${ONE}:`);
    expect(roleRunsSaid({ role: 'worker', model: '', by: 'detected default', why: '' }, [])).toBe('worker: nothing signed in here can run it');
  });
});
