// The front's own tools behind the dial (tasks 2026-09-17 row 1): a read runs, an act your line named runs, a
// write is a card unless nobody is asked, and an act that leaves the machine is a card on every dial.
// …and on a turn nobody typed, nothing that changes anything runs at all (2026-09-22 row 1).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toolCtx } from '../tools/fixture.js';
import { typedRule } from '../memory/fixture.js';
import { mayBriefy } from './judge.js';
import { defineTool, toolOk, type Permission, type ToolContext } from '../tools/types.js';
import type { ShadowStatus } from './shadow.js';
import { askingPermits, createDispatcher, forCall, PLANNED, type UndoableEdit } from './dispatch.js';
import { createBus, type Stamped } from '../core/events.js';
import { createRegistry } from '../tools/registry.js';
import { act } from '../tools/act.js';
import { git } from '../tools/git.js';
import { cancellationSignal } from '../core/abort.js';
import { err, ok, type Result } from '../core/result.js';
import { createAsker } from './ask.js';
import { managedDoor } from './front-session.js';

const on = (permission: Permission): ReturnType<typeof defineTool> => defineTool({ name: `t-${permission}`, description: '', schema: z.object({}), permission, cost: 'free', handler: () => Promise.resolve(toolOk('ran')) });

/** Full-auto the owner has taken for this repo, as `shadowState` derives it from the one stored bit. */
const LIVE: ShadowStatus = { state: 'live', line: '', mayConfirm: false };
/** Full-auto asked for and not yet taken: the dial reads `full-auto`, `auto-edits` is what runs. */
const SHADOW: ShadowStatus = { state: 'shadow', line: '3 of 4 agreed', mayConfirm: true };
const OFF: ShadowStatus = { state: 'off', line: '', mayConfirm: false };

const refusal = (d: Awaited<ReturnType<typeof askingPermits>>): string => (d === 'allow' ? '' : d.refused);

describe('the person’s "never" rules on Briefy’s own tools', () => {
  /** A dispatcher whose tools answer `ran`, its `push` one reading the rules again as it pushes. */
  const ruledBy = (rule: string) => {
    const base = toolCtx();
    const id = typedRule(base.store, rule);
    base.store.setRatchet(id, 'judge', []);
    const named = (name: string, handler: (ctx: ToolContext) => Promise<Result<string, string>>): ReturnType<typeof defineTool> => defineTool({ name, description: '', schema: z.object({}).loose(), permission: 'read', cost: 'free', handler: (_input, ctx) => handler(ctx) });
    const ran = (): Promise<Result<string, string>> => Promise.resolve(toolOk('ran'));
    const pushes = async (ctx: ToolContext): Promise<Result<string, string>> => { const may = await mayBriefy({ store: ctx.store, call: ctx.callId }, 'push', 'fix to origin'); return may.ok ? toolOk('pushed') : err(may.error); };
    const registry = createRegistry([named('shell', ran), named('read_file', ran), named('edit_file', ran), named('delegate', ran), named('git', pushes)]);
    return { id, store: base.store, call: createDispatcher({ registry, bus: base.bus, permits: askingPermits, context: () => base }).call };
  };

  it('refuses a call a rule names, and lets words about it and other work through', async () => {
    const { call, store } = ruledBy('never read .env');
    for (const [name, input] of [['shell', { command: 'cat .env' }], ['read_file', { path: '.env' }]] as const) {
      const r = await call(name, name, input);
      expect(r.ok ? '' : r.error, name).toContain('your rule refuses this: never read .env');
    }
    for (const [name, input] of [['shell', { command: 'npm test' }], ['read_file', { path: 'src/a.ts' }], ['delegate', { task: 'fix it, and never read .env' }]] as const) expect(await call(name, name, input), name).toEqual({ ok: true, value: 'ran' });
    store.close();
  });

  // One `/override` was spent at the door, and the push behind it refused under the same rule.
  it('lets one override through a whole push, and the rule holds again after it', async () => {
    const { id, call, store } = ruledBy('never push');
    const push = { args: ['push', '-u', 'origin', 'fix'] };
    expect((await call('a', 'git', push)).ok).toBe(false);
    expect(store.overridden(id, Date.now(), 'just this one').ok).toBe(true);
    expect(await call('b', 'git', push)).toEqual({ ok: true, value: 'pushed' });
    expect((await call('c', 'git', push)).ok).toBe(false);
    store.close();
  });
});

describe('cancelled tool calls', () => {
  it('does not request permission or invoke an already stopped call', async () => {
    const base = toolCtx(), stop = new AbortController();
    let permissions = 0;
    const dispatcher = createDispatcher({ registry: createRegistry([on('write')]), bus: base.bus, context: () => ({ ...base, signal: stop.signal }), permits: () => { permissions += 1; return Promise.resolve('allow'); } });
    stop.abort();
    expect(await dispatcher.call('stopped', 't-write', {})).toEqual(err('tool call cancelled'));
    expect(permissions).toBe(0);
    base.store.close();
  });

  it('cannot act on a permission that arrives after cancellation', async () => {
    const base = toolCtx(), stop = new AbortController();
    const permission = Promise.withResolvers<'allow'>();
    let invoked = 0;
    const registry = createRegistry([on('write')]);
    const dispatcher = createDispatcher({ registry: { ...registry, call: (...args) => { invoked += 1; return registry.call(...args); } }, bus: base.bus, context: () => ({ ...base, signal: stop.signal }), permits: () => permission.promise });
    const pending = dispatcher.call('late', 't-write', {});
    stop.abort();
    permission.resolve('allow');
    expect(await pending).toEqual(err('tool call cancelled'));
    expect(invoked).toBe(0);
    base.store.close();
  });

  it('removes a disconnected call’s permission card while another call finishes', async () => {
    const base = toolCtx(), asker = createAsker(base.bus), stop = new AbortController();
    const cards = Promise.withResolvers<undefined>();
    const ran: string[] = [];
    const tool = defineTool({ name: 'write-item', description: '', schema: z.object({ item: z.string() }), permission: 'write', cost: 'free', handler: ({ item }) => { ran.push(item); return Promise.resolve(toolOk(item)); } });
    base.bus.subscribe((event) => { if (event.type === 'question.asked' && asker.pending().length === 2) cards.resolve(undefined); });
    const dispatcher = createDispatcher({ registry: createRegistry([tool]), bus: base.bus, permits: askingPermits, context: () => {
      const signal = cancellationSignal();
      if (signal === undefined) throw new Error('managed call must carry cancellation');
      return { ...base, signal, ask: (text, options, extra) => asker.ask(text, options, { ...extra, signal, stopsWithTurn: 'turn:one' }) };
    } });
    const dispatch = managedDoor(dispatcher, () => false);
    const first = dispatch('write-item', { item: 'first' }, stop.signal);
    const second = dispatch('write-item', { item: 'second' }, new AbortController().signal);
    await cards.promise;
    const firstCard = asker.pending()[0]?.questionId ?? '';
    stop.abort();
    expect(await first).toEqual(err('tool call cancelled'));
    expect(asker.pending()).toHaveLength(1);
    expect(asker.answer(firstCard, 'y')).toBe(false);
    expect(ran).toEqual([]);
    asker.answer(asker.pending()[0]?.questionId ?? '', 'y');
    expect((await second).ok).toBe(true);
    expect(ran).toEqual(['second']);
    base.store.close();
  });
});

describe('askingPermits', () => {
  it('runs reads and ask-tools, runs what your line named, cards writes on auto-edits, and lets writes through when the dial asks nobody', async () => {
    const asked: string[] = [];
    const base = toolCtx();
    const ctx = (profile: 'auto-edits' | 'full-auto') => ({ ...base, tasks: { ...base.tasks, profile: () => profile, shadow: () => (profile === 'full-auto' ? LIVE : OFF) }, ask: (text: string) => { asked.push(text); return Promise.resolve('n'); } });
    expect(await askingPermits(on('read'), {}, ctx('auto-edits'))).toBe('allow');
    expect(await askingPermits(on('ask'), {}, ctx('auto-edits'))).toBe('allow');
    // The act your own line named: no second card, on any dial.
    expect(await askingPermits(on('yours'), {}, ctx('auto-edits'))).toBe('allow');
    expect(refusal(await askingPermits(on('write'), {}, ctx('auto-edits')))).toBe('denied by user: t-write');
    expect(asked).toEqual(['t-write']);
    expect(await askingPermits(on('write'), {}, ctx('full-auto'))).toBe('allow');
    // Outward never rides the dial: full-auto was never consent to leave the machine.
    expect(refusal(await askingPermits(on('outward'), {}, ctx('full-auto')))).toBe('denied by user: t-outward');
    expect(asked).toEqual(['t-write', 't-outward']);
  });

  it('clones and fetches with no card on full-auto, and never below it, nor for a push or a line that can name a program', async () => {
    const base = toolCtx('/app'), cards: string[] = [];
    const on = (profile: 'auto-edits' | 'full-auto') => ({ ...base, turnLine: 'get me a copy of x', tasks: { ...base.tasks, profile: () => profile, shadow: () => LIVE }, ask: (text: string) => { cards.push(text); return Promise.resolve('n'); } });
    const clone = { args: ['clone', 'https://github.com/example/x.git', '/tmp/x'] };
    expect(await askingPermits(git, clone, on('full-auto'))).toBe('allow');
    for (const line of ['fetch --prune origin', 'fetch origin pull/7/head:pr-7']) expect(await askingPermits(git, { args: line.split(' ') }, on('full-auto'))).toBe('allow');
    expect(refusal(await askingPermits(git, clone, on('auto-edits')))).toBe('denied by user: git');
    const ours = ['push origin main', 'push --force origin main', '-c core.sshCommand=x fetch', 'fetch --upload-pack=x origin', 'clone -c core.sshCommand=x u d', 'clone --template=x u d', 'clone ext::x d', 'fetch origin +main:feature', 'fetch --prune origin main:work'];
    for (const line of ours) expect(refusal(await askingPermits(git, { args: line.split(' ') }, on('full-auto')))).toBe('denied by user: git');
    expect(refusal(await askingPermits(git, { args: ['fetch'], then: [['push']] }, on('full-auto')))).toBe('denied by user: git');
    // Full-auto asked for and not yet taken runs as auto-edits.
    const wanted = on('full-auto');
    expect(refusal(await askingPermits(git, clone, { ...wanted, tasks: { ...wanted.tasks, shadow: () => ({ ...LIVE, state: 'shadow' as const }) } }))).toBe('denied by user: git');
    expect(cards).toHaveLength(ours.length + 3);
  });

  it('hands a card what its tool shows of the call, and no more than the words where it shows nothing', async () => {
    const showing = defineTool({ name: 't-shows', description: '', schema: z.object({ to: z.string() }), permission: 'outward', cost: 'free', shown: (i) => ({ new_string: i.to }), handler: () => Promise.resolve(toolOk('ran')) });
    const cards: unknown[][] = [];
    const ctx = { ...toolCtx(), ask: (...card: unknown[]) => { cards.push(card.slice(2)); return Promise.resolve('y'); } };
    expect(await askingPermits(showing, { to: 'b' }, ctx)).toBe('allow');
    expect(await askingPermits(on('outward'), {}, ctx)).toBe('allow');
    expect(cards).toEqual([[{ input: { new_string: 'b' } }], []]);
  });

  // The owner, 2026-11-30 (D1/D2): an edit `^Z` takes back runs unasked from auto-edits up; any other write keeps its card.
  // 2026-12-15: a tool of the person's own server asked on every call, full-auto's too, with no way to stop it asking.
  it('asks once for a tool whose card offers "always", and again for another tool, another repo or a plain yes', async () => {
    const asked: (readonly string[])[] = [];
    let answer = 'allow';
    const base = toolCtx(), ctx = { ...base, ask: (_text: string, options: readonly string[]) => { asked.push(options); return Promise.resolve(answer); } };
    const tool = defineTool({ name: 'other', description: '', schema: z.object({ name: z.string() }), permission: 'outward', cost: 'free', always: (i) => i.name, handler: () => Promise.resolve(toolOk(null)) });
    const use = (name: string, at: ToolContext = ctx) => askingPermits(tool, { name }, at);
    expect([await use('mcp__docs__create'), await use('mcp__docs__create'), asked.length]).toEqual(['allow', 'allow', 2]);
    answer = 'always';
    expect([await use('mcp__docs__create'), await use('mcp__docs__create'), asked.length]).toEqual(['allow', 'allow', 3]);
    answer = 'deny';
    expect([refusal(await use('mcp__docs__send')), refusal(await use('mcp__docs__create', { ...ctx, repo: '/elsewhere' }))]).toEqual(['denied by user: other', 'denied by user: other']);
    expect(asked[0]).toEqual(['allow', 'deny', 'always']);
    base.store.close();
  });

  it('runs an undoable edit unasked at auto-edits, cards it at manual, refuses it at plan, and refuses it when nobody typed', async () => {
    const edit: UndoableEdit = { ...on('write'), undoable: () => true };
    const asked: string[] = [];
    const base = toolCtx();
    const ctx = (profile: 'manual' | 'auto-edits' | 'plan', turnKind: 'chat' | 'event' = 'chat') => ({ ...base, turnKind, tasks: { ...base.tasks, profile: () => profile, shadow: () => OFF }, ask: (text: string) => { asked.push(text); return Promise.resolve('y'); } });
    expect(await askingPermits(edit, {}, ctx('auto-edits'))).toBe('allow');
    expect(asked).toEqual([]);
    expect(await askingPermits(edit, {}, ctx('manual'))).toBe('allow');
    expect(asked).toEqual(['t-write']);
    expect(refusal(await askingPermits(edit, {}, ctx('plan')))).toBe(PLANNED);
    expect(refusal(await askingPermits(edit, {}, ctx('auto-edits', 'event')))).toContain('nobody typed this turn');
    // Any other write: still a card at auto-edits.
    expect(refusal(await askingPermits(on('write'), {}, { ...ctx('auto-edits'), ask: () => Promise.resolve('n') }))).toBe('denied by user: t-write');
    expect(asked).toEqual(['t-write']);
  });

  it('reads the permission off the call, not the tool, where the input decides it', async () => {
    const tool = defineTool({ name: 'g', description: '', schema: z.object({ verb: z.string() }), permission: 'write', permissionOf: (i) => (i.verb === 'log' ? 'read' : 'write'), cost: 'free', handler: () => Promise.resolve(toolOk('ran')) });
    const base = toolCtx();
    const ctx = { ...base, ask: () => Promise.resolve('n') };
    expect(await askingPermits(tool, { verb: 'log' }, ctx)).toBe('allow');
    expect(refusal(await askingPermits(tool, { verb: 'reset' }, ctx))).toBe('denied by user: g');
    // An input the schema refuses is the tool's own permission: the handler then refuses it in words.
    expect(tool.permissionOf({})).toBe('write');
  });

  describe('a turn nobody typed (2026-09-22 row 1)', () => {
    const woken = (profile: 'manual' | 'auto-edits' | 'full-auto', shadow: ShadowStatus) => {
      const base = toolCtx();
      const asked: string[] = [];
      return { asked, ctx: { ...base, turnKind: 'event' as const, tasks: { ...base.tasks, profile: () => profile, shadow: () => shadow }, ask: (text: string) => { asked.push(text); return Promise.resolve('y'); } } };
    };

    it('still reports: a read and a question of its own run', async () => {
      const { ctx } = woken('auto-edits', OFF);
      expect(await askingPermits(on('read'), {}, ctx)).toBe('allow');
      expect(await askingPermits(on('ask'), {}, ctx)).toBe('allow');
    });

    it('refuses every act in words, and raises no card doing it', async () => {
      const { ctx, asked } = woken('auto-edits', OFF);
      for (const p of ['yours', 'write', 'outward'] as const) {
        const said = refusal(await askingPermits(on(p), {}, ctx));
        expect(said).toContain(`t-${p} is not yours to run`);
        expect(said).toContain('nobody typed this turn');
        // The words the front reports with: the dial it is on, and the one position that acts unasked.
        expect(said).toContain('The dial is auto-edits');
        expect(said).toContain('full-auto');
      }
      expect(asked).toEqual([]);
    });

    it('refuses on manual too — the dial below asks more, never less', async () => {
      const { ctx } = woken('manual', OFF);
      expect(refusal(await askingPermits(on('yours'), {}, ctx))).toContain('nobody typed this turn');
    });

    it('lets the news be acted on where the owner took the full-auto switch for this repo', async () => {
      const { ctx, asked } = woken('full-auto', LIVE);
      expect(await askingPermits(on('yours'), {}, ctx)).toBe('allow');
      expect(await askingPermits(on('write'), {}, ctx)).toBe('allow');
      // …and still a card for outward, answered here with a yes: leaving the machine was never on the dial.
      expect(await askingPermits(on('outward'), {}, ctx)).toBe('allow');
      expect(asked).toEqual(['t-outward']);
    });

    // Plan step 3 (2026-10-13): "it finds the cause, then waits for you — type /resume 166".
    it('carries a failed task on by itself on full-auto, asks one card below it, and never past two tries or a stop of yours', async () => {
      const resume = { verb: 'resume', id: '166', text: 'the repo’s picker test holds: keep the setup rows' };
      const failedAs = (ctx: ReturnType<typeof woken>['ctx'], ...messages: readonly string[]): void => {
        for (const [i, message] of messages.entries()) ctx.store.appendEvent({ type: 'task.failed', taskId: '166', message, seq: i + 1, at: i + 1, repo: ctx.repo });
      };
      const live = woken('full-auto', LIVE);
      failedAs(live.ctx, 'conflict: remove the setup rows contradicts src/ui/picker.test.ts');
      expect(await askingPermits(act, resume, live.ctx)).toBe('allow');
      expect(live.asked).toEqual([]);
      const below = woken('auto-edits', OFF);
      failedAs(below.ctx, 'conflict: remove the setup rows contradicts src/ui/picker.test.ts');
      expect(await askingPermits(act, resume, below.ctx)).toBe('allow');
      expect(below.asked).toEqual(['resume #166 with this settled: the repo’s picker test holds: keep the setup rows?']);
      // Every other act stays the user's on a turn nobody typed.
      expect(refusal(await askingPermits(act, { verb: 'merge', id: '166', text: '' }, below.ctx))).toContain('nobody typed this turn');
      const tried = woken('full-auto', LIVE);
      failedAs(tried.ctx, 'conflict: one', 'conflict: two', 'conflict: three');
      expect(refusal(await askingPermits(act, resume, tried.ctx))).toContain('has failed 3 times and Briefy has tried it twice');
      const yours = woken('full-auto', LIVE);
      failedAs(yours.ctx, 'conflict: one', 'killed by you: stopped from the board');
      expect(refusal(await askingPermits(act, resume, yours.ctx))).toContain('was stopped by the user');
      const silent = woken('full-auto', LIVE);
      const quiet = 'worker produced no events in 300s; cause unknown; startup recovery stopped after two silent attempts';
      // A start that stayed silent leaves its task paused: each counts, so nobody's turn starts one for ever.
      for (const seq of [1, 2, 3]) silent.ctx.store.appendEvent({ type: 'task.paused', taskId: '166', why: quiet, lift: '/resume 166', seq, at: seq, repo: silent.ctx.repo });
      expect(refusal(await askingPermits(act, resume, silent.ctx))).toContain('has failed 3 times and Briefy has tried it twice');
      expect(silent.asked).toEqual([]);
      expect(await askingPermits(act, resume, { ...silent.ctx, turnKind: 'command' })).toBe('allow');
    });

    it('does not count full-auto in shadow: the dial says it, the owner has not taken it', async () => {
      const { ctx } = woken('full-auto', SHADOW);
      expect(refusal(await askingPermits(on('yours'), {}, ctx))).toContain('nobody typed this turn');
      expect(refusal(await askingPermits(on('write'), {}, ctx))).toContain('nobody typed this turn');
    });
  });
});

// The owner's run, 2026-09-26: the model sent `publish` twice in one reply, two cards asked the same question, and
// the card read `act {"verb":"publish","id":"","text":"admin-dashboard-3"}`.
describe('the same call sent twice at once', () => {
  it('is one card and one act, its answer handed to both — and the card says the act in words', async () => {
    const asked: string[] = [];
    const ran: string[] = [];
    const base = toolCtx();
    const ctx = { ...base, turnId: 't1', ask: (text: string) => { asked.push(text); return Promise.resolve('y'); }, command: (line: string) => { ran.push(line); return Promise.resolve(ok('published')); } };
    const d = createDispatcher({ registry: createRegistry([act]), bus: createBus(), permits: askingPermits, context: () => ctx });
    const input = { verb: 'publish', id: '', text: 'admin-dashboard-3 private' };
    const both = await Promise.all([d.call('m1', 'act', input), d.call('m2', 'act', input)]);
    expect(both.map((r) => r.ok && r.value)).toEqual(['published', 'published']);
    expect(ran).toEqual(['/publish admin-dashboard-3 private']);
    // The visibility read apart from the name, as `/publish` reads it (proof run 7 showed “admin-dashboard-7 private”).
    expect(asked).toEqual(['create the private GitHub repository “admin-dashboard-3” on your account and push this folder to it?']);
  });
});

// Row 12, proof run 20: the owner typed "create a new private GitHub repo named admin-dashboard-20", and the front's
// publish asked the same thing on a card — the run's one touch.
describe('an outward act the typed line named', () => {
  const LINE = 'First git init, create a new private GitHub repo named admin-dashboard-20 on my account and push main to it.';
  const run = async (turnLine: string, text: string): Promise<string[]> => {
    const asked: string[] = [];
    const base = toolCtx();
    const ctx = { ...base, turnLine, ask: (q: string) => { asked.push(q); return Promise.resolve('n'); } };
    await askingPermits(act, { verb: 'publish', id: '', text }, ctx);
    return asked;
  };
  it('runs with no card when the line names that repo on GitHub, private as asked', async () => {
    expect(await run(LINE, 'admin-dashboard-20 private')).toEqual([]);
    expect(await run('make a public github repository called "site"', 'site public')).toEqual([]);
  });
  it('is still a card for another name, another visibility, or a line that never said GitHub', async () => {
    expect(await run(LINE, 'admin-dashboard-21')).toHaveLength(1);
    expect(await run(LINE, 'admin-dashboard-20 public')).toHaveLength(1);
    expect(await run('put admin-dashboard-20 in a repo', 'admin-dashboard-20')).toHaveLength(1);
    expect(await run('', 'admin-dashboard-20')).toHaveLength(1);
  });
});

// Task row 100: a call's own card names it, so its row says it waits on you, and its own step goes under its row.
describe('a call in hand', () => {
  it('raises its cards with its own id and says its step on the bus under that id', async () => {
    const extras: unknown[] = [];
    const bus = createBus();
    const progress: Stamped[] = [];
    bus.subscribe((e) => { if (e.type === 'tool.progress') progress.push(e); });
    const base = toolCtx();
    const ctx = { ...base, bus, turnId: 't1', ask: (_text: string, _options: readonly string[], extra?: unknown) => { extras.push(extra); return Promise.resolve('y'); }, command: () => Promise.resolve(ok('published')) };
    const d = createDispatcher({ registry: createRegistry([act]), bus, permits: askingPermits, context: () => ctx });
    await d.call('m7', 'act', { verb: 'publish', id: '', text: 'a-repo private' });
    expect(extras).toEqual([{ callId: 'm7' }]);
    const step = forCall(ctx, 'm9');
    step.progress?.('planning the next steps');
    expect(progress.map((e) => (e.type === 'tool.progress' ? [e.callId, e.text] : []))).toEqual([['m9', 'planning the next steps']]);
  });

  // …and a command it runs (the chat's `git init` is `/init`, 2026-12-04): every card the command raises names the call.
  it('runs a command with its own id, so a card the command raises names the call it holds up', async () => {
    const said: unknown[] = [];
    const step = forCall({ ...toolCtx(), command: (_line, s) => { said.push(s); return Promise.resolve(ok('ran')); } }, 'm5');
    await step.command('/init');
    expect(said).toEqual([{ callId: 'm5' }]);
  });

  // …and a long copy of the files it names says how far it is under the call's row (Track 1, 2026-11-29).
  it('files with its own id, so a card the filing raises — the git card — names the call it holds up (2026-10-14)', async () => {
    const filed: unknown[] = [];
    const base = toolCtx();
    const steps: Stamped[] = [];
    base.bus.subscribe((e) => { if (e.type === 'tool.progress') steps.push(e); });
    const step = forCall({ ...base, file: (_line, said) => { filed.push(said); said?.progress?.('copying a.mov · 1.0 MB of 3.0 MB'); return Promise.resolve('filed'); } }, 'm4');
    await step.file('add a dark mode toggle', { waits: true });
    const progressing: unknown = expect.any(Function);
    expect(filed).toEqual([{ waits: true, callId: 'm4', progress: progressing }]);
    expect(steps.map((e) => (e.type === 'tool.progress' ? [e.callId, e.text] : []))).toEqual([['m4', 'copying a.mov · 1.0 MB of 3.0 MB']]);
  });
});

