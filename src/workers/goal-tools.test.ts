import { NO_CLOCK } from '../drive/clock.js';
import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import type { Goals } from '../browser/goals.js';
import { UNANSWERED_CALL, type Decision } from './adapter.js';
import type { BrowserAccess } from './browser-tool.js';
import { GOAL_SPECS, goalInputOf, runGoalTool } from './goal-tools.js';
import { jailFor } from './jail.js';
import { RAW_TOOLS } from './raw-tools.js';
import { workerDrive } from '../drive/worker.js';
import { goalToolReply, runBrowserTool } from './browser-tool.js';
import { createBrowsers } from './browsers.js';
import * as browserGoals from '../browser/goals.js';
import { browserAccessFixture, goalMethodsFixture, goalResultFixture, seedOn } from './browser-fixture.js';

const inspecting = (): ReturnType<typeof createBrowsers> => createBrowsers({ taskOf: () => ({ brief: 'inspect the page', mode: 'browse' }), shotsFor: () => '', seed: seedOn() });

describe('goal tools', () => {
  it.each(['browser_do', 'browser_check', 'device_do', 'device_check'])('hands %s to the same worker and refuses a missing continuation before running a goal', async (name) => {
    const worker = workerDrive();
    const drive = vi.fn(async (): ReturnType<Goals['do']> => {
      const seen = await worker.once('check the screen in your own turn', 1);
      return goalResultFixture(seen);
    });
    const access = browserAccessFixture({
      goals: () => goalMethodsFixture(drive),
      device: () => goalMethodsFixture(drive),
      gate: () => ({ card: () => Promise.resolve(null), line: 'check the screen' }),
      worker: () => worker,
    });
    const tool = GOAL_SPECS.find((g) => g.name === name);
    const request = new AbortController();
    const first = goalToolReply(await tool?.run(access, { goal: 'goal', claim: 'claim' }, request.signal) ?? '');
    request.abort(); // A completed MCP request closes its socket while this drive awaits the next answer.
    expect(worker.signal().aborted).toBe(false);
    const busy = new AbortController();
    const refused = tool?.run(access, { goal: 'another goal' }, busy.signal);
    busy.abort();
    expect(goalToolReply(await refused ?? '').isError).toBe(true);
    expect(worker.signal().aborted).toBe(false);
    expect(first.workerDrive).toBe(true);
    expect(first.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')).toContain('check the screen in your own turn');
    const reply = await runBrowserTool(access, { action: 'answer', decision: '1', text: 'the screen holds' });
    expect(reply.content).toEqual([{ type: 'text', text: 'the screen holds' }]);
    expect(drive).toHaveBeenCalledTimes(1);
    expect(await tool?.run({ ...access, worker: () => null }, { goal: 'goal', claim: 'claim' })).toBe('cannot drive in this worker session: its tool continuation is unavailable; no drive ran');
    const raw = RAW_TOOLS.find((t) => t.spec.name === name);
    expect(await raw?.handler({ goal: 'goal', claim: 'claim' }, { cwd: '/', port: 0, terminal: undefined, browser: access, jail: jailFor({ backend: 'off', worktree: '/nowhere', writable: [], net: 'none', home: '/nowhere', denied: [], guarded: [], vendor: [] }) })).toEqual({ ok: false, error: 'cannot drive in this raw worker: its tool loop cannot receive screenshots and answer browser continuations; use a worker CLI with those tools. No drive ran.' });
    expect(drive).toHaveBeenCalledTimes(1);
  });

  it('cancels a waiting continuation and its permission card, then starts a fresh drive', async () => {
    const opened = Promise.withResolvers<undefined>();
    const releaseOld = Promise.withResolvers<undefined>();
    const oldFinished = Promise.withResolvers<undefined>();
    const signals: AbortSignal[] = [];
    const acts: string[] = [];
    const factory = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => {
      if (seed.signal === undefined) throw new Error('the goal has no drive signal');
      const signal = seed.signal;
      signals.push(signal);
      const drive = async (): ReturnType<Goals['do']> => {
        const answer = await seed.once('plan this page', 1);
        if (!answer.ok) return answer;
        const said = await seed.card({ tool: 'browser', input: {}, what: 'send', blastRadius: 'the page', reversible: false });
        if (said !== 'allowed' || signal.aborted) {
          await releaseOld.promise;
          expect((await seed.once('obsolete late decision', 1)).ok).toBe(false);
          oldFinished.resolve(undefined);
          return err('stopped');
        }
        acts.push(answer.value);
        return ok({ done: true, line: 'done', findings: [], cost: { usd: 0, turns: 1 }, thoughtMs: 0, ...NO_CLOCK, why: '' });
      };
      return { do: drive, check: drive, read: () => Promise.reject(new Error('not a read')) };
    });
    let permit = false;
    const browsers = inspecting();
    const access = browsers.accessFor(() => 'cancel-goal', {
      onPermission: async (_req, signal) => {
        if (permit) return 'allow';
        expect(signal).toBe(signals[0]);
        opened.resolve(undefined);
        await new Promise<undefined>((resolve) => { signal?.addEventListener('abort', () => { resolve(undefined); }, { once: true }); });
        return 'deny';
      },
      onAsk: () => Promise.resolve(''),
    });
    const tool = GOAL_SPECS.find((g) => g.name === 'browser_do');
    if (tool === undefined) throw new Error('browser_do is missing');
    try {
      const preCancelled = new AbortController();
      preCancelled.abort();
      expect((await runGoalTool(tool, access, { goal: 'send' }, preCancelled.signal)).isError).toBe(true);
      expect(factory).toHaveBeenCalledTimes(0);
      const handoff = new AbortController();
      expect((await runGoalTool(tool, access, { goal: 'send' }, handoff.signal)).workerDrive).toBe(true);
      handoff.abort();
      expect(signals[0]?.aborted).toBe(false);
      const answer = new AbortController();
      const waiting = runBrowserTool(access, { action: 'answer', decision: '1', text: 'send' }, answer.signal);
      await opened.promise;
      answer.abort();
      expect((await waiting).isError).toBe(true);
      expect(signals[0]?.aborted).toBe(true);
      expect(acts).toEqual([]);
      permit = true;
      expect((await runGoalTool(tool, access, { goal: 'send again' })).workerDrive).toBe(true);
      expect(signals[1]).not.toBe(signals[0]);
      expect(signals[1]?.aborted).toBe(false);
      releaseOld.resolve(undefined);
      await oldFinished.promise;
      expect((await runBrowserTool(access, { action: 'answer', decision: '2', text: 'send again' })).content).toEqual([{ type: 'text', text: 'done' }]);
      expect(acts).toEqual(['send again']);
      expect(factory).toHaveBeenCalledTimes(2);
    } finally { releaseOld.resolve(undefined); await browsers.closeAll(); factory.mockRestore(); }
  });

  it('tell a card nobody answered from one the person refused', async () => {
    const seeds: Parameters<typeof browserGoals.goalsFor>[0][] = [];
    const factory = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => { seeds.push(seed); return goalMethodsFixture(vi.fn()); });
    const browsers = inspecting();
    const answers: Decision[] = ['allow', 'deny', { deny: 'not that one' }, { refused: UNANSWERED_CALL }];
    try {
      browsers.accessFor(() => '1', { onPermission: () => Promise.resolve(answers.shift() ?? 'deny'), onAsk: () => Promise.resolve('') }).goals();
      const press = { tool: 'browser', input: {}, what: 'send', blastRadius: 'the page', reversible: false };
      const said: unknown[] = [];
      while (answers.length > 0) said.push(await seeds[0]?.card(press));
      expect(said).toEqual(['allowed', 'refused', 'refused', 'unanswered']);
    } finally { await browsers.closeAll(); factory.mockRestore(); }
  });

  it('are six — three for the paired Chrome, three for the phone — on the raw list too, each a card for a goal and none for a read', () => {
    expect(GOAL_SPECS.map((g) => g.name)).toEqual(['browser_do', 'browser_check', 'browser_read', 'device_do', 'device_check', 'device_read']);
    expect(RAW_TOOLS.map((t) => t.spec.name)).toEqual(['read_file', 'write_file', 'edit_file', 'list_files', 'bash', 'browser_do', 'browser_check', 'browser_read', 'device_do', 'device_check', 'device_read']);
    const [doTool, check, read, phoneDo, phoneCheck, phoneRead] = GOAL_SPECS;
    expect(doTool?.permission({ goal: 'pay the invoice' })).toEqual({ tool: 'browser_do', input: { goal: 'pay the invoice' }, what: 'browser do: pay the invoice', blastRadius: 'the page in your own Chrome', reversible: false });
    expect(check?.permission({ claim: 'it lists three plans' })?.what).toBe('browser check: it lists three plans');
    expect(read?.permission({ url: 'http://x/' })).toBeNull();
    expect(phoneDo?.permission({ goal: 'add a row', app: 'dev.x' })).toEqual({ tool: 'device_do', input: { goal: 'add a row', app: 'dev.x' }, what: 'device do: add a row', blastRadius: 'the app on your phone simulator', reversible: false });
    expect(phoneCheck?.permission({ claim: 'three rows' })?.what).toBe('device check: three rows');
    expect(phoneRead?.permission({})).toBeNull();
  });

  it('read the strings of an input and nothing else', () => {
    expect(goalInputOf({ goal: 'g', url: 'u', extra: 1 })).toEqual({ goal: 'g', claim: undefined, url: 'u', app: undefined, show: false });
    expect(goalInputOf('nope')).toEqual({ goal: undefined, claim: undefined, url: undefined, app: undefined, show: false });
    expect(goalInputOf({ claim: 7, app: 'dev.x', show: 'yes' })).toEqual({ goal: undefined, claim: undefined, url: undefined, app: 'dev.x', show: false });
    // The person asked to be shown (2026-09-24): only a real true brings the window to the front.
    expect(goalInputOf({ goal: 'g', show: true }).show).toBe(true);
    // A goal that only reads is held to it, so only a real true says so.
    expect([goalInputOf({ goal: 'g', reads: true }).reads, goalInputOf({ goal: 'g', reads: 'yes' }).reads]).toEqual([true, undefined]);
  });

  it.each([['browser_do', 'done'], ['browser_check', 'holds']])('%s hands the worker the screen’s words where the goal ended, as the chat gets them', async (name, line) => {
    const outcome: Awaited<ReturnType<Goals['do']>> = ok({ done: true, line, findings: [{ check: 'expect text Free', ok: true }], cost: { usd: 0, turns: 1 }, thoughtMs: 1, ...NO_CLOCK, why: '', said: ['Plans', 'Free | $0'], at: 'http://x/plans', pictures: ['/d/1.jpg'], note: 'two plans' });
    const access = browserAccessFixture({ goals: () => goalMethodsFixture(() => Promise.resolve(outcome)) });
    const spec = GOAL_SPECS.find((g) => g.name === name);
    expect(await spec?.run(access, { goal: 'read the plans', claim: 'lists plans' })).toBe(`${line}\nended at http://x/plans\npicture: /d/1.jpg\nnote: two plans\n- ok: expect text Free\nthe screen said:\nPlans\nFree | $0`);
  });

  it('browser_read says an older extension sent no links, under the page’s words', async () => {
    const read: Goals['read'] = (url) => Promise.resolve(ok({ url, title: 'Plans', settled: true, lines: ['Free'], from: 1, total: 1, unlinked: 'no links sent' }));
    const access = browserAccessFixture({ goals: () => ({ ...goalMethodsFixture(() => Promise.reject(new Error('no goal here'))), read }) });
    expect(await GOAL_SPECS.find((g) => g.name === 'browser_read')?.run(access, goalInputOf({ url: 'http://x/plans' }))).toBe('Plans\nFree\nlinks: no links sent');
  });

  it('answer a page’s part saying where the next starts, from the line asked, and a raw worker with no browser is told what a task with none is told', async () => {
    const said = (line: string): ReturnType<Goals['do']> => Promise.resolve(ok({ done: true, line, findings: [], cost: { usd: 0, turns: 1 }, thoughtMs: 1, ...NO_CLOCK, why: '' }));
    const access: BrowserAccess = { goals: () => ({ do: () => said('done'), check: () => said('holds'), read: (url, from = 1) => Promise.resolve(ok({ url, title: 'Plans', settled: true, lines: ['Plan | Price', 'Free | $0'], from, total: 10, next: from + 2, links: [{ line: from + 1, text: 'Free', url: 'http://x/free' }] })) }), session: () => Promise.resolve(null), device: () => null, gate: () => null };
    const read = GOAL_SPECS.find((g) => g.name === 'browser_read');
    expect(await read?.run(access, goalInputOf({ url: 'http://x/plans', from_line: 4 }))).toBe('Plans\n[lines 4-5 of 10; more from from_line 6]\nPlan | Price\nFree | $0\nlinks:\nline 5: Free → http://x/free');
    const raw = RAW_TOOLS.find((t) => t.spec.name === 'browser_do');
    const told = await raw?.handler({ goal: 'x' }, { cwd: '/', port: 0, terminal: undefined, jail: jailFor({ backend: 'off', worktree: '/nowhere', writable: [], net: 'none', home: '/nowhere', denied: [], guarded: [], vendor: [] }) });
    expect(told?.ok && told.value).toContain('no paired Chrome');
    const phone = RAW_TOOLS.find((t) => t.spec.name === 'device_do');
    const toldPhone = await phone?.handler({ goal: 'x' }, { cwd: '/', port: 0, terminal: undefined, jail: jailFor({ backend: 'off', worktree: '/nowhere', writable: [], net: 'none', home: '/nowhere', denied: [], guarded: [], vendor: [] }) });
    expect(toldPhone?.ok && toldPhone.value).toContain('no paired Chrome');
    const screen = GOAL_SPECS.find((g) => g.name === 'device_read');
    expect(await screen?.run({ session: () => Promise.resolve(null), goals: () => null, gate: () => null, device: () => ({ do: () => Promise.reject(new Error('no')), check: () => Promise.reject(new Error('no')), read: () => Promise.resolve(ok({ app: 'Fixture', view: 'Home', lines: ['button "Add"'] })) }) }, {})).toBe('Fixture · Home\nbutton "Add"');
    expect(await screen?.run(access, {})).toContain('holds no phone');
  });
});
