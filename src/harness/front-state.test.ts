import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { offlineFront } from './fixture.js';
import { fixtureRepo, tempDir, tempRepo } from '../workers/fixture.js';
import { BRIEFY_COAUTHOR } from '../workers/coauthor.js';
import { DECLARATION } from '../core/prefer.js';
import { holdSettings } from '../core/setting.js';
import { NO_AUTH } from '../evals/scripted.js';
import { attachRepo, bootShared } from './boot.js';
import { answeredHere } from './front-local.js';
import type { Asked } from './offer-init.js';
import { repoKey } from '../core/same-path.js';
import { typedRule } from '../memory/fixture.js';
import { FRONT } from '../core/budgets.js';
import { createBus } from '../core/events.js';
import { CHECKOUT_UNREAD, FRONT_ONLY, WAITS_FOR_GIT } from '../core/words.js';
import { inGitTurn } from '../workers/worktree.js';
import { frontInput } from './front-input.js';
import { digested, type Digest, nowText, stateText, tabText, withState } from './front-state.js';
import { checkoutLine } from './checkout-now.js';
import { segments } from './prefix-segments.js';

// The real read, counted.
vi.mock('./checkout-now.js', async (real) => {
  const actual = await real<typeof import('./checkout-now.js')>();
  return { ...actual, checkoutLine: vi.fn(actual.checkoutLine) };
});

describe('tabText', () => {
  it('says nothing when no tab was named', () => {
    expect(tabText(null)).toEqual([]);
    expect(tabText(undefined)).toEqual([]);
  });
  it('names the page, the words selected on it and the element pointed at, each only when there is one', () => {
    expect(tabText({ url: 'https://x/billing', title: '', selection: '', ref: null })).toEqual(['this tab: https://x/billing']);
    expect(tabText({ url: 'https://x/billing', title: 'Billing', selection: 'Invoices are sent monthly.', ref: { ref: 'e3', role: 'button', name: 'Save', box: { x: 0, y: 0, w: 1, h: 1 } } })).toEqual([
      'this tab: https://x/billing — “Billing”',
      'selected on it: “Invoices are sent monthly.”',
      'the element pointed at: button “Save” [e3]',
    ]);
  });
  it('clips a long selection: a paragraph, not the page', () => {
    const [, selected = ''] = tabText({ url: 'u', title: '', selection: 'w'.repeat(1000), ref: null });
    expect(selected.length).toBeLessThan(430);
    expect(selected.endsWith('…”')).toBe(true);
  });
  it('the state goes before the line, a blank line between', () => {
    expect(withState('state', 'line')).toBe('state\n\nline');
  });
});

describe('a line whose repository is busy with another git command', () => {
  it('says so before its turn, goes on with the checkout said as unread, and shares the read still waiting', async () => {
    const b = await offlineFront();
    const repo = await tempRepo();
    const other = Promise.withResolvers<undefined>();
    const held = inGitTurn(repo, () => other.promise);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(async () => { vi.useRealTimers(); other.resolve(undefined); await held; await b.stop(); });
    const bus = createBus();
    const said: unknown[] = [];
    bus.subscribe((e) => { if (e.type === 'turn.doing') said.push([e.turnId, e.text, e.before]); });
    const typed = (turnId: string, input: string): ReturnType<typeof frontInput> => frontInput({ options: { store: b.store, asker: b.asker, cwd: repo, repo, bus }, news: [] }, { turnId, kind: 'chat', input, signal: new AbortController().signal }, {});
    vi.mocked(checkoutLine).mockClear();
    const input = typed('t1', 'why does 4 need me?');
    await vi.advanceTimersByTimeAsync(FRONT.checkout.saidMs - 1);
    expect(said).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(said).toEqual([['t1', WAITS_FOR_GIT, true]]);
    await vi.advanceTimersByTimeAsync(FRONT.checkout.moreMs);
    const { content } = await input;
    expect(content).toContain(`your checkout, ${CHECKOUT_UNREAD}`);
    expect(content?.endsWith('\n\nwhy does 4 need me?')).toBe(true);
    // The words are taken back before the turn, whatever becomes of it.
    expect(said).toEqual([['t1', WAITS_FOR_GIT, true], ['t1', '', true]]);
    const second = typed('t2', 'and 5?');
    await vi.advanceTimersByTimeAsync(FRONT.checkout.saidMs);
    expect(checkoutLine).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    other.resolve(undefined);
    // Git answers the read both lines asked for; the next line reads for itself.
    expect((await second).content).toContain('read at this turn: main at');
    expect((await typed('t3', 'and 6?')).content).toContain('read at this turn: main at');
    expect(checkoutLine).toHaveBeenCalledTimes(2);
  });
});

describe('the co-author line of the commits the chat makes itself', () => {
  /** What the model is sent for a line typed in `repo`, in a conversation that began with the setting never set. */
  const sent = async (repo: string, coauthor: 'on' | 'off'): Promise<string> => {
    const b = await offlineFront();
    onTestFinished(async () => { holdSettings({}); await b.stop(); });
    const began = segments(repo, b.store, repo);
    expect(began.find((s) => s.name === 'rules')?.text).toContain('never add co-author lines');
    holdSettings({ '': { coauthor } });
    const input = await frontInput({ options: { store: b.store, asker: b.asker, cwd: repo, repo, bus: createBus(), segments: began }, news: [] }, { turnId: 't1', kind: 'chat', input: 'commit it', signal: new AbortController().signal }, {});
    return input.content ?? '';
  };
  const LET_GO = 'they no longer hold:\n- never add co-author lines';

  it('is told once with the next message where the setting is on, and the rule against it is let go', async () => {
    const content = await sent(await tempRepo(), 'on');
    expect(content.split(BRIEFY_COAUTHOR)).toHaveLength(2);
    expect(content).toContain(LET_GO);
  });

  it('is not told with the setting off, and the rule against it stands', async () => {
    const content = await sent(await tempRepo(), 'off');
    expect(content).not.toContain(BRIEFY_COAUTHOR);
    expect(content).not.toContain(LET_GO);
  });

  it('is not told where the repo’s own file says none, with the setting on', async () => {
    const repo = await fixtureRepo({ [DECLARATION]: JSON.stringify({ checks: [], attribution: 'none' }) }, 'declares none');
    expect(await sent(repo, 'on')).not.toContain(BRIEFY_COAUTHOR);
  });
});

// 2026-12-16: some 2,200 characters rode on every typed line, "hi" included, with finished tasks, the spend, the limits
// and a file listing in them, and stayed in the agent's thread for good.
describe('the state at a turn', () => {
  it('says the clock alone where nothing runs, waits or changed: a finished task, the spend and the limits are not said', async () => {
    const b = await offlineFront();
    const done = b.store.addTask('add a --count flag', 'implement');
    if (!done.ok) throw new Error('no task');
    b.store.updateTask(done.value, { state: 'merged' });
    // Briefy's own check of a CLI's new version leaves a `dropped` row: over, and no task the person asked for.
    const aside = b.store.addTask('Check that Briefy’s controls work', 'implement');
    if (aside.ok) b.store.updateTask(aside.value, { state: 'dropped' });
    b.store.addUsage({ taskId: null, workerId: 'front', role: '', path: 'front', input: 900, output: 300, cacheRead: 0, cacheWrite: 0, costUsd: 0.25 });
    const state = stateText({ store: b.store, asker: b.asker });
    expect(state.split('\n').map((l) => l.replace(/^now: .*$/u, 'now'))).toEqual(['True now:', 'now']);
    await b.stop();
  });

  // The first-run walk, 2026-11-28: a rule typed in the conversation bound every worker at once, and the chat answered
  // "that rule is not among the rules I am shown this turn": its prefix holds the rules as the session began.
  it('names the rules kept and let go since the conversation began, which the prefix cannot hold', async () => {
    const b = await offlineFront();
    const at = (prefix: ReturnType<typeof segments>): string => stateText({ store: b.store, asker: b.asker, segments: prefix, cwd: '/nowhere', repo: '' });
    const began = segments('/nowhere', b.store, '');
    expect(at(began)).not.toContain('since this conversation began');
    const kept = typedRule(b.store, 'never change package.json');
    // Each with its number, which `/forget` takes (walk 3: the chat said "run /memory to see the number").
    expect(at(began)).toContain(`rules kept since this conversation began — they are in force now, as the ones above are:\n- rule m${String(kept)}: never change package.json`);
    // A session that began with the rule says nothing of it, and says so when it is let go.
    const later = segments('/nowhere', b.store, '');
    expect(at(later)).not.toContain('since this conversation began');
    b.store.deleteMemory(kept);
    expect(at(later)).toContain(`rules let go since this conversation began — they no longer hold:\n- rule m${String(kept)}: never change package.json`);
    await b.stop();
  });

  // Walk 3, 2026-11-28: a review's board line was the reviewer's prompt, and the chat called the row "Review Review · …".
  it('says a review on the board as the review of its task, never the reviewer’s prompt', async () => {
    const b = await offlineFront();
    const work = b.store.addTask('convert to TypeScript', 'implement');
    const review = b.store.addTask('You are reviewing a change, not fixing it.', 'review');
    if (!work.ok || !review.ok) throw new Error('no task');
    b.store.updateTask(review.value, { reviewOf: work.value });
    const board = stateText({ store: b.store, asker: b.asker });
    expect(board).toContain(`the review of #${work.value}`);
    expect(board).not.toContain('You are reviewing a change');
    await b.stop();
  });

  // Task #445's probe: a cache keeps the leading bytes only, so what changes every turn comes after what does not.
  it('puts the clock and the news after the tasks in play, so two turns share the bytes up to them', async () => {
    const b = await offlineFront();
    b.store.addTask('add a --count flag', 'implement');
    const lines = stateText({ store: b.store, asker: b.asker }, null, ['task #1 running']).split('\n');
    const at = (start: string): number => lines.findIndex((l) => l.startsWith(start));
    const order = ['in play:', '#1 · ', 'cards waiting on the user: none', 'now: ', 'news, newest last:'].map(at);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(order[0]).toBe(1);
    await b.stop();
  });

  // Task row 95: told neither the date nor the time, the chat planned "today" off notes dated by the day and searched
  // for replies hours before the window it was reading about.
  it('opens with the day and the time where the developer is', () => {
    const said = nowText(new Date('2026-10-08T05:01:00Z'));
    expect(said).toMatch(/^now: [A-Z][a-z]{2} 2026-10-0[78] \d{2}:\d{2} \S+ \(\S+\)$/u);
    expect(said).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

// Task row 194: the news is never corrected, so the front said "queued, not started" of #192 after it ran and
// "failed" of #191 after it was resumed. Each id a news line names carries its row's state as read at the turn.
// Front-door E3: news kept the newest lines whatever they said, so 129 routine lines in a day pushed a failure out before
// any turn read it. Routine lines go first, oldest first; a line that wants judgment stays.
describe('the news a turn carries', () => {
  it('keeps a failure through a burst of routine news, and the newest routine lines beside it', () => {
    let news = digested([], { lines: ['task #3 failed — verifier: test failed'], routine: false }).kept;
    for (let k = 0; k < 129; k += 1) news = digested(news, { lines: [`task #${String(k)} done`], routine: true }).kept;
    expect(news.map((n) => n.line)).toEqual(['task #3 failed — verifier: test failed', ...Array.from({ length: FRONT.newsLines - 1 }, (_, i) => `task #${String(129 - FRONT.newsLines + 1 + i)} done`)]);
    // …and judgment lines alone are bounded too, oldest first.
    const holds = Array.from({ length: FRONT.newsLines + 2 }, (_, k) => `#${String(k)} held`);
    expect(digested([], { lines: holds, routine: false }).kept.map((n) => n.line)).toEqual(holds.slice(2));
  });

  it('counts a stop once with the line under it that is for the chat alone, so as many stops as it holds all stay', () => {
    const stops = Array.from({ length: FRONT.newsLines }, (_, k) => [`task #${String(k)} stopped by you`, `${FRONT_ONLY}/resume ${String(k)} goes on`]);
    const news = stops.reduce<Digest>((was, lines) => digested(was, { lines, routine: false }).kept, []);
    expect(news.map((n) => n.line)).toEqual(stops.map((lines) => lines.join('\n')));
  });
});

describe('the news at a turn', () => {
  const newsOf = async (rows: readonly (readonly [string, string])[], news: readonly string[]): Promise<readonly string[]> => {
    const b = await offlineFront();
    for (const [id, state] of rows) {
      b.store.ensureTask(id, `task ${id}`, 'implement');
      b.store.updateTask(id, { state });
    }
    const lines = stateText({ store: b.store, asker: b.asker }, null, news).split('\n');
    await b.stop();
    return lines.slice(lines.indexOf('news, newest last:') + 1);
  };

  it('says a task that failed and was resumed is running, under its old failed line', async () => {
    expect(await newsOf([['191', 'running']], ['task #191 failed: the check went red'])).toEqual(['  task #191 failed: the check went red · row now: running']);
  });
  it('says a task the news called not started is running now', async () => {
    expect(await newsOf([['192', 'running']], ['task #192 queued, not started'])).toEqual(['  task #192 queued, not started · row now: running']);
  });
  it('leaves a line whose task has no row as it was', async () => {
    expect(await newsOf([], ['review of #404 failed'])).toEqual(['  review of #404 failed']);
  });
  it('carries each named task’s own state, skipping an id with no row', async () => {
    expect(await newsOf([['188', 'merged'], ['191', 'running']], ['#188: merged, unblocks #191 and #404'])).toEqual(['  #188: merged, unblocks #191 and #404 · row now: #188 merged, #191 running']);
  });
  it('appends the state even where the line already says it', async () => {
    expect(await newsOf([['190', 'running']], ['task #190 running'])).toEqual(['  task #190 running · row now: running']);
  });
  // S62: `/tell 194` answered "waiting on your answer to its card" right after the card was answered, and the state said
  // nothing of cards once none was up — so the thread's older line about one was all the model had to go on.
  it('says no card waits once the last one is answered, and names the one that still does', async () => {
    const b = await offlineFront();
    const cardsOf = (): readonly string[] => stateText({ store: b.store, asker: b.asker }).split('\n').filter((l) => l.startsWith('cards waiting on the user') || l.startsWith('  #194'));
    b.store.ensureTask('194', 'set it up', 'implement');
    void b.asker.ask('run ./setup.sh?', ['y', 'n'], { taskId: '194', stopsWithTask: true, id: 'c194' });
    expect(cardsOf()).toEqual(['cards waiting on the user: 1', '  #194: run ./setup.sh?']);
    b.asker.answer('c194', 'y');
    expect(cardsOf()).toEqual(['cards waiting on the user: none']);
    await b.stop();
  });
});

describe('one daemon with chats in two repos', () => {
  it('tells a chat of its own repo\'s cards, and of none another repo raised', async () => {
    const o = { db: ':memory:', auth: NO_AUTH, workers: 'none' as const, preferred: null, dial: 'manual' as const }, folders = [await tempRepo(), await tempRepo()], project = await tempDir();
    const shared = await bootShared({ ...o, cwd: folders[0] ?? '' });
    if (!shared.ok) throw new Error(shared.error);
    // `/init` asks about another folder here, as a project a chat is making is.
    const offer = Object.assign((_at: string, by?: Asked) => shared.value.offer(project, by), { making: shared.value.offer.making });
    const [here, there] = await Promise.all(folders.map(async (cwd) => { const b = await attachRepo({ ...shared.value, offer }, { ...o, cwd }); if (!b.ok) throw new Error(b.error); return b.value; }));
    if (here === undefined || there === undefined) throw new Error('two repos attach');
    const told = async (b: typeof here): Promise<readonly unknown[]> => {
      const status = await b.front.run('/status');
      const lines = [...stateText({ store: b.store, asker: b.asker }).split('\n'), ...(status.ok ? status.value.text.split('\n') : [])];
      return [lines.filter((l) => l.includes('docs.example.org')).length, answeredHere(b, 'y') === null];
    };
    try {
      void there.asker.ask('reach docs.example.org?', ['y', 'n']);
      expect([await told(here), await told(there)]).toEqual([[0, true], [2, false]]);
      const counted = (b: typeof here): readonly string[] => stateText({ store: b.store, asker: b.asker }).split('\n').filter((l) => l.includes('in other repositories'));
      expect([counted(here), counted(there)]).toEqual([['cards waiting on the user in other repositories: 1'], []]);
      // Both windows still list it: each sorts it by its repo.
      expect(here.asker.pending()).toHaveLength(1);
      // A project this chat is making has no window yet: its card is this chat's.
      const made = here.front.run('/init');
      await vi.waitFor(() => { expect(here.asker.pending()).toHaveLength(2); });
      expect([here, there].map((b) => b.asker.here().map((q) => q.repo))).toEqual([[repoKey(project)], [repoKey(folders[1] ?? '')]]);
      here.asker.answer(here.asker.here()[0]?.questionId ?? '', 'not now');
      await made;
    } finally { await here.stop(); await there.stop(); await shared.value.close(); }
  });
});
