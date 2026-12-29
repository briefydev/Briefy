import { describe, expect, it, vi } from 'vitest';
import type { Job } from '../core/job.js';
import { useKeptOut } from '../core/secrets.js';
import { err, ok } from '../core/result.js';
import { goalClock } from '../drive/clock.js';
import { outcomeOf } from '../drive/drive.js';
import { device } from './device.js';
import { NO_CLIENT, UNASKED, WITHDRAWN } from '../harness/ask.js';
import { handsSeed, noHands } from './hands.js';
import { browser } from './browser.js';
import * as browserGoals from '../browser/goals.js';
import * as deviceGoals from '../device/goals.js';
import type { Stamped } from '../core/events.js';
import { toolCtx } from './fixture.js';
import { workerDrive, type DriveRoute } from '../drive/worker.js';
import { compileMemory } from '../memory/compile.js';
import { forOwner } from '../memory/curator.js';
import { keptHere } from '../memory/store-repo.js';
import { recall } from './recall.js';
import { remember } from './remember.js';
import { passedOn } from './whole-answer.js';

/** A browser whose goals do just this. */
const doing = (run: browserGoals.Goals['do']): browserGoals.Goals => ({ do: run, check: () => Promise.resolve(err('')), read: () => Promise.resolve(err('')) });

describe('browser tool', () => {
  it('takes one of read, do or check — a read runs silently, a goal is a write behind the dial', async () => {
    expect(browser.permissionOf({ read: 'https://docs.example/' })).toBe('read');
    expect(browser.permissionOf({ do: 'log in', url: 'https://app.example/' })).toBe('write');
    expect(browser.permissionOf({ check: 'it lists three plans' })).toBe('write');
    expect(browser.permissionOf({})).toBe('write');
    expect(await browser.invoke({}, toolCtx())).toEqual({ ok: false, error: 'browser takes one of read, do or check' });
    expect(await browser.invoke({ read: 'https://docs.example/', do: 'x' }, toolCtx())).toEqual({ ok: false, error: 'browser takes one of read, do or check' });
    // No link in a test's process: a read says so, and a goal with no browse worker to run on says that first.
    const ctx = toolCtx();
    expect(await browser.invoke({ read: 'https://docs.example/' }, ctx)).toEqual({ ok: false, error: 'browser: no link in this process' });
    expect(await browser.invoke({ do: 'log in', url: 'https://app.example/' }, ctx)).toEqual(err(noHands(ctx.repo)));
    expect(await browser.invoke({ check: 'the plans page lists three plans on app.example' }, ctx)).toEqual(err(noHands(ctx.repo)));
  });

  it('routes both chat drives to the pool, never the supervisor’s door', async () => {
    const base = toolCtx();
    const sealed = vi.fn(() => Promise.resolve(err('supervisor called')));
    const drive = vi.fn((_work: unknown, tell?: (text: string) => void) => { tell?.('queued'); return Promise.resolve(err('browse lease refused')); });
    const progress = vi.fn();
    const on = { ...base, sealed, drive, progress };
    expect(await browser.invoke({ do: 'open the page', url: 'https://app.example/' }, on)).toEqual(err('browse lease refused'));
    expect(await device.invoke({ do: 'open the app', app: 'dev.example.app' }, on)).toEqual(err('browse lease refused'));
    expect(drive).toHaveBeenCalledTimes(2);
    expect(progress.mock.calls).toEqual([['queued'], ['queued']]);
    expect(sealed).toHaveBeenCalledTimes(0);
  });

  it('keeps a goal’s presses on its turn, each goal under an id of its own', async () => {
    const stopped = (seed: { readonly pressed?: (said: string) => void }): Record<'do' | 'check' | 'read', () => Promise<ReturnType<typeof err<string>>>> => {
      const pressing = (): Promise<ReturnType<typeof err<string>>> => { seed.pressed?.('these may have run: click "Send"'); return Promise.resolve(err('stopped')); };
      return { do: pressing, check: pressing, read: pressing };
    };
    const onPage = vi.spyOn(browserGoals, 'goalsFor').mockImplementation(stopped), inApp = vi.spyOn(deviceGoals, 'deviceGoalsOn').mockImplementation(stopped);
    try {
      const ctx = toolCtx(), rows: Stamped[] = [];
      ctx.bus.subscribe((e) => rows.push(e));
      const drive: DriveRoute = (work) => work(workerDrive()), on = { ...ctx, drive };
      for (const line of ['send it', 'send the other']) await browser.invoke({ do: line, url: 'https://app.example/' }, on);
      await device.invoke({ do: 'send it', app: 'dev.example.app' }, on);
      const acted = rows.flatMap((e) => (e.type === 'turn.acted' ? [e] : []));
      expect(acted.map((e) => [e.turnId, e.said])).toEqual(Array.from({ length: 3 }, () => ['t1', 'these may have run: click "Send"']));
      expect(new Set(acted.map((e) => e.goal)).size).toBe(3);
    } finally { onPage.mockRestore(); inApp.mockRestore(); }
  });

  it('says a goal’s step under its row and its whole list beside it, with no secret Briefy knows, and keeps the list while a lost browser is waited for', async () => {
    const list: Job = { site: 'app.example', sites: ['app.example'], ms: 5, steps: [{ id: '1', state: 'done', did: 'Opened', what: 'app.example' }], now: { text: 'Reading the page' } };
    const hidden: string[] = [];
    const onPage = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => doing(() => {
      seed.job?.tell(list);
      hidden.push(seed.job?.hide('key correct-Horse-9') ?? '');
      seed.waiting?.('waiting for Brave to come back');
      return Promise.resolve(err('stopped'));
    }));
    useKeptOut([{ said: 'the value of DB_PASSWORD', value: 'correct-Horse-9' }]);
    try {
      const drive: DriveRoute = (work) => work(workerDrive()), progress = vi.fn();
      await browser.invoke({ do: 'read it', url: 'https://app.example/' }, { ...toolCtx(), drive, progress });
      expect(progress.mock.calls[0]).toEqual(['reading the page', list]);
      expect(progress.mock.calls[1]).toMatchObject(['waiting for Brave to come back', { steps: list.steps, now: { text: 'waiting for Brave to come back' } }]);
      expect(hidden).toEqual(['key [secret hidden]']);
    } finally { useKeptOut([]); onPage.mockRestore(); }
  });

  it('tells a goal what the goals before it in its turn did, those of no other turn, and that it only looks', async () => {
    const told: unknown[] = [], did = { what: 'click "Add to basket"', seen: 'expected' as const };
    const onPage = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => doing((goal, _url, o) => { told.push([goal, o?.reads, o?.earlier?.()]); seed.took?.([did]); return Promise.resolve(err('stopped')); }));
    try {
      const drive: DriveRoute = (work) => work(workerDrive()), first = { ...toolCtx(), run: 'two-goals', drive }, url = 'https://app.example/';
      await browser.invoke({ do: 'add it', url }, first);
      await browser.invoke({ do: 'say what the basket holds', reads: true, url }, { ...first });
      await browser.invoke({ do: 'add another', url }, { ...first, turnId: 't2' });
      expect(told).toEqual([['add it', undefined, []], ['say what the basket holds', true, [did]], ['add another', undefined, []]]);
    } finally { onPage.mockRestore(); }
  });

  it('leaves every goal’s answer to the chat’s model, one marked as the whole request too, and tells that model of no other reply', async () => {
    const saved = { ...outcomeOf({ done: true, line: 'done: save it', findings: [], turns: 1, usd: 0, ms: 1, why: '', clock: goalClock().read() }), note: 'It is saved.', pictures: ['/p/1.png'] };
    const onPage = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => doing(() => { seed.took?.([{ what: 'click "Save"', seen: 'expected' }]); return Promise.resolve(ok(saved)); }));
    try {
      const drive: DriveRoute = (work) => work(workerDrive()), ctx = { ...toolCtx(), run: 'whole-goal', drive }, said: (string | null)[] = [];
      for (const how of [{ whole: true }, {}, { whole: true, reads: true }, { reads: true }]) {
        expect(await browser.invoke({ do: 'save it', url: 'https://app.example/', ...how }, ctx)).toEqual(ok(saved));
        said.push(passedOn(ctx));
      }
      expect(said).toEqual([null, null, null, null]);
      expect([browser.description, JSON.stringify(browser.inputSchema)].filter((words) => /your reply|is the reply/u.test(words))).toEqual([]);
      await browser.invoke({ check: 'it is saved', url: 'https://app.example/', whole: true }, ctx);
      expect(passedOn(ctx)).toBeNull();
    } finally { onPage.mockRestore(); }
  });

  it('tells a goal’s card nobody answered from one the user refused', async () => {
    const press = { tool: 'browser', input: {}, what: 'send', blastRadius: 'the page', reversible: false };
    const said = (answer: string): Promise<string> => handsSeed({ ...toolCtx(), ask: () => Promise.resolve(answer) }).card(press);
    expect(await Promise.all(['allow', 'deny', NO_CLIENT, WITHDRAWN].map(said))).toEqual(['allowed', 'refused', 'unanswered', 'unanswered']);
  });

  it('takes a goal’s card down with the worker that drives it, and the goal with it', async () => {
    const worker = workerDrive(), signals: (AbortSignal | undefined)[] = [];
    const seed = handsSeed({ ...toolCtx(), ask: (_text, _options, extra) => { signals.push(extra?.signal); return Promise.resolve(WITHDRAWN); } }, worker);
    await seed.card({ tool: 'browser', input: {}, what: 'send', blastRadius: 'the page', reversible: false });
    await seed.question('which plan?');
    worker.close('the worker ended its turn');
    expect([...signals, seed.signal].map((signal) => signal?.aborted)).toEqual([true, true, true]);
  });

  it('gives a goal the user’s answer to its question, and none where nobody gave one', async () => {
    const said = (answer: string): Promise<string> => handsSeed({ ...toolCtx(), ask: () => Promise.resolve(answer) }).question('which plan?');
    expect(await Promise.all(['the small one', NO_CLIENT, UNASKED, WITHDRAWN].map(said))).toEqual(['the small one', '', '', '']);
  });

  it('keeps what a goal learned on the person’s turn as no line of theirs, new or said before, and their next turn does not read it', async () => {
    const base = toolCtx(), site = 'https://shop.example/', first = 'orders close at noon', again = 'orders open at nine';
    const typed = { ...base, store: keptHere(base.store), goalStore: base.store, curator: forOwner(base.curator, base.store) };
    handsSeed(base).learn?.(site, again);
    for (const fact of [first, again]) handsSeed(typed).learn?.(site, fact);
    const rows = base.store.byKind('project');
    expect(rows.ok ? rows.value.map((m) => [m.text, m.owner]).sort() : []).toEqual([[`shop.example: ${first}`, undefined], [`shop.example: ${again}`, undefined]]);
    expect((await remember.invoke({ text: 'orders ship on friday', kind: 'project' }, typed)).ok).toBe(true);
    const read = async (ctx: typeof base): Promise<readonly boolean[]> => {
      const found = JSON.stringify(await recall.invoke({ query: 'orders' }, ctx)), listed = compileMemory(ctx.store, ctx.repo).card;
      return ['orders ship on friday', first, again].flatMap((words) => [found.includes(words), listed.includes(words)]);
    };
    expect(await read(typed)).toEqual([true, true, false, false, false, false]);
    // A goal of theirs is planned on both all the same.
    expect([...handsSeed(typed).memory(site)].sort()).toEqual([`shop.example: ${first}`, `shop.example: ${again}`]);
    expect((await read(base)).filter((_, i) => i % 2 === 0)).toEqual([true, true, true]);
  });

  it('says why a goal has no hands and the way out, and that a browser from the shell crashes', async () => {
    const base = toolCtx();
    const bare = await browser.invoke({ do: 'click the switch', url: 'http://127.0.0.1:8765/' }, { ...base, repo: '' });
    expect(bare).toEqual(err(noHands('')));
    expect(noHands('')).toMatch(/not a git repo.*git init.*read still works.*crashes/);
    expect(await device.invoke({ do: 'open the app', app: 'dev.example.app' }, { ...base, repo: 'acme' })).toEqual(err(noHands('acme')));
    expect(noHands('acme')).not.toMatch(/git/);
  });
});
