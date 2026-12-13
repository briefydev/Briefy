// The daemon's browser (tasks 2026-09-17 row 2): a page a worker drives from inside its jail, on the hosts its task
// was granted and no other. The session tests run the real headless shell where `briefy setup browser` put one.
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { ownCallsInWorkers, type OwnCallsWord } from '../core/config.js';
import { briefLine, compileIntent, type Mode } from '../core/intent.js';
import { createFlows } from '../drive/flows.js';
import { machineGate } from '../harness/gate-fixture.js';
import { fakeSession, servePage, tempDir } from './fixture.js';
import { browserInstalled, installerOf, openBrowserSession } from './browser.js';
import { NO_BROWSER, runBrowserAction } from './browser-tool.js';
import { allowFor, createBrowsers } from './browsers.js';
import { err, ok } from '../core/result.js';
import { onHost } from './jail-fixture.js';
import * as browserGoals from '../browser/goals.js';
import { GOAL_SPECS } from './goal-tools.js';
import { runBrowserTool } from './browser-tool.js';
import { NO_CLOCK } from '../drive/clock.js';
import { browseChecksOn, browsersOn } from '../harness/browsers.js';
import type { Effort } from '../harness/effort.js';
import { bootHarness, savedConfig } from '../harness/fixture.js';
import * as pageLooking from '../harness/page-look.js';
import { answerAsk } from './browser-asks.js';
import { landed, screenshotOf } from '../browser/read.js';

const PAGE = '<html><head><title>Hello</title></head><body><h1 id="h">hi</h1><button id="b" onclick="document.getElementById(\'h\').textContent=\'clicked\'">go</button><input id="i"><ul><li class="todo"><span>walk the dog</span><button class="delete" aria-label="Delete &quot;walk the dog&quot;">×</button></li></ul><button class="icon-trash" data-testid="remove-all"><svg></svg></button><script>console.log("page says hi"); fetch("https://evil.example.com/x").catch(() => {});</script></body></html>';

/** An installed browser with no permits or screenshot directory needed by its scripted session. */
const installedBrowser = { lifts: () => [], shotsFor: () => '', installed: () => Promise.resolve(true) };

const ALLOWS = { onPermission: () => Promise.resolve('allow' as const), onAsk: () => Promise.resolve('') };
/** The daemon's own browsers over a fresh harness, at one effort. */
const hostedAt = (h: ReturnType<typeof bootHarness>, effort: Effort): ReturnType<typeof browsersOn> =>
  browsersOn({ ...h, config: savedConfig({}).config, once: () => Promise.resolve(err('no model')), rungs: () => [], effort: () => effort }, () => 'auto-edits');

// The mode is the filer's word: no opening words move a writer to reading, and a task filed to investigate keeps its page.
it('hands no page at low effort to an implement task, whatever its opening words, and keeps one for a filed investigation', () => {
  const h = bootHarness();
  const held = (effort: Effort, line: string, mode?: Mode): boolean => {
    const intent = compileIntent(line, mode);
    const task = h.store.addTask(briefLine(intent), intent.mode);
    if (!task.ok) throw task.error;
    return hostedAt(h, effort).accessFor(() => task.value, ALLOWS).device() !== null;
  };
  const unnamed = ['One task. Investigate only, read and report: the queue', 'One task.\nInvestigate only, read and report', 'One task, investigate only, no edits'];
  for (const line of unnamed) {
    expect(compileIntent(line).mode, line).toBe('implement');
    // An implement task holds a page as its goals ask for one (`browsers.ts holds`): none at low effort, unless its words ask for a page.
    expect([held('low', line), held('high', line)], line).toEqual([false, true]);
  }
  expect(held('low', 'Investigate only, read and report: the queue', 'investigate')).toBe(true);
  h.store.close();
});

it('reads only the owning task when checking a browser permission', () => {
  const h = bootHarness();
  const task = h.store.addTask('Read a page', 'browse');
  if (!task.ok) throw task.error;
  const browsers = hostedAt(h, 'high');
  const all = vi.spyOn(h.store, 'tasks');
  const one = vi.spyOn(h.store, 'task');
  const access = browsers.accessFor(() => task.value, ALLOWS);
  expect(access.gate()?.line).toBe('Read a page');
  expect(one).toHaveBeenCalledExactlyOnceWith(task.value);
  expect(all).not.toHaveBeenCalled();
  h.store.close();
});

describe('the browser installer', () => {
  it('is found in the checkout, whatever paths the package exports (playwright-core 1.63 named no cli.js)', () => {
    expect(existsSync(installerOf(process.cwd()))).toBe(true);
  });
});

describe('the hosts a task may reach from its page', () => {
  it('is loopback, what the brief names, and what a permit of the owner’s names — and nothing else', () => {
    const allow = allowFor('read the cart page on https://shop.example.com/cart and report', () => [{ kind: 'permit', names: ['api.stripe.com'] }]);
    expect(allow('localhost')).toBe(true);
    expect(allow('127.0.0.1')).toBe(true);
    expect(allow('shop.example.com')).toBe(true);
    expect(allow('api.stripe.com')).toBe(true);
    expect(allow('evil.example.com')).toBe(false);
  });
});

describe('one browser per task, held by the pool', () => {
  it('binds a PR card only with the switch on, keeps its scope and revokes its tools and pending decisions on release', async () => {
    let own = false;
    const { session, closed } = fakeSession();
    const open = vi.fn((options: Parameters<typeof openBrowserSession>[0]) => {
      expect(options.allow('review.example')).toBe(true);
      expect(options.allow('localhost')).toBe(true);
      expect(options.allow('unasked.example')).toBe(false);
      return Promise.resolve(ok(session));
    });
    const supporting = vi.fn(() => Promise.resolve(ok('legacy')));
    const browsers = createBrowsers({
      ...installedBrowser, open,
      taskOf: (id) => id === '7' ? { brief: 'a real task', mode: 'implement' } : null,
      seed: { once: supporting, cheap: supporting, zoom: null, ownCalls: () => own, profile: () => 'manual', memory: () => [], flows: createFlows(), looks: null, sites: null, workflows: null, spent: () => 0, log: () => undefined },
    });
    const access = browsers.accessFor(() => 'pr-7', { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') });
    try {
      expect(browsers.bind?.('pr-7', 'inspect https://review.example')).toEqual(err('cannot bind a PR film without own calls in workers on'));
      expect(await access.session()).toBeNull();
      own = true;
      expect(browsers.bind?.('7', 'replace the task')).toEqual(err('this card already holds browser work; no second film ran'));
      expect(browsers.bind?.('pr-7', 'inspect https://review.example')).toEqual(ok(undefined));
      expect(browsers.bind?.('pr-7', 'replace the PR')).toEqual(err('this card already holds browser work; no second film ran'));
      expect(await runBrowserAction(access, { action: 'open', url: 'https://review.example' })).toBe('opened');
      const worker = access.worker?.();
      if (worker === undefined || worker === null) throw new Error('PR tools have no worker');
      expect(await worker.run(async () => {
        const answer = await worker.once('read this PR page', 1);
        return answer.ok ? answer.value : answer.error;
      })).toContain('read this PR page');
      await browsers.close('pr-7');
      expect((await worker.answer('1', 'late answer')).isError).toBe(true);
      expect(access.goals()).toBeNull();
      expect(await access.session()).toBeNull();
      expect(closed).toEqual(['x']);
      expect(open).toHaveBeenCalledTimes(1);
      expect(supporting).toHaveBeenCalledTimes(0);
      expect(browsers.bind?.('pr-8', 'another PR')).toEqual(ok(undefined));
      await browsers.closeAll();
      expect(browsers.accessFor(() => 'pr-8', { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') }).worker?.()).toBeNull();
    } finally { await browsers.closeAll(); }
  });

  it('routes paired screenshots by the worker’s current task and releases paired-only pages with its lease', async () => {
    const capture = vi.fn(() => Promise.resolve(ok({ mediaType: 'image/jpeg' as const, data: 'cGFnZQ==' })));
    const open = vi.fn(() => Promise.resolve(ok(fakeSession().session)));
    const once = vi.fn(() => Promise.resolve(ok('unused')));
    const browsers = createBrowsers({
      ...installedBrowser, open, taskOf: () => ({ brief: 'inspect the page', mode: 'browse' }),
      seed: { once, cheap: once, zoom: null, ownCalls: () => true, profile: () => 'full-auto', memory: () => [], flows: createFlows(), looks: null, sites: null, workflows: null, spent: () => 0, log: () => undefined },
    });
    let taskId: string | null = 'paired';
    const access = browsers.accessFor(() => taskId, { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') });
    const shot = { action: 'screenshot', target: 'paired' } as const;
    try {
      landed('task paired', 'https://app.example/', capture);
      expect(await runBrowserTool(access, shot)).toEqual({ content: [{ type: 'text', text: 'Current paired-browser page for this task' }, { type: 'image', mimeType: 'image/jpeg', data: 'cGFnZQ==' }] });
      taskId = 'other';
      expect((await runBrowserTool(access, shot)).isError).toBe(true);
      taskId = null;
      expect((await runBrowserTool(access, shot)).content).toEqual([{ type: 'text', text: 'this worker holds no task with a paired browser' }]);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledTimes(0);
      expect(once).toHaveBeenCalledTimes(0);
    } finally { await browsers.closeAll(); }
    expect((await screenshotOf('task paired')).ok).toBe(false);
  });

  it('wires the live switch to the task’s own planner and validator continuations, retaining the off calls', async () => {
    let own = false;
    const supporting = vi.fn(() => Promise.resolve(ok('legacy')));
    const factory = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => {
      const doGoal = async (): ReturnType<browserGoals.Goals['do']> => {
        const plan = await seed.once('plan the page', 1);
        const check = await seed.cheap('check the page', 1);
        return ok({ done: plan.ok && check.ok, line: check.ok ? check.value : check.error, findings: [], cost: { usd: 0, turns: 2 }, thoughtMs: 0, ...NO_CLOCK, why: '' });
      };
      return { do: doGoal, check: doGoal, read: () => Promise.reject(new Error('not a read')) };
    });
    const browsers = createBrowsers({
      ...installedBrowser,
      taskOf: () => ({ brief: 'inspect https://app.example', mode: 'browse' }),
      seed: { once: supporting, cheap: supporting, zoom: null, ownCalls: () => own, profile: () => 'full-auto', memory: () => [], flows: createFlows(), looks: null, sites: null, workflows: null, spent: () => 0, log: () => undefined },
    });
    try {
      const access = browsers.accessFor(() => '7', { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') });
      const tool = GOAL_SPECS.find((g) => g.name === 'browser_do');
      expect(await tool?.run(access, { goal: 'inspect' })).toBe('legacy');
      expect(supporting).toHaveBeenCalledTimes(2);
      own = true;
      expect(await tool?.run(access, { goal: 'inspect' })).toContain('plan the page');
      // A folder setting changed while the worker was reading the first request must not strand its drive.
      own = false;
      const pending = await answerAsk(access, { hands: 'browser', kind: 'act', text: '{"action":"pending"}' });
      expect(pending).toContain('plan the page');
      const checking = await answerAsk(access, { hands: 'browser', kind: 'act', text: '{"action":"answer","decision":"1","text":"plan"}' });
      expect(checking).toContain('check the page');
      expect((await runBrowserTool(access, { action: 'answer', decision: '2', text: 'checked by this worker' })).content).toEqual([{ type: 'text', text: 'checked by this worker' }]);
      expect(supporting).toHaveBeenCalledTimes(2);
      expect(await answerAsk(access, { hands: 'browser', kind: 'act', text: '{"action":"open","url":"https://app.example"}' })).toContain('browser act needs own calls in workers on');
      expect(await tool?.run(access, { goal: 'inspect' })).toBe('legacy');
      expect(supporting).toHaveBeenCalledTimes(4);
      // A page task: there is a page to look at (`browsers.ts looksAt`), and the look itself is stood in below.
      vi.spyOn(pageLooking, 'pageToLook').mockReturnValue(true);
      const looking = vi.spyOn(pageLooking, 'pageLook').mockImplementation(async (p) => {
        const done = await p.goals?.do(p.brief);
        return done?.ok === true ? [{ name: 'page', ok: done.value.done, evidence: done.value.line }] : [];
      });
      try {
        const checks = browseChecksOn(browsers, () => ({ onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') }), '.', () => 'full-auto');
        const turn = vi.fn(async (input: string) => {
          expect(input).toContain('same session');
          const pending = await runBrowserTool(access, { action: 'pending' });
          expect(pending.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')).toContain('plan the page');
          const checking = await runBrowserTool(access, { action: 'answer', decision: '3', text: 'plan' });
          expect(checking.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')).toContain('check the page');
          expect((await runBrowserTool(access, { action: 'answer', decision: '4', text: 'checked by the leased worker' })).content).toEqual([{ type: 'text', text: 'The drive finished; return to the task.' }]);
          return ok(undefined);
        });
        const withoutTurn = { taskId: '7', port: 0, brief: 'inspect', cwd: '.', mode: 'implement' as const };
        const request = { ...withoutTurn, drive: ok(turn) };
        expect(await checks(request)).toEqual([{ name: 'page', ok: true, evidence: 'legacy' }]);
        expect(supporting).toHaveBeenCalledTimes(6);
        expect(turn).toHaveBeenCalledTimes(0);
        own = true;
        expect(await checks(request)).toEqual([{ name: 'page', ok: true, evidence: 'checked by the leased worker' }]);
        expect(supporting).toHaveBeenCalledTimes(6);
        expect(turn).toHaveBeenCalledTimes(1);
        expect(await checks({ ...request, drive: err('this CLI cannot receive screenshots') })).toEqual([{ name: 'browser/device', ok: false, evidence: 'this CLI cannot receive screenshots; no drive ran' }]);
        expect(await checks(withoutTurn)).toEqual([{ name: 'browser/device', ok: false, evidence: 'this task has no worker turn for browser/device checking; no drive ran' }]);
        const withoutWorker = vi.spyOn(browsers, 'accessFor').mockReturnValue({ ...access, worker: () => null });
        try {
          expect(await checks(request)).toEqual([{ name: 'browser/device', ok: false, evidence: 'this worker cannot receive drive continuations; no drive ran' }]);
        } finally { withoutWorker.mockRestore(); }
        expect(looking).toHaveBeenCalledTimes(2);
        looking.mockResolvedValueOnce([]);
        expect(await checks(request)).toEqual([]);
        expect(turn).toHaveBeenCalledTimes(1);
        own = false;
        expect(await checks(request)).toEqual([{ name: 'page', ok: true, evidence: 'legacy' }]);
        expect(supporting).toHaveBeenCalledTimes(8);
        own = true;
        const failedTurn = vi.fn(() => Promise.resolve(err('the worker turn failed')));
        expect(await checks({ ...request, drive: ok(failedTurn) })).toEqual([{ name: 'browser/device', ok: false, evidence: 'the worker turn failed' }]);
        expect(failedTurn).toHaveBeenCalledTimes(1);
        expect(looking).toHaveBeenCalledTimes(5);
        expect(supporting).toHaveBeenCalledTimes(8);
        // Nothing to look at, no page here (2026-11-17): with own calls on, no drive is asked for and nothing fails.
        // It was a failed check, so every full-auto build on a worker that takes no drive turn ended failed.
        vi.mocked(pageLooking.pageToLook).mockReturnValueOnce(false);
        looking.mockResolvedValueOnce([]);
        expect(await checks(withoutTurn)).toEqual([]);
      } finally { looking.mockRestore(); }
    } finally { factory.mockRestore(); await browsers.closeAll(); }
  });

  it('opens on the first act for a mode that holds one, refuses a review and a task it does not know, and closes with the task', async () => {
    const bus = createBus();
    const { session, closed } = fakeSession();
    let opened = 0;
    const browsers = createBrowsers({
      ...installedBrowser,
      bus,
      taskOf: (id) => (id === '7' ? { brief: 'check the page', mode: 'implement' } : id === '8' ? { brief: 'judge it', mode: 'review' } : null),
      open: () => { opened += 1; return Promise.resolve(ok(session)); },
    });
    expect(await browsers.forTask('8')).toBeNull();
    expect(await browsers.forTask('9')).toBeNull();
    const channels = { onPermission: () => Promise.resolve('allow' as const), onAsk: () => Promise.resolve('') };
    const access = browsers.accessFor(() => '7', channels);
    // No seed on this pool: the goals (T5) are null, and the tool says what a task with none is told.
    expect(access.goals()).toBeNull();
    expect(await runBrowserAction(access, { action: 'open', url: 'http://localhost:3000' })).toBe('opened');
    expect(await runBrowserAction(access, { action: 'console' })).toBe('nothing on the console yet');
    expect(opened).toBe(1);
    bus.emit({ type: 'task.done', taskId: '7', summary: 's', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
    await new Promise((r) => setImmediate(r));
    expect(closed).toEqual(['x']);
    expect(await runBrowserAction(browsers.accessFor(() => null, channels), { action: 'text' })).toBe(NO_BROWSER);
  });

  it('offers nothing on a machine with no browser installed', async () => {
    const browsers = createBrowsers({ taskOf: () => ({ brief: 'x', mode: 'browse' }), lifts: () => [], shotsFor: () => '', installed: () => Promise.resolve(false) });
    expect(await browsers.offered()).toBe(false);
    expect(await browsers.forTask('1')).toBeNull();
  });

  it.each((['manual', 'full-auto'] as const).flatMap((profile) => ['Delete repository', 'Submit application'].map((control) => ({ profile, control }))))('reads the folder switch for $control through the real $profile gate, then restores the off path', async ({ profile, control }) => {
    const repo = '/repo';
    let word: OwnCallsWord = 'off';
    const once = vi.fn(() => Promise.resolve(ok('{"outcome":"the repository is deleted","serves":true}')));
    const machine = machineGate(profile, 'no');
    const { session, pressed } = fakeSession({ where: 'https://github.com/x/y/settings', controls: { '#del': `button "${control}"` } });
    const browsers = createBrowsers({
      ...installedBrowser,
      taskOf: () => ({ brief: 'delete the repository at https://github.com/x/y', mode: 'browse' }),
      open: () => Promise.resolve(ok(session)),
      seed: { once, cheap: once, zoom: null, ownCalls: () => ownCallsInWorkers({ ownCalls: { [repo]: word } }, repo), profile: () => profile, memory: () => [], flows: createFlows(), looks: null, sites: null, workflows: null, spent: () => 0, log: () => undefined },
    });
    const access = browsers.accessFor(() => '7', { onPermission: (req) => machine.ask(repo, { workerId: 'w', taskId: '7', mode: 'browse' }, req), onAsk: () => Promise.resolve('') });
    const click = (): Promise<string> => runBrowserAction(access, { action: 'click', selector: '#del' });
    const models = control === 'Delete repository' ? 1 : 0;
    const looked = `${models === 1 ? 'looked ahead: the repository is deleted\n' : ''}Todos — https://github.com/x/y/settings`;
    expect(await click()).toBe(looked);
    expect(once).toHaveBeenCalledTimes(models);
    word = 'on';
    const refused = await click();
    expect(refused).toContain(`irreversible action needs your decision: not done — ${profile === 'full-auto' ? 'parked because: outward' : 'denied by the user'}`);
    expect(once).toHaveBeenCalledTimes(models);
    expect(pressed).toEqual(['#del']);
    expect(machine.cards().map((c) => c.what)).toEqual(profile === 'full-auto' ? [] : [`click button "${control}" at https://github.com — irreversible action needs your decision`]);
    word = 'off';
    expect(await click()).toBe(looked);
    expect(once).toHaveBeenCalledTimes(models * 2);
    expect(pressed).toEqual(['#del', '#del']);
  });

});

describe.skipIf(!(await browserInstalled()).ok)('the real headless shell, on a page of its own', () => {
  let served: Awaited<ReturnType<typeof servePage>>;
  let shots = '';
  beforeAll(async () => {
    served = await servePage(PAGE);
    shots = await tempDir();
  });
  afterAll(() => {
    served.server.close();
  });

  onHost('fills a real form from its observed controls and submits the selected label once', async () => {
    const form = await servePage(`<label for="name">Name</label><input id="name">
      <label for="size">Choice</label><select id="size"><option>One</option><option value="2">Two</option></select>
      <button onclick="document.querySelector('output').textContent += 'Saved:' + document.querySelector('select').value + ';'">Submit</button><output></output>`);
    const opened = await openBrowserSession({ allow: () => false, lift: () => '', shots });
    if (!opened.ok) throw new Error(opened.error);
    try {
      const access = { session: () => Promise.resolve(opened), gate: () => null, goals: () => null, device: () => null };
      const receipt = await runBrowserTool(access, { action: 'open', url: form.url, readAfter: true });
      const page = receipt.content[0]?.type === 'text' ? receipt.content[0].text : '';
      const choices = ['role=textbox[name="Name"s]', 'role=combobox[name="Choice"s]', 'role=button[name="Submit"s]'] as const;
      for (const selector of choices) expect(page).toContain(selector);
      expect(page).toContain('Two');
      const result = await runBrowserTool(access, { action: 'type', selector: choices[0], text: 'Atlas', then: [{ action: 'select', selector: choices[1], text: 'Two' }, { action: 'click', selector: choices[2] }] });
      expect(result.isError).toBeUndefined();
      const reply = result.content[0]?.type === 'text' ? result.content[0].text : '';
      expect(reply).toContain('3 steps completed');
      expect(reply.match(/Saved:2;/gu)).toHaveLength(1);
    } finally {
      await opened.value.close();
      form.server.close();
    }
  });

  onHost('opens, reads, clicks, types, screenshots, logs the console, and refuses the host the page reached for', async () => {
    const opened = await openBrowserSession({ allow: () => false, lift: (host) => `“${host} is fine” lets a page reach it`, shots });
    if (!opened.ok) throw new Error(opened.error);
    const s = opened.value;
    expect(await s.open(served.url)).toEqual(ok(`Hello — ${served.url}`));
    const text = await s.text();
    expect(text.ok && text.value).toContain('hi');
    expect(await s.click('#b')).toEqual(ok(`Hello — ${served.url}`));
    expect((await s.text()).ok && (await s.text())).toMatchObject({ ok: true });
    expect(await s.type('#i', 'typed')).toEqual(ok(`Hello — ${served.url}`));
    const shot = await s.screenshot();
    expect(shot.ok && shot.value.endsWith('shot-1.png')).toBe(true);
    expect(await readdir(shots)).toEqual(['shot-1.png']);
    await new Promise((r) => setTimeout(r, 200));
    expect(s.console().map((l) => l.text)).toContain('log: page says hi');
    expect(s.network().some((l) => l.text.startsWith('refused GET https://evil.example.com/x — “evil.example.com is fine”'))).toBe(true);
    expect(await s.open('https://evil.example.com/')).toEqual({ ok: false, error: 'evil.example.com is not a host this task may reach — “evil.example.com is fine” lets a page reach it' });
    expect(await s.open('not a url')).toEqual({ ok: false, error: 'not a URL: not a url' });
    // Where the page is, and a control by its own words — the browser's accessible name, never the selector (task
    // #81): the selector is what the worker typed; "Delete "walk the dog"" is what the page says.
    expect(s.at()).toBe(served.url);
    const del = await s.control('li.todo button.delete');
    expect(del.ok && del.value).toBe('button "Delete \\"walk the dog\\"": ×');
    expect(await s.control('#b')).toEqual(ok('button "go"'));
    // A nameless icon is named by the look script's code name (T6 row 2): its test id.
    const icon = await s.control('.icon-trash');
    expect(icon.ok && icon.value).toMatch(/^button "remove all"$/iu);
    expect((await s.control('#nothing-here')).ok).toBe(false);
    await s.close();
  });
});
