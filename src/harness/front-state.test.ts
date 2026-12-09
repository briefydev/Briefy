import { describe, expect, it } from 'vitest';
import { ceilingsLine } from '../core/limits.js';
import { offlineFront } from './fixture.js';
import { typedRule } from '../memory/fixture.js';
import { FRONT } from '../core/budgets.js';
import { digested, nowText, stateNow, stateText, tabText, withState } from './front-state.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { segments } from './prefix-segments.js';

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

// The prefix tells the model to answer about cost from the state, and the state never carried it (2026-10-01): a
// question about money the filter leaves to the model — "what has this cost", "how much have I spent" — had
// nothing to be answered from but a guess (§13).
describe('the state at a turn', () => {
  it('carries what has been spent and what may be, in the words /status says them in', async () => {
    const b = await offlineFront();
    b.store.addUsage({ taskId: null, workerId: 'front', role: '', path: 'front', input: 900, output: 300, cacheRead: 0, cacheWrite: 0, costUsd: 0.25 });
    const state = stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker }, b.front);
    expect(state.split('\n')).toContain('spent so far: today (last 24 h): $0.25 priced · all time: $0.25 priced · 1k tokens over 1 turn');
    expect(state.split('\n')).toContain(ceilingsLine(b.front.settings.fleet().view));
    // The chat is Briefy (`prefix-segments.ts`): the state is its own, and names Briefy as no one else.
    // Its head is a label: it rides in front of the user's line, so how to read the state is in the standing instructions.
    expect(state.split('\n')[0]).toBe('Your state at this turn, true now:');
    expect(state).not.toMatch(/Briefy/u);
    await b.stop();
  });

  // Task #445's probe: a cache keeps the leading bytes only, so what changes every turn comes after what does not.
  // The first-run walk, 2026-11-28: a rule typed in the conversation bound every worker at once, and the chat answered
  // "that rule is not among the rules I am shown this turn": its prefix holds the rules as the session began.
  it('names the rules kept and let go since the conversation began, which the prefix cannot hold', async () => {
    const b = await offlineFront();
    const at = (prefix: ReturnType<typeof segments>): string => stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker, segments: prefix, cwd: '/nowhere', repo: '' }, b.front);
    const began = segments('/nowhere', b.store, '');
    expect(at(began)).not.toContain('since this conversation began');
    const kept = typedRule(b.store, 'never change package.json');
    // Each with its number, which `/override` and `/forget` take (walk 3: the chat said "run /memory to see the number").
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
    const board = stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker }, b.front);
    expect(board).toContain(`the review of #${work.value}`);
    expect(board).not.toContain('You are reviewing a change');
    await b.stop();
  });

  it('puts the spend, the clock and the news after the board, so two turns share the bytes up to them', async () => {
    const b = await offlineFront();
    const lines = stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker }, b.front, null, ['task #1 running']);
    const at = (pick: (line: string) => boolean): number => lines.split('\n').findIndex(pick);
    const board = at((l) => l === 'board:');
    expect(board).toBeGreaterThan(0);
    expect(at((l) => l.startsWith('spent so far: '))).toBeGreaterThan(board);
    expect(at((l) => l.startsWith('now: '))).toBeGreaterThan(at((l) => l.startsWith('spent so far: ')));
    expect(at((l) => l === 'news, newest last:')).toBeGreaterThan(at((l) => l.startsWith('now: ')));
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
    let news = digested([], { lines: ['task #3 failed — verifier: test failed'], routine: false });
    for (let k = 0; k < 129; k += 1) news = digested(news, { lines: [`task #${String(k)} done`], routine: true });
    expect(news.map((n) => n.line)).toEqual(['task #3 failed — verifier: test failed', ...Array.from({ length: FRONT.newsLines - 1 }, (_, i) => `task #${String(129 - FRONT.newsLines + 1 + i)} done`)]);
    // …and judgment lines alone are bounded too, oldest first.
    const holds = Array.from({ length: FRONT.newsLines + 2 }, (_, k) => `#${String(k)} held`);
    expect(digested([], { lines: holds, routine: false }).map((n) => n.line)).toEqual(holds.slice(2));
  });
});

describe('the news at a turn', () => {
  const newsOf = async (rows: readonly (readonly [string, string])[], news: readonly string[]): Promise<readonly string[]> => {
    const b = await offlineFront();
    for (const [id, state] of rows) {
      b.store.ensureTask(id, `task ${id}`, 'implement');
      b.store.updateTask(id, { state });
    }
    const lines = stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker }, b.front, null, news).split('\n');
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
    const cardsOf = (): readonly string[] => stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker }, b.front).split('\n').filter((l) => l.startsWith('cards waiting on you') || l.startsWith('  #194'));
    void b.asker.ask('run ./setup.sh?', ['y', 'n'], { taskId: '194', stopsWithTask: true, id: 'c194' });
    expect(cardsOf()).toEqual(['cards waiting on you: 1', '  #194: run ./setup.sh?']);
    b.asker.answer('c194', 'y');
    expect(cardsOf()).toEqual(['cards waiting on you: none']);
    await b.stop();
  });
  it('tells the model the board wins when the news disagrees', async () => {
    const b = await offlineFront();
    // Said once, in the standing instructions; the state's own head, in front of the user's line, is a label.
    expect(segments('/nowhere', b.store, '').find((s) => s.name === 'profile')?.text).toContain('When the news and the board disagree, the board is right.');
    expect(stateText({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker }, b.front).split('\n')[0]).toBe('Your state at this turn, true now:');
    await b.stop();
  });
});

// Run 8 of the 17-job matrix (2026-12-03): the chat opened 13 of 15 jobs listing its folder in a request of its own.
describe('the folder, named at the turn', () => {
  it('names what the folder holds, shallow files first and generated trees skipped; an empty folder names nothing', async () => {
    const b = await offlineFront();
    const cwd = await tempDir();
    const at = async (): Promise<readonly string[]> => (await stateNow({ store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet, asker: b.asker, cwd, repo: '' }, b.front)).split('\n').filter((l) => l.startsWith('this folder holds'));
    expect(await at()).toEqual([]);
    await mkdir(join(cwd, 'drops', 'reel'), { recursive: true });
    await mkdir(join(cwd, 'node_modules', 'x'), { recursive: true });
    await Promise.all([writeFile(join(cwd, 'chapter2.md'), 'x'), writeFile(join(cwd, 'drops', 'reel', 'clip1.mp4'), 'x'), writeFile(join(cwd, 'node_modules', 'x', 'i.js'), 'x')]);
    expect(await at()).toEqual(['this folder holds, read at this turn: chapter2.md, drops/reel/clip1.mp4']);
  });
});
