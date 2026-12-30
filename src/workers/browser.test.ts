// The daemon's browser (tasks 2026-09-17 row 2): a page a worker drives from inside its jail, on the hosts its task
// was granted and no other. The session tests run the real headless shell where `briefy setup browser` put one.
import { existsSync, mkdirSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { briefLine, compileIntent, type Mode } from '../core/intent.js';
import { ALLOWS, seedOn } from './browser-fixture.js';
import { machineGate } from '../harness/gate-fixture.js';
import { fakeSession, servePage, tempDir } from './fixture.js';
import { browserInstalled, installerOf, openBrowserSession, shellIn } from './browser.js';
import { NO_BROWSER, runBrowserAction } from './browser-tool.js';
import { allowFor, createBrowsers } from './browsers.js';
import { err, ok } from '../core/result.js';
import { onHost } from './jail-fixture.js';
import { DOORS, listenDoor, listenLocal } from './env.js';
import { listenChannel } from '../browser/channel.js';
import * as browserGoals from '../browser/goals.js';
import type { GoalDeps } from '../browser/goals.js';
import type { Flow, FlowKey } from '../drive/flows.js';
import { ownWork } from '../memory/work-origin.js';
import * as deviceGoals from '../device/goals.js';
import type { Profile } from '../core/profile.js';
import { driveGoal, type DriveDeps } from '../drive/drive.js';
import type { Hands } from '../drive/hands.js';
import { GOAL_SPECS } from './goal-tools.js';
import { runBrowserTool } from './browser-tool.js';
import { NO_CLOCK } from '../drive/clock.js';
import { browseChecksOn, browsersOn } from '../harness/browsers.js';
import { bootHarness } from '../harness/fixture.js';
import * as browsing from '../harness/browse-run.js';
import { answerAsk } from './browser-asks.js';
import { BROWSER_WORDS } from '../browser/words.js';
import { landed, screenshotOf } from '../browser/read.js';
import { ORDINARY_PAGES } from '../browser/payment-fixture.js';

const PAGE = '<html><head><title>Hello</title></head><body><h1 id="h">hi</h1><button id="b" onclick="document.getElementById(\'h\').textContent=\'clicked\'">go</button><input id="i"><ul><li class="todo"><span>walk the dog</span><button class="delete" aria-label="Delete &quot;walk the dog&quot;">×</button></li></ul><button class="icon-trash" data-testid="remove-all"><svg></svg></button><script>console.log("page says hi"); fetch("https://evil.example.com/x").catch(() => {});</script></body></html>';

/** An installed browser with no screenshot directory needed by its scripted session. */
const sessionOf = async (o: Parameters<typeof openBrowserSession>[0]) => { const opened = await openBrowserSession(o); return opened.ok ? opened.value : expect.unreachable(opened.error); };
const installedBrowser = { shotsFor: () => '', installed: () => Promise.resolve(true) };

/** The daemon's own browsers over a fresh harness. */
const hosted = (h: ReturnType<typeof bootHarness>, own: readonly string[] = [], dial: { readonly at: Profile; readonly here: boolean } = { at: 'auto-edits', here: false }): ReturnType<typeof browsersOn> => browsersOn({ ...h, ownContext: (id) => own.includes(id), traced: (id) => own.includes(id), dialledHere: () => dial.here }, () => dial.at);

it('tells a browser goal of the user’s own work only what they or the repo’s files say of the site, and any other every row', () => {
  const h = bootHarness('/r'), origin = 'https://app.example.com', told: (readonly string[])[] = [];
  const seeds = vi.spyOn(browserGoals, 'goalsFor').mockImplementation(({ memory, ...seed }) => (told.push(memory(origin)), browserGoals.goalsOn({ ...seed, memory, link: () => null })));
  onTestFinished(() => { seeds.mockRestore(); h.store.close(); });
  for (const [text, owner] of [['app.example.com: ANOTHER’S', false], ['app.example.com: the user’s', true]] as const) h.store.insertMemory({ text, kind: 'rule', source: 'turn:t1', repo: '/r', ...(owner ? { owner } : {}) });
  for (const id of ['own', 'other']) h.store.ensureTask(id, 'Inspect app.example.com', 'browse');
  const browsers = hosted(h, ['own']);
  for (const id of ['own', 'other']) browsers.accessFor(() => id, ALLOWS).goals();
  expect(told.map((lines) => [...lines].sort())).toEqual([['app.example.com: the user’s'], ['app.example.com: ANOTHER’S', 'app.example.com: the user’s']]);
});

/** The flows a goal of each task runs on, by the daemon's own browsers. */
const flowsOn = (h: ReturnType<typeof bootHarness>, browsers: ReturnType<typeof browsersOn>): ((id: string) => GoalDeps['flows']) => {
  const seeds: Pick<GoalDeps, 'flows'>[] = [];
  const pages = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => (seeds.push(seed), browserGoals.goalsOn({ ...seed, link: () => null })));
  onTestFinished(() => { pages.mockRestore(); h.store.close(); });
  return (id) => {
    h.store.ensureTask(id, 'Inspect app.example.com', 'browse');
    browsers.accessFor(() => id, ALLOWS).goals();
    return seeds.at(-1)?.flows ?? expect.unreachable('no goals were made');
  };
};
const FLOW: Flow = { start: '', steps: [], prints: [], requests: [] };
const flowKey = (goal: string): FlowKey => ({ hands: 'browser', origin: 'https://app.example.com', goal });

it('keeps no flow as the user’s own where another sender’s input is arriving or the row cannot be read', () => {
  const h = bootHarness('/r'), facts = { ranAsPerson: true, mayOpen: true };
  const rows = { own: { origin: { kind: 'typed', ref: 't1', facts } }, arriving: { origin: { kind: 'typed', ref: 't1', facts: { ...facts, coming: true } } }, unread: null } as const;
  const { traced, ownContext } = ownWork({ row: (id) => new Map<string, (typeof rows)[keyof typeof rows]>(Object.entries(rows)).get(id), tasks: () => [], keep: () => true, coming: () => true, refused: () => undefined, say: () => undefined, terminal: () => undefined, filedFor: () => [], ran: () => true });
  const ids = Object.keys(rows), flowsOf = flowsOn(h, browsersOn({ ...h, traced, ownContext, dialledHere: () => false }, () => 'auto-edits'));
  // What each is told is still limited to the user's own.
  expect(ids.map(ownContext)).toEqual([true, true, true]);
  for (const id of ids) flowsOf(id).put(flowKey(id), FLOW);
  expect(ids.map((id) => [flowsOf('own'), flowsOf('unlisted')].map((flows) => flows.get(flowKey(id)) !== null))).toEqual([[true, true], [false, true], [false, true]]);
});

it('runs a page or phone goal of the user’s own work on the flows of such work alone, and keeps its flow as one while the work is still theirs', () => {
  const h = bootHarness('/r'), own = ['mine', 'later'], flowsOf = flowsOn(h, hosted(h, own));
  const [mine, later, other] = [flowsOf('mine'), flowsOf('later'), flowsOf('other')];
  const seen = (goal: string): readonly boolean[] => [mine, other].map((flows) => flows.get(flowKey(goal)) !== null);
  other.put(flowKey('add milk'), FLOW);
  mine.put(flowKey('add eggs'), FLOW);
  // Another sender speaks to the task while its goal runs.
  own.pop();
  later.put(flowKey('add tea'), FLOW);
  expect(['add milk', 'add eggs', 'add tea'].map(seen)).toEqual([[false, true], [true, true], [false, true]]);
});

/** A page that never changes, for a goal that only asks. */
const stillPage = (): Hands => ({
  where: () => 'https://app.example.com/', navigate: () => Promise.resolve(ok(true)), facts: () => [], close: () => undefined,
  look: () => Promise.resolve(ok({ kept: { tabId: 1, route: 0, routes: {}, refs: [], lines: ['button "Save" [e1]'], fingerprint: 'f' }, diff: [], text: 'Save', title: 'App', where: 'https://app.example.com/' })),
  run: (steps) => Promise.resolve(ok({ done: steps.length, error: '' })),
});
const ASKS = JSON.stringify({ steps: [{ step: 'ask', what: 'Which of the two entries?' }] });

it.each([
  { worker: 'with no sandbox, where full-auto was not set here', open: true, here: false, questions: 1 },
  { worker: 'with no sandbox, where it was', open: true, here: true, questions: 0 },
  { worker: 'in the sandbox, wherever it was set', open: undefined, here: false, questions: 0 },
] as const)('puts what a page or phone goal asks on full-auto to the user for a worker $worker: $questions', async ({ open, here, questions }) => {
  const h = bootHarness(), seeds: Omit<DriveDeps, 'open' | 'words' | 'replay' | 'sites'>[] = [], asked: string[] = [];
  const page = vi.spyOn(browserGoals, 'goalsFor').mockImplementation((seed) => (seeds.push(seed), browserGoals.goalsOn({ ...seed, link: () => null })));
  const actualPhone = deviceGoals.deviceGoalsOn, phone = vi.spyOn(deviceGoals, 'deviceGoalsOn').mockImplementation((seed) => (seeds.push(seed), actualPhone(seed)));
  onTestFinished(() => { page.mockRestore(); phone.mockRestore(); h.store.close(); });
  h.store.ensureTask('7', 'Edit the entry at app.example.com', 'browse');
  const access = hosted(h, [], { at: 'full-auto', here }).accessFor(() => '7', { ...ALLOWS, onAsk: (question) => { asked.push(question); return Promise.resolve(''); }, open });
  access.goals();
  access.device();
  for (const seed of seeds) await driveGoal({ ...seed, open: () => Promise.resolve(ok(stillPage())), words: BROWSER_WORDS, replay: null, sites: null, once: () => Promise.resolve(ok(ASKS)) }, { goal: 'edit the entry', start: 'https://app.example.com/', kind: 'do', mode: 'browse' });
  expect([seeds.length, asked.length]).toEqual([2, 2 * questions]);
});

// The mode is the filer's word: no words of the brief give a page or take one away.
it('hands a page to a task by its mode, whatever its words', () => {
  const h = bootHarness();
  const held = (line: string, mode?: Mode): boolean => {
    const intent = compileIntent(line, mode);
    const task = h.store.addTask(briefLine(intent), intent.mode);
    if (!task.ok) throw task.error;
    return hosted(h).accessFor(() => task.value, ALLOWS).device() !== null;
  };
  expect([held('Investigate only, read and report: the queue'), held('add a README'), held('take a screenshot of the page')]).toEqual([true, true, true]);
  expect([held('read the queue', 'investigate'), held('take a screenshot of the page', 'review')]).toEqual([true, false]);
  h.store.close();
});

it('reads only the owning task when checking a browser permission', () => {
  const h = bootHarness();
  const task = h.store.addTask('Read a page', 'browse');
  if (!task.ok) throw task.error;
  const browsers = hosted(h);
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

  it('counts only the headless shell, the build a headless launch runs, and not a full build beside it', async () => {
    const root = await tempDir(), registry = { root, revision: '1243' };
    mkdirSync(join(root, 'chromium-1243', 'chrome-linux'), { recursive: true });
    const shell = join(root, 'chromium_headless_shell-1243');
    expect(shellIn(registry)).toEqual(err(`no headless Chromium at ${shell} — \`briefy setup browser\` installs one`));
    mkdirSync(join(shell, 'chrome-linux'), { recursive: true });
    expect(shellIn(registry)).toEqual(ok(shell));
  });
});

describe('the hosts a task may reach from its page', () => {
  it('is loopback and what the brief names — and nothing else', () => {
    const allow = allowFor('read the cart page on https://shop.example.com/cart and report');
    expect(['localhost', '127.0.0.1', 'shop.example.com', 'api.stripe.com', 'evil.example.com'].map(allow)).toEqual([true, true, true, false, false]);
  });
});

describe('one browser per task, held by the pool', () => {
  it('binds a chat’s drive, keeps its scope and revokes its tools and pending decisions on release', async () => {
    const { session, closed } = fakeSession();
    const open = vi.fn((options: Parameters<typeof openBrowserSession>[0]) => {
      expect(options.allow('review.example')).toBe(true);
      expect(options.allow('localhost')).toBe(true);
      expect(options.allow('unasked.example')).toBe(false);
      return Promise.resolve(ok(session));
    });
    const browsers = createBrowsers({
      ...installedBrowser, open,
      taskOf: (id) => id === '7' ? { brief: 'a real task', mode: 'implement' } : null,
      seed: seedOn(),
    });
    const access = browsers.accessFor(() => 'browse-7', { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') });
    try {
      expect(browsers.bind?.('7', 'replace the task')).toEqual(err('this card already holds browser work'));
      expect(browsers.bind?.('browse-7', 'inspect https://review.example')).toEqual(ok(undefined));
      expect(browsers.bind?.('browse-7', 'replace the drive')).toEqual(err('this card already holds browser work'));
      expect(await runBrowserAction(access, { action: 'open', url: 'https://review.example' })).toBe('opened');
      const worker = access.worker?.();
      if (worker === undefined || worker === null) throw new Error('the drive has no worker');
      expect(await worker.run(async () => {
        const answer = await worker.once('read this page', 1);
        return answer.ok ? answer.value : answer.error;
      })).toContain('read this page');
      await browsers.close('browse-7');
      expect((await worker.answer('1', 'late answer')).isError).toBe(true);
      expect(access.goals()).toBeNull();
      expect(await access.session()).toBeNull();
      expect(closed).toEqual(['x']);
      expect(open).toHaveBeenCalledTimes(1);
      expect(browsers.bind?.('browse-8', 'another drive')).toEqual(ok(undefined));
      await browsers.closeAll();
      expect(browsers.accessFor(() => 'browse-8', { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') }).worker?.()).toBeNull();
    } finally { await browsers.closeAll(); }
  });

  it('routes paired screenshots by the worker’s current task and releases paired-only pages with its lease', async () => {
    const capture = vi.fn(() => Promise.resolve(ok({ mediaType: 'image/jpeg' as const, data: 'cGFnZQ==' })));
    const open = vi.fn(() => Promise.resolve(ok(fakeSession().session)));
    const browsers = createBrowsers({
      ...installedBrowser, open, taskOf: () => ({ brief: 'inspect the page', mode: 'browse' }),
      seed: seedOn('full-auto'),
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
    } finally { await browsers.closeAll(); }
    expect((await screenshotOf('task paired')).ok).toBe(false);
  });

  it('wires the task’s own planner and validator continuations', async () => {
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
      seed: seedOn('full-auto'),
    });
    try {
      const access = browsers.accessFor(() => '7', { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') });
      const tool = GOAL_SPECS.find((g) => g.name === 'browser_do');
      expect(await tool?.run(access, { goal: 'inspect' })).toContain('plan the page');
      const pending = await answerAsk(access, { hands: 'browser', kind: 'act', text: '{"action":"pending"}' });
      expect(pending).toContain('plan the page');
      const checking = await answerAsk(access, { hands: 'browser', kind: 'act', text: '{"action":"answer","decision":"1","text":"plan"}' });
      expect(checking).toContain('check the page');
      expect((await runBrowserTool(access, { action: 'answer', decision: '2', text: 'checked by this worker' })).content).toEqual([{ type: 'text', text: 'checked by this worker' }]);
      // A run task whose worker left something answering on its port (`browsers.ts looksAt`), and the look itself is stood in below.
      const wanted = vi.spyOn(browsing, 'serving').mockResolvedValue(true);
      const looking = vi.spyOn(browsing, 'browseRun').mockImplementation(async (p) => {
        const done = await p.goals?.do(p.brief);
        return done?.ok === true ? [{ name: 'page', ok: done.value.done, evidence: done.value.line }] : [];
      });
      try {
        const starts: unknown[] = [], checks = browseChecksOn(browsers, (ref) => { starts.push(ref.open); return { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') }; }, '.');
        const turn = vi.fn(async (input: string) => {
          expect(input).toContain('same session');
          const pending = await runBrowserTool(access, { action: 'pending' });
          expect(pending.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')).toContain('plan the page');
          const checking = await runBrowserTool(access, { action: 'answer', decision: '3', text: 'plan' });
          expect(checking.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')).toContain('check the page');
          expect((await runBrowserTool(access, { action: 'answer', decision: '4', text: 'checked by the leased worker' })).content).toEqual([{ type: 'text', text: 'The drive finished; return to the task.' }]);
          return ok(undefined);
        });
        const withoutTurn = { taskId: '7', port: 0, brief: 'inspect', cwd: '.', mode: 'run' as const };
        const request = { ...withoutTurn, drive: ok(turn) };
        expect(await checks(request)).toEqual([{ name: 'page', ok: true, evidence: 'checked by the leased worker' }]);
        expect(turn).toHaveBeenCalledTimes(1);
        expect(await checks({ ...request, open: true, drive: err('this CLI cannot receive screenshots') })).toEqual([{ name: 'browser/device', ok: false, evidence: 'this CLI cannot receive screenshots; no drive ran' }]);
        // What its page asks for is asked as the worker's own calls are.
        expect(starts).toEqual([undefined, true]);
        expect(await checks(withoutTurn)).toEqual([{ name: 'browser/device', ok: false, evidence: 'this task has no worker turn for browser/device checking; no drive ran' }]);
        const withoutWorker = vi.spyOn(browsers, 'accessFor').mockReturnValue({ ...access, worker: () => null });
        try {
          expect(await checks(request)).toEqual([{ name: 'browser/device', ok: false, evidence: 'this worker cannot receive drive continuations; no drive ran' }]);
        } finally { withoutWorker.mockRestore(); }
        expect(looking).toHaveBeenCalledTimes(1);
        looking.mockResolvedValueOnce([]);
        expect(await checks(request)).toEqual([]);
        expect(turn).toHaveBeenCalledTimes(1);
        const failedTurn = vi.fn(() => Promise.resolve(err('the worker turn failed')));
        expect(await checks({ ...request, drive: ok(failedTurn) })).toEqual([{ name: 'browser/device', ok: false, evidence: 'the worker turn failed' }]);
        expect(failedTurn).toHaveBeenCalledTimes(1);
        expect(looking).toHaveBeenCalledTimes(3);
        // Nothing to look at: no drive is asked for, no look runs and nothing fails.
        wanted.mockResolvedValueOnce(false);
        expect(await checks(withoutTurn)).toEqual([]);
        expect(looking).toHaveBeenCalledTimes(3);
      } finally { looking.mockRestore(); wanted.mockRestore(); }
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
    const browsers = createBrowsers({ taskOf: () => ({ brief: 'x', mode: 'browse' }),  shotsFor: () => '', installed: () => Promise.resolve(false) });
    expect(await browsers.offered()).toBe(false);
    expect(await browsers.forTask('1')).toBeNull();
  });

  it.each((['manual', 'full-auto'] as const).flatMap((profile) => ['Delete repository', 'Submit application'].map((control) => ({ profile, control }))))('asks before $control through the real $profile gate, consulting no model', async ({ profile, control }) => {
    const repo = '/repo';
    const machine = machineGate(profile, 'no');
    const { session, pressed } = fakeSession({ where: 'https://github.com/x/y/settings', controls: { '#del': `button "${control}"` } });
    const browsers = createBrowsers({
      ...installedBrowser,
      taskOf: () => ({ brief: 'delete the repository at https://github.com/x/y', mode: 'browse' }),
      open: () => Promise.resolve(ok(session)),
      seed: seedOn(profile),
    });
    const access = browsers.accessFor(() => '7', { onPermission: (req) => machine.ask(repo, { workerId: 'w', taskId: '7', mode: 'browse' }, req), onAsk: () => Promise.resolve('') });
    const refused = await runBrowserAction(access, { action: 'click', selector: '#del' });
    expect(refused).toContain(`it changes the site and needs your decision: not done — ${profile === 'full-auto' ? 'parked because: outward' : 'denied by the user'}`);
    expect(pressed).toEqual([]);
    expect(machine.cards().map((c) => c.what)).toEqual(profile === 'full-auto' ? [] : [`click button "${control}" at https://github.com — it changes the site and needs your decision`]);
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

  onHost('refuses a host the task was not granted to a socket and to a window the page opens', async () => {
    const page = await servePage(`<button id="go" onclick="new WebSocket('wss://evil.example.com/s'); window.open('https://evil.example.com/w')">go</button>`);
    const opened = await openBrowserSession({ allow: () => false, lift: () => 'not granted', shots });
    if (!opened.ok) throw new Error(opened.error);
    try {
      await opened.value.open(page.url);
      await opened.value.click('#go');
      const refused = (): readonly string[] => opened.value.network().map((l) => l.text).filter((t) => t.startsWith('refused')).sort();
      await vi.waitFor(() => { expect(refused()).toEqual(['refused GET https://evil.example.com/w — not granted', 'refused WS wss://evil.example.com/s — not granted']); });
    } finally {
      await opened.value.close();
      page.server.close();
    }
  });

  /** The ports a browser opens for no page (the Fetch standard's bad ports), from the first a test's doors can have. */
  const NEVER_OPENED: ReadonlySet<number> = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

  // The routes see a redirect's first request alone, so what refuses the last hop here is the proxy (`browser-proxy.ts`).
  onHost('follows a redirect chain hop by hop, and stops it before a host not granted or a door of Briefy’s', async () => {
    const reached: string[] = [];
    const site = createServer((req, res) => {
      const { searchParams, pathname } = new URL(req.url ?? '/', 'http://site');
      const to = searchParams.get('to');
      if (to === null) { reached.push(`${req.headers.host ?? ''}${pathname}`); res.end('the end of the chain'); }
      else res.writeHead(302, { location: to }).end();
    });
    const doors: Server[] = [];
    const drawn = (): Promise<number> => { const door = createServer((_req, res) => { reached.push('door'); res.end('a door'); }); doors.push(door); return listenDoor(door); };
    onTestFinished(async () => { await Promise.all([site, ...doors].map((s) => new Promise<void>((done) => { s.close(() => { done(); }); s.closeAllConnections(); }))); });
    const here = `http://127.0.0.1:${String(await listenLocal(site))}`;
    // Chrome itself refuses some ports, and Briefy's refusal is then never reached: a door on one is held, and another drawn.
    let door = await drawn();
    while (NEVER_OPENED.has(door)) door = await drawn();
    const doorUrl = `http://127.0.0.1:${String(door)}/`;
    // This machine by an address that is not one of loopback's names: a host to be granted, answered by the same site.
    const named = '[::ffff:7f00:1]';
    const elsewhere = `${here.replace('127.0.0.1', named)}/elsewhere`;
    const through = (last: string): string => `${here}/?to=${encodeURIComponent(`${here}/?to=${encodeURIComponent(last)}`)}`;
    const visit = async (last: string, granted: readonly string[] = []): Promise<{ readonly page: string; readonly refused: readonly string[] }> => {
      const session = await sessionOf({ allow: (host) => granted.includes(host), lift: () => 'not granted', shots });
      try {
        await session.open(through(last));
        const text = await session.text();
        return { page: text.ok ? text.value : text.error, refused: session.network().map((l) => l.text).filter((t) => t.startsWith('refused')) };
      } finally { await session.close(); }
    };
    const stopped = [await visit(elsewhere), await visit(doorUrl)];
    expect(stopped.map((v) => v.refused)).toEqual([[`refused GET ${elsewhere} — not granted`], [`refused GET ${doorUrl} — port ${new URL(doorUrl).port} is one of Briefy's own doors`]]);
    expect(reached).toEqual([]);
    // The same chain with its last host granted arrives: what stopped it was the grant.
    const arrived = await visit(elsewhere, [named]);
    expect(arrived.page).toContain('the end of the chain');
    expect(arrived.refused).toEqual([]);
    expect(reached).toEqual([elsewhere.slice('http://'.length)]);
  });

  onHost('carries a dev server’s socket through the proxy, both ways', async () => {
    const heard: string[] = [];
    const page = `<h1>waiting</h1><script>
      const socket = new WebSocket('ws://' + location.host + '/hmr');
      socket.onopen = () => socket.send('ready');
      socket.onmessage = (e) => { document.querySelector('h1').textContent = e.data; };
    </script>`;
    const dev = await listenChannel({
      port: 0, admit: () => true,
      onPeer: (peer) => { peer.onText((said) => { heard.push(`${peer.path} ${said}`); peer.send('update sent'); }); },
      onRequest: (_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(page); },
    });
    if (!dev.ok) throw new Error(dev.error);
    const session = await sessionOf({ allow: () => false, lift: () => 'not granted', shots });
    try {
      await session.open(`http://127.0.0.1:${String(dev.value.port)}/`);
      await vi.waitFor(async () => { const text = await session.text(); expect(text.ok && text.value).toContain('update sent'); }, 5000);
      expect(heard).toEqual(['/hmr ready']);
      expect(session.network().filter((l) => l.text.startsWith('refused'))).toEqual([]);
    } finally {
      await session.close();
      await dev.value.close();
    }
  });

  onHost('reads whether a press submits a payment field: what goes with the form it owns by the platform, in a frame of another origin, or with no form what no form owns', async () => {
    const provider = await servePage('<input autocomplete="section-card billing CC-CSC">');
    const plain = await servePage('<input autocomplete="email">');
    const elsewhere = (url: string): string => url.replace('127.0.0.1', 'localhost');
    const shop = await servePage(`<form><input autocomplete="cc-number"><button>Continue</button></form>
      <form><iframe src="${elsewhere(provider.url)}"></iframe><button>Place</button></form>
      <form><iframe src="${elsewhere(plain.url)}"></iframe><button>Next</button></form>
      <form><input autocomplete="email"><button>Buy now</button></form>
      <form id="card"><input autocomplete="cc-exp"></form><form><button form="card">Pay elsewhere</button></form>
      <input form="wallet" autocomplete="cc-csc"><form id="wallet"><button>Confirm</button></form>
      <form><input form="away" autocomplete="cc-number"><button>Save</button></form><form id="away"></form>
      <form><x-card></x-card><button>Card on file</button></form>
      <form id="contact"><input autocomplete="email"></form><div><iframe src="${elsewhere(provider.url)}"></iframe></div><button form="contact">Go on</button>
      <form><input autocomplete="cc-number"><div role="button" onclick="this.closest('form').requestSubmit()">Go to pay</div></form>
      <form><input autocomplete="cc-csc"><x-pay></x-pay></form>
      <button>Help</button>
      <script>customElements.define('x-card', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<input autocomplete="cc-number">'; } });
      customElements.define('x-pay', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<button>Pay in a component</button>'; } });</script>`);
    // A checkout with no form: its script collects the card fields and frames that no form owns.
    const loose = await servePage(`<input autocomplete="cc-number"><button>Pay</button>`);
    const looseFrame = await servePage(`<div><iframe src="${elsewhere(provider.url)}"></iframe></div><div role="button" tabindex="0">Pay by frame</div>`);
    const looseShadow = await servePage(`<x-card></x-card><button>Pay by component</button>
      <script>customElements.define('x-card', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<input autocomplete="cc-number">'; } });</script>`);
    const owned = await servePage('<form id="kept"><button>Pay by card</button></form><input form="kept" autocomplete="cc-number"><form><input autocomplete="cc-exp"><button>Renew</button></form><button>Help</button>');
    const outside = await servePage('<form><input autocomplete="cc-number"><button hidden>Send</button></form><form><input autocomplete="email"><button>Subscribe</button></form><button>Pay outside</button>');
    const hiddenForm = await servePage('<form hidden><input autocomplete="cc-number"><button>Send</button></form><button>Menu</button>');
    const loosePlain = await servePage(`<div><iframe src="${elsewhere(plain.url)}"></iframe></div><button>Leave it</button>`);
    const session = await sessionOf({ allow: () => false, lift: () => '', shots });
    try {
      await session.open(shop.url);
      const read = (name: string) => session.control(`role=button[name="${name}"s]`);
      expect(await read('Continue')).toMatchObject(ok({ line: 'button "Continue"', pays: true }));
      expect(await read('Place')).toMatchObject(ok({ line: 'button "Place"', pays: true }));
      expect(await read('Next')).toMatchObject(ok({ line: 'button "Next"', pays: false }));
      expect(await read('Buy now')).toMatchObject(ok({ line: 'button "Buy now"', pays: false }));
      // The form a press submits is its owner, as `form=` names it — never the form it stands in.
      expect(await read('Pay elsewhere')).toMatchObject(ok({ line: 'button "Pay elsewhere"', pays: true }));
      expect(await read('Confirm')).toMatchObject(ok({ line: 'button "Confirm"', pays: true }));
      expect(await read('Save')).toMatchObject(ok({ line: 'button "Save"', pays: false }));
      // A field in a shadow root, which the platform gives no form owner, goes with the form it stands in.
      expect(await read('Card on file')).toMatchObject(ok({ line: 'button "Card on file"', pays: true }));
      // A frame never has a form owner: a press that stands in no form submits every frame, as a press with no owner
      // does; a press inside a form submits only the frames inside it (`Buy now` above).
      expect(await read('Go on')).toMatchObject(ok({ line: 'button "Go on"', pays: true }));
      // A press the platform gives no form owner submits the form it stands in, through its script.
      expect(await read('Go to pay')).toMatchObject(ok({ line: 'button "Go to pay"', pays: true }));
      expect(await read('Pay in a component')).toMatchObject(ok({ line: 'button "Pay in a component"', pays: true }));
      // A press in no form submits what no form owns: here the frame standing in no form.
      expect(await read('Help')).toMatchObject(ok({ line: 'button "Help"', pays: true }));
      await session.open(loose.url);
      expect(await read('Pay')).toMatchObject(ok({ line: 'button "Pay"', pays: true }));
      await session.open(looseFrame.url);
      expect(await read('Pay by frame')).toMatchObject(ok({ line: 'button "Pay by frame"', pays: true }));
      await session.open(looseShadow.url);
      expect(await read('Pay by component')).toMatchObject(ok({ line: 'button "Pay by component"', pays: true }));
      // A form's card fields that show may be used by the page's script on any press outside every form.
      await session.open(owned.url);
      expect(await read('Help')).toMatchObject(ok({ line: 'button "Help"', pays: true }));
      expect(await read('Renew')).toMatchObject(ok({ line: 'button "Renew"', pays: true }));
      // A card form that shows no submit control is sent by a press outside every form, never by another form's own.
      await session.open(outside.url);
      expect(await read('Pay outside')).toMatchObject(ok({ line: 'button "Pay outside"', pays: true }));
      expect(await read('Subscribe')).toMatchObject(ok({ line: 'button "Subscribe"', pays: false }));
      // One that is all hidden keeps its own submit.
      await session.open(hiddenForm.url);
      expect(await read('Menu')).toMatchObject(ok({ line: 'button "Menu"', pays: false }));
      // A frame that reads as holding no card field leaves a press beside it alone.
      await session.open(loosePlain.url);
      expect(await read('Leave it')).toMatchObject(ok({ line: 'button "Leave it"', pays: false }));
    } finally {
      await session.close();
      for (const page of [shop, provider, plain, loose, looseFrame, looseShadow, owned, outside, hiddenForm, loosePlain]) page.server.close();
    }
  });

  // Links, menus, tabs, fields and other forms stay free beside a card form; plain buttons outside it do not.
  onHost('holds only the plain presses outside the forms of an ordinary page that shows a card field, in a form or in its frame', async () => {
    const provider = await servePage('<input autocomplete="cc-number">');
    const framed = { page: 'framed', body: `<form><iframe src="${provider.url.replace('127.0.0.1', 'localhost')}"></iframe><button data-press="Place">Place</button></form><button data-press="Pay">Pay</button><a data-press="Home" href="/home">Home</a>`, presses: ['Place', 'Pay', 'Home'], held: ['Place', 'Pay'] };
    const pages = [...ORDINARY_PAGES, framed];
    const served = await Promise.all(pages.map((p) => servePage(p.body)));
    const session = await sessionOf({ allow: () => false, lift: () => '', shots });
    const paying = async (presses: readonly string[]): Promise<readonly string[]> => {
      const held: string[] = [];
      for (const name of presses) {
        const control = await session.control(`[data-press="${name}"]`);
        if (!control.ok || control.value.pays) held.push(name);
      }
      return held;
    };
    try {
      for (const [i, { page, presses, held }] of pages.entries()) {
        await session.open(served[i]?.url ?? '');
        expect([page, await paying(presses)]).toEqual([page, held]);
      }
    } finally {
      await session.close();
      for (const page of [provider, ...served]) page.server.close();
    }
  });

  onHost('opens, reads, clicks, types, screenshots, logs the console, and refuses the host the page reached for', async () => {
    const opened = await openBrowserSession({ allow: () => false, lift: (host) => `a task whose brief names ${host} lets its page reach it`, shots });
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
    expect(s.network().some((l) => l.text.startsWith('refused GET https://evil.example.com/x — a task whose brief names evil.example.com'))).toBe(true);
    expect(await s.open('https://evil.example.com/')).toEqual({ ok: false, error: 'evil.example.com is not a host this task may reach — a task whose brief names evil.example.com lets its page reach it' });
    expect(await s.open('not a url')).toEqual({ ok: false, error: 'not a URL: not a url' });
    expect(await s.open('file://localhost/etc/hosts')).toEqual({ ok: false, error: 'only http, https, ws and wss addresses open, not file:' });
    expect(await s.open(`http://127.0.0.1:${String(DOORS.first)}/`)).toEqual({ ok: false, error: `port ${String(DOORS.first)} is one of Briefy's own doors` });
    // Where the page is, and a control by its own words — the browser's accessible name, never the selector (task
    // #81): the selector is what the worker typed; "Delete "walk the dog"" is what the page says.
    expect(s.at()).toBe(served.url);
    const del = await s.control('li.todo button.delete');
    expect(del.ok && del.value.line).toBe('button "Delete \\"walk the dog\\"": ×');
    expect(await s.control('#b')).toEqual(ok({ line: 'button "go"', pays: false, place: '1.1' }));
    // Its place is the element's: another selector for it reads the same one, another element another.
    const places = await Promise.all(['#b', 'role=button[name="go"]', 'li.todo button.delete'].map(async (sel) => { const c = await s.control(sel); return c.ok ? c.value.place : ''; }));
    expect([places[0] === places[1], places[0] === places[2], places.every((p) => p !== '')]).toEqual([true, false, true]);
    // A nameless icon is named by the look script's code name (T6 row 2): its test id.
    const icon = await s.control('.icon-trash');
    expect(icon.ok && icon.value.line).toMatch(/^button "remove all"$/iu);
    expect((await s.control('#nothing-here')).ok).toBe(false);
    await s.close();
  });
});
