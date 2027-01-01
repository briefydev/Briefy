// The front's own tools behind the dial (tasks 2026-09-17 row 1): a read runs, an act your line named runs, a
// write is a card unless nobody is asked, and an act that leaves the machine is a card on every dial.
// …and on a turn nobody typed, nothing that changes anything runs without a card (2026-12-16).
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { toolCtx, watchedCtx } from '../tools/fixture.js';
import { defineTool, toolOk, type Permission, type ToolContext } from '../tools/types.js';
import type { ShadowStatus } from './shadow.js';
import { askingPermits, createDispatcher, forCall, PLANNED, type UndoableEdit } from './dispatch.js';
import { createBus, type Stamped } from '../core/events.js';
import { createRegistry } from '../tools/registry.js';
import { readFileTool } from '../tools/read_file.js';
import { picturesOpened } from '../providers/picture.js';
import { pngOf } from '../evals/png-fixture.js';
import { act } from '../tools/act.js';
import { git } from '../tools/git.js';
import { cancellationSignal } from '../core/abort.js';
import { err, ok } from '../core/result.js';
import { createAsker } from './ask.js';
import { markCutOff, markRemoved } from './fixture.js';
import { managedDoor } from './front-session.js';
import type { Gh } from './gh.js';
import { publishRepo } from './publish-repo.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { useKeptOut } from '../core/secrets.js';
import { learnKeptOut } from '../workers/kept-out.js';

const on = (permission: Permission): ReturnType<typeof defineTool> => defineTool({ name: `t-${permission}`, description: '', schema: z.object({}), permission, cost: 'free', handler: () => Promise.resolve(toolOk('ran')) });

/** Full-auto the user has taken for this repo, as `shadowState` derives it from the one stored bit. */
const LIVE: ShadowStatus = { state: 'live', line: '', mayConfirm: false };
/** Full-auto asked for and not yet taken: the dial reads `full-auto`, `auto-edits` is what runs. */
const SHADOW: ShadowStatus = { state: 'shadow', line: '3 of 4 agreed', mayConfirm: true };
const OFF: ShadowStatus = { state: 'off', line: '', mayConfirm: false };

const refusal = (d: Awaited<ReturnType<typeof askingPermits>>): string => (d === 'allow' ? '' : d.refused);

// A secret the person's environment held, which no worker is given, has no format to know it by: its value is hidden
// in what the chat reads back, as the answer and as the failure.
describe('what the chat reads back', () => {
  it('never holds a value of the person’s environment that no worker is given', async () => {
    const PASSWORD = 'correct-Horse-9-battery-staple';
    await learnKeptOut({ PATH: '/usr/bin:/bin', DB_PASSWORD: PASSWORD });
    const base = toolCtx();
    const reads = defineTool({ name: 'reads', description: '', schema: z.object({ fail: z.boolean() }), permission: 'read', cost: 'free', handler: ({ fail }) => Promise.resolve(fail ? err(`refused with ${PASSWORD}`) : toolOk({ text: `pass=${PASSWORD}`, rows: [PASSWORD, 'kept'], n: 2 })) });
    const dispatcher = createDispatcher({ registry: createRegistry([reads]), bus: base.bus, context: () => base, permits: askingPermits });
    expect([await dispatcher.call('a', 'reads', { fail: false }), await dispatcher.call('b', 'reads', { fail: true })]).toEqual([
      ok({ text: 'pass=[secret hidden]', rows: ['[secret hidden]', 'kept'], n: 2 }), err('refused with [secret hidden]'),
    ]);
    useKeptOut([]);
    base.store.close();
  });
});

describe('a picture one of Briefy’s tools opens', () => {
  it('is drawn under its call, and still reaches the model whole', async () => {
    const { ctx: base, events } = watchedCtx('opened-picture'), shot = join(await tempDir(), 'shot.png'), data = pngOf(6, 4, () => [0, 128, 255]).toString('base64');
    await writeFile(shot, Buffer.from(data, 'base64'));
    const dispatcher = createDispatcher({ registry: createRegistry([readFileTool]), bus: base.bus, context: () => base, permits: askingPermits });
    const answer = await dispatcher.call('c1', 'read_file', { path: shot });
    expect(answer).toEqual(ok({ path: shot, picture: shot }));
    expect(await picturesOpened([answer.ok ? answer.value : null])).toMatchObject([{ images: [{ mediaType: 'image/png', data }] }]);
    await vi.waitFor(() => { expect(events.at(-1)).toMatchObject({ type: 'turn.picture', turnId: base.turnId, callId: 'c1', png: data, width: 6, height: 4 }); });
    expect(JSON.stringify(events.filter((e) => e.type === 'tool.result'))).not.toContain(data);
    base.store.close();
  });

  it('is drawn for each a goal took of its page, and the answer keeps where they are', async () => {
    const { ctx: base, events } = watchedCtx('taken-pictures'), dir = await tempDir(), pictures = [join(dir, '1.png'), join(dir, '2.png')];
    for (const at of pictures) await writeFile(at, pngOf(6, 4, () => [0, 128, 255]));
    const goal = defineTool({ name: 'goal', description: '', schema: z.object({}), permission: 'read', cost: 'free', handler: () => Promise.resolve(toolOk({ done: true, pictures })) });
    const dispatcher = createDispatcher({ registry: createRegistry([goal]), bus: base.bus, context: () => base, permits: askingPermits });
    expect(await dispatcher.call('c1', 'goal', {})).toEqual(ok({ done: true, pictures }));
    await vi.waitFor(() => { expect(new Set(events.flatMap((e) => (e.type === 'turn.picture' && e.callId === 'c1' ? [e.id] : []))).size).toBe(2); });
    base.store.close();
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

  it('tells a tool when its call came in, not when its card was answered', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1000 });
    onTestFinished(() => { vi.useRealTimers(); });
    const base = toolCtx(), at: (number | undefined)[] = [];
    const tool = defineTool({ name: 'when', description: '', schema: z.object({}), permission: 'write', cost: 'free', handler: (_input, ctx) => { at.push(ctx.calledAt); return Promise.resolve(toolOk('')); } });
    const dispatcher = createDispatcher({ registry: createRegistry([tool]), bus: base.bus, context: () => base, permits: () => { vi.setSystemTime(60_000); return Promise.resolve('allow'); } });
    await dispatcher.call('when', 'when', {});
    expect(at).toEqual([1000]);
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

describe('a refused call', () => {
  it('is marked on its result, whoever refused it, and a call that ran and failed is not', async () => {
    const base = toolCtx(), outputs: unknown[] = [];
    base.bus.subscribe((e) => { if (e.type === 'tool.result') outputs.push(e.output); });
    const decides = defineTool({ name: 'decides', description: '', schema: z.object({ no: z.boolean() }), permission: 'read', cost: 'free', handler: ({ no }, ctx) => { if (no) ctx.notRun?.(); return Promise.resolve(err(no ? 'denied' : 'exit 1')); } });
    const dispatcher = createDispatcher({ registry: createRegistry([on('write'), decides]), bus: base.bus, context: () => base, permits: (tool) => Promise.resolve(tool.name === 'decides' ? 'allow' : { refused: 'not now' }) });
    await dispatcher.call('a', 't-write', {});
    await dispatcher.call('b', 'decides', { no: true });
    await dispatcher.call('c', 'decides', { no: false });
    expect(outputs).toEqual([{ error: 'not now', refused: true }, { error: 'denied', refused: true }, { error: 'exit 1' }]);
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
    // A card that closed with no answer is not the person's no.
    expect(refusal(await askingPermits(on('write'), {}, { ...ctx('auto-edits'), ask: () => Promise.resolve('withdrawn') }))).toBe('not allowed: t-write. Its card closed with “withdrawn”');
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

  // An edit `^Z` takes back runs unasked from auto-edits up; any other write keeps its card. A tool of the person's own
  // server must not ask on every call, full-auto's too, with no way to stop it asking.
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

  it('says what each answer of an "always" card does, keyed by the answers it is asked with, the lasting one in the tool’s own words', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-30T12:00:00.000Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    const cards: { readonly options: readonly string[]; readonly effects: unknown }[] = [];
    const base = toolCtx(), ctx = { ...base, ask: (_text: string, options: readonly string[], extra?: { readonly effects?: unknown }) => { cards.push({ options, effects: extra?.effects }); return Promise.resolve('deny'); } };
    const plain = defineTool({ name: 'other', description: '', schema: z.object({ name: z.string() }), permission: 'outward', cost: 'free', always: (i) => i.name, handler: () => Promise.resolve(toolOk(null)) });
    const server = { ...plain, alwaysSaid: 'always, for every call of this tool' };
    for (const tool of [plain, server]) await askingPermits(tool, { name: 'mcp__docs__create' }, ctx);
    const until = '2027-01-06T12:00:00.000Z';
    expect(cards).toEqual([
      { options: ['allow', 'deny', 'always'], effects: { allow: { does: 'once' }, deny: { does: 'none' }, always: { does: 'lasting', until } } },
      { options: ['allow', 'deny', server.alwaysSaid], effects: { allow: { does: 'once' }, deny: { does: 'none' }, [server.alwaysSaid]: { does: 'lasting', until } } },
    ]);
    for (const card of cards) expect(Object.keys(card.effects ?? {})).toEqual(card.options);
    base.store.close();
  });

  it('runs an undoable edit unasked at auto-edits, cards it at manual and when nobody typed, and refuses it at plan', async () => {
    const edit: UndoableEdit = { ...on('write'), undoable: () => true };
    const asked: string[] = [];
    const base = toolCtx();
    const ctx = (profile: 'manual' | 'auto-edits' | 'plan', turnKind: 'chat' | 'event' = 'chat') => ({ ...base, turnKind, tasks: { ...base.tasks, profile: () => profile, shadow: () => OFF }, ask: (text: string) => { asked.push(text); return Promise.resolve('y'); } });
    expect(await askingPermits(edit, {}, ctx('auto-edits'))).toBe('allow');
    expect(asked).toEqual([]);
    expect(await askingPermits(edit, {}, ctx('manual'))).toBe('allow');
    expect(asked).toEqual(['t-write']);
    expect(refusal(await askingPermits(edit, {}, ctx('plan')))).toBe(PLANNED);
    expect(refusal(await askingPermits(edit, {}, ctx('plan', 'event')))).toBe(PLANNED);
    expect(await askingPermits(edit, {}, ctx('auto-edits', 'event'))).toBe('allow');
    // Any other write: still a card at auto-edits.
    expect(refusal(await askingPermits(on('write'), {}, { ...ctx('auto-edits'), ask: () => Promise.resolve('n') }))).toBe('denied by user: t-write');
    expect(asked).toEqual(['t-write', 't-write']);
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

    // 2026-12-16: each was refused, so work a person had asked for stopped with nobody asked.
    it('asks one card for every act below full-auto, and takes a no', async () => {
      for (const profile of ['auto-edits', 'manual'] as const) {
        const { ctx, asked } = woken(profile, OFF);
        for (const p of ['yours', 'write', 'outward'] as const) expect(await askingPermits(on(p), {}, ctx)).toBe('allow');
        expect(asked).toEqual(['t-yours', 't-write', 't-outward']);
        expect(refusal(await askingPermits(on('yours'), {}, { ...ctx, ask: () => Promise.resolve('n') }))).toBe('denied by user: t-yours');
      }
    });

    it('lets the news be acted on where the user took the full-auto switch for this repo', async () => {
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
      // Every other act asks too on a turn nobody typed.
      expect(await askingPermits(act, { verb: 'merge', id: '166', text: '' }, below.ctx)).toBe('allow');
      expect(below.asked).toHaveLength(2);
      const tried = woken('full-auto', LIVE);
      failedAs(tried.ctx, 'conflict: one', 'conflict: two', 'conflict: three');
      expect(refusal(await askingPermits(act, resume, tried.ctx))).toContain('has failed 3 times and Briefy has tried it twice');
      const yours = woken('full-auto', LIVE);
      // A room the user closed: its failure is the only record of whose stop it was.
      failedAs(yours.ctx, 'conflict: one', 'killed by you: stopped from the board');
      expect(refusal(await askingPermits(act, resume, yours.ctx))).toContain('was stopped by the user');
      const stopped = woken('full-auto', LIVE);
      stopped.ctx.store.ensureTask('166', 'b', '');
      stopped.ctx.store.updateTask('166', { stopRevision: 1, stopReason: 'stopped from the board' });
      // A stop on the row is the user's to lift on their own card, at the admission: dispatch raises no y/n of its own.
      expect([await askingPermits(act, resume, stopped.ctx), stopped.asked]).toEqual(['allow', []]);
      // Work the user took off the board: a start puts it back, so nobody's turn starts it; a line the user typed does.
      const gone = woken('full-auto', LIVE);
      gone.ctx.store.ensureTask('166', 'b', '');
      markRemoved(gone.ctx.store, '166');
      expect(refusal(await askingPermits(act, resume, gone.ctx))).toBe('#166 was taken off the board by the user: starting it again would put it back unasked. Report it and name /resume 166.');
      expect(await askingPermits(act, resume, { ...gone.ctx, turnKind: 'chat' })).toBe('allow');
      const silent = woken('full-auto', LIVE);
      const quiet = 'worker produced no events in 300s; cause unknown; startup recovery stopped after two silent attempts';
      // A start that stayed silent leaves its task paused: each counts, so nobody's turn starts one for ever.
      for (const seq of [1, 2, 3]) silent.ctx.store.appendEvent({ type: 'task.paused', taskId: '166', why: quiet, lift: '/resume 166', seq, at: seq, repo: silent.ctx.repo });
      expect(refusal(await askingPermits(act, resume, silent.ctx))).toContain('has failed 3 times and Briefy has tried it twice');
      const flooded = woken('full-auto', LIVE);
      failedAs(flooded.ctx, 'conflict: one', 'conflict: two', 'conflict: three');
      // Other tasks' failures, more than the repo's newest 500, never hide this task's own.
      for (let n = 0; n < 501; n++) flooded.ctx.store.appendEvent({ type: 'task.failed', taskId: '77', message: 'other', seq: 10 + n, at: 10 + n, repo: flooded.ctx.repo });
      expect(refusal(await askingPermits(act, resume, flooded.ctx))).toContain('has failed 3 times and Briefy has tried it twice');
      const cut = woken('full-auto', LIVE);
      failedAs(cut.ctx, 'conflict: one');
      markCutOff(cut.ctx.store, '166');
      expect([refusal(await askingPermits(act, resume, cut.ctx)), cut.asked]).toEqual([expect.stringContaining('was started by a phone that is cut off'), []]);
      expect(silent.asked).toEqual([]);
      expect(await askingPermits(act, resume, { ...silent.ctx, turnKind: 'command' })).toBe('allow');
    });

    // The stop was the only hold it knew, read from how a failure began: a task or goal the user paused ran on.
    it('leaves what the user paused to the user, and still carries on every pause Briefy made itself', async () => {
      const resumeOf = (id: string) => ({ verb: 'resume', id, text: '' });
      const heldAs = (patch: { readonly summary: string; readonly heldBy?: 'user' }) => {
        const live = woken('full-auto', LIVE);
        live.ctx.store.ensureTask('7', 'b', '');
        live.ctx.store.updateTask('7', { state: 'paused', ...patch });
        return live;
      };
      // The user's pause goes on to the admission, which asks the user on its own card: no y/n here, on any dial.
      const paused = heldAs({ summary: 'paused by you; /resume to continue', heldBy: 'user' });
      expect([await askingPermits(act, resumeOf('7'), paused.ctx), paused.asked]).toEqual(['allow', []]);
      const below = woken('auto-edits', OFF);
      below.ctx.store.ensureTask('7', 'b', '');
      below.ctx.store.updateTask('7', { state: 'paused', summary: 'paused by you; /resume to continue', heldBy: 'user' });
      expect([await askingPermits(act, resumeOf('7'), below.ctx), below.asked]).toEqual(['allow', []]);
      // …and a room the user closed, known from its failure alone, is refused there as before, on any dial.
      below.ctx.store.appendEvent({ type: 'task.failed', taskId: '9', message: 'killed by you: stopped from the board', seq: 1, at: 1, repo: below.ctx.repo });
      expect([refusal(await askingPermits(act, resumeOf('9'), below.ctx)), below.asked]).toEqual([expect.stringContaining('#9 was stopped by the user'), []]);
      // Quota, sign-in, an update, a restart, no slot, a goal's own pause, a worker that never started: each recovers.
      for (const summary of ['paused — the selected route refused more usage; /resume to continue', 'paused — the vendor refused its login; /resume to continue', 'paused for an update; /resume to continue', 'paused by a restart; /resume to continue', 'paused as no slot was free; /resume to continue', 'paused with goal g1; /resume to continue']) {
        expect(await askingPermits(act, resumeOf('7'), heldAs({ summary }).ctx)).toBe('allow');
      }
      const goal = woken('full-auto', LIVE);
      const g = goal.ctx.store.addGoal('ship it');
      if (!g.ok) throw g.error;
      goal.ctx.store.updateGoal(g.value, { state: 'awaiting', summary: 'paused by you — /resume g1 to carry on', heldBy: 'user' });
      goal.ctx.store.ensureTask('8', 'b', '');
      goal.ctx.store.updateTask('8', { goalId: g.value, state: 'paused', summary: 'paused with goal g1; /resume to continue' });
      // A goal the user holds, and its task, are refused at their own admission in words naming `/resume g1`, with no card.
      expect([await askingPermits(act, resumeOf(g.value), goal.ctx), await askingPermits(act, resumeOf('8'), goal.ctx), goal.asked]).toEqual(['allow', 'allow', []]);
      goal.ctx.store.updateGoal(g.value, { state: 'awaiting', summary: 'paused by the chat — /resume g1 to carry on', heldBy: 'briefy' });
      expect(await askingPermits(act, resumeOf(g.value), goal.ctx)).toBe('allow');
      expect(await askingPermits(act, resumeOf('8'), goal.ctx)).toBe('allow');
    });

    it('does not count full-auto in shadow: the dial says it, the user has not taken it', async () => {
      const { ctx, asked } = woken('full-auto', SHADOW);
      for (const p of ['yours', 'write'] as const) await askingPermits(on(p), {}, ctx);
      expect(asked).toEqual(['t-yours', 't-write']);
    });
  });
});

// The model sent one outward act twice in one reply, two cards asked the same question, and the card read
// `act {"verb":…}`.
describe('the same call sent twice at once', () => {
  it('is one card and one act, its answer handed to both — and the card says the act in words', async () => {
    const asked: string[] = [];
    const ran: string[] = [];
    const base = toolCtx();
    const ctx = { ...base, turnId: 't1', ask: (text: string) => { asked.push(text); return Promise.resolve('y'); }, command: (line: string) => { ran.push(line); return Promise.resolve(ok('published')); } };
    const d = createDispatcher({ registry: createRegistry([act]), bus: createBus(), permits: askingPermits, context: () => ctx });
    const input = { verb: 'pr', id: '7', text: '' };
    const both = await Promise.all([d.call('m1', 'act', input), d.call('m2', 'act', input)]);
    expect(both.map((r) => r.ok && r.value)).toEqual(['published', 'published']);
    expect(ran).toEqual(['/pr 7']);
    expect(asked).toEqual(['push #7’s branch to origin, and open its pull request where origin is on GitHub?']);
  });
});

// A publish leaves the machine, so it asks on its command's own card, whoever sent the line and whatever the line typed
// this turn says. The words of that line once took the card away: "do not publish anything to github, my repo is called
// demo" holds `github`, `repo` and the name.
describe('the chat’s publish', () => {
  const LINES = ['do not publish anything to github, my repo is called demo', 'First git init, create a new private GitHub repo named demo on my account and push main to it.', ''];
  it.each(LINES)('is one card of the command’s, and nothing is made until its yes: “%s”', async (turnLine) => {
    const cwd = await tempRepo();
    const cards: string[] = [], calls: string[][] = [];
    const gh: Gh = (_at, args) => { calls.push([...args]); return Promise.resolve(ok('https://github.com/me/demo\n')); };
    const answers = ['cancel', 'create and push'];
    const command = (line: string): ReturnType<ToolContext['command']> => publishRepo({ gh, ask: (text) => { cards.push(text); return Promise.resolve(answers.shift() ?? ''); } }, cwd, line.split(' ').slice(1));
    const ctx = { ...toolCtx(), turnLine, ask: (text: string) => { cards.push(`the dial: ${text}`); return Promise.resolve('y'); }, command };
    const d = createDispatcher({ registry: createRegistry([act]), bus: createBus(), permits: askingPermits, context: () => ctx });
    const card = `Create the private GitHub repository “demo” on your account from ${cwd}, and push this branch to it?`;
    expect(await d.call('m1', 'act', { verb: 'publish', id: '', text: 'demo' })).toEqual(err(`nothing was published: no repository was made for ${cwd}`));
    expect([cards, calls]).toEqual([[card], []]);
    expect((await d.call('m2', 'act', { verb: 'publish', id: '', text: 'demo' })).ok).toBe(true);
    expect([cards, calls]).toEqual([[card, card], [['repo', 'create', 'demo', '--private', '--source', cwd, '--remote', 'origin', '--push']]]);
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
    await d.call('m7', 'act', { verb: 'pr', id: '7', text: '' });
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

