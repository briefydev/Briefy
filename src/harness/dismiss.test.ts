// S155: `x` in the review pane was the only way to dismiss a finding, and the chat, `briefy say` and an MCP host have no
// pane. `/dismiss <task> <n> <why>` is typed through the real turn here, and has to land where `x` lands — the same
// operation (`dismiss.ts dismissal`), the same reason rule — or change nothing at all.
import { afterEach, describe, expect, it } from 'vitest';
import { bootHarness, filedTask, offlineFront, turnText } from './fixture.js';
import { findingsOf } from './findings.js';
import { listMemories } from '../memory/view.js';
import { taskIn } from '../memory/store.js';
import { dismissSaid } from './dismiss.js';
import { handlersFor } from './handlers.js';
import { reviewNotes } from './pr-talk.js';
import { compileMemory } from '../memory/compile.js';
import { rowNews } from './row-news.js';
import { route } from '../core/router.js';
import { err } from '../core/result.js';
import { NO_INSTALLED_CHAT } from '../providers/logins.js';

const MINE = [
  { severity: 'blocker', path: 'src/cart.ts', line: 40, claim: 'total() counts a removed item twice' },
  { severity: 'nit', path: 'src/cart.ts', line: 7, claim: 'name the constant' },
];
const THEIRS = [{ severity: 'must-fix', path: 'src/pay.ts', line: 3, claim: 'pay() never settles' }];

type Booted = Awaited<ReturnType<typeof offlineFront>>;
let open: Booted | null = null;
afterEach(async () => {
  await open?.stop();
  open = null;
});

/** A front with two reviewed tasks on its board: the one dismissed from, and one whose list must not move. */
const reviewed = async (): Promise<{ readonly b: Booted; readonly id: string; readonly other: string }> => {
  const b = await offlineFront();
  open = b;
  const id = filedTask(b, 'fix the cart total', { state: 'done', branch: 'briefy/task-1', reviewFindings: JSON.stringify(MINE) });
  const other = filedTask(b, 'settle payments', { state: 'done', branch: 'briefy/task-2', reviewFindings: JSON.stringify(THEIRS) });
  return { b, id, other };
};

/** What a dismissal leaves behind: both lists, and the feedback the curator kept from it. */
const record = (b: Booted, id: string, other: string): unknown => ({ mine: findingsOf(b.store, id), theirs: findingsOf(b.store, other), feedback: listMemories(b.store, { kind: 'feedback' }).map((m) => m.text) });

/** The line typed against a fresh board, which must come back exactly as it was; what the turn said, and whether it worked. */
const leftAlone = async (line: (id: string, other: string) => string): Promise<{ readonly ok: boolean; readonly text: string }> => {
  const { b, id, other } = await reviewed();
  const before = record(b, id, other);
  const said = await b.front.run(line(id, other));
  expect(record(b, id, other)).toEqual(before);
  return { ok: said.ok, text: turnText(said) };
};

describe('/dismiss typed, where there is no review pane (S155)', () => {
  it('keeps the reviewer’s claim as nobody’s own words, typed at this machine’s terminal or dismissed in its pane', async () => {
    const { b, id } = await reviewed();
    expect((await b.front.run(`/dismiss ${id} 1 counted on purpose`, { here: true })).ok).toBe(true);
    await handlersFor(b).handlers.get('task.dismiss')?.({ taskId: id, at: 2, why: 'it is named well' }, undefined, () => Promise.resolve('here'));
    expect(listMemories(b.store, { kind: 'feedback' }).map((m) => m.owner)).toEqual([undefined, undefined]);
  });

  it('counts as input to the task from whoever dismissed, in the pane or typed, and a refused one as none', async () => {
    const { b } = await reviewed(), pane = handlersFor(b).handlers.get('task.dismiss');
    const own = (): string => filedTask(b, 'fix the cart total', { state: 'done', reviewFindings: JSON.stringify(MINE) }, { kind: 'typed', ref: 't1', facts: { ranAsPerson: true } });
    const [first, second] = [own(), own()], both = (): readonly boolean[] => [first, second].map((id) => b.front.traced(id));
    await pane?.({ taskId: first, at: 1, why: 'counted on purpose' }, undefined, () => Promise.resolve('here'));
    await b.front.run(`/dismiss ${second} 1 counted on purpose`, { here: true, sender: 'typed' });
    await pane?.({ taskId: first, at: 9, why: 'no such finding' }, undefined, () => Promise.resolve('program'));
    await b.front.run(`/dismiss ${second} 2`, { from: 'a program', sender: 'program' });
    expect(both()).toEqual([true, true]);
    await pane?.({ taskId: first, at: 2, why: 'it is named well' }, undefined, () => Promise.resolve('program'));
    await b.front.run(`/dismiss ${second} 2 it is named well`, { from: 'a program', sender: 'program' });
    expect([both(), [first, second].map((id) => findingsOf(b.store, id)[1]?.superseded)]).toEqual([[false, false], ['it is named well', 'it is named well']]);
  });

  it('answers with the failure when the task’s row cannot be written, and keeps no reason', () => {
    const h = bootHarness();
    const id = filedTask(h, 'fix the cart total', { reviewFindings: JSON.stringify(MINE) });
    const full: Booted['store'] = { ...h.store, updateTask: () => err(new Error('the disk is full')) };
    expect(dismissSaid({ store: full, curator: h.curator }, [id, '1', 'counted on purpose'])).toEqual(err('the disk is full'));
    expect([findingsOf(h.store, id)[0]?.superseded, listMemories(h.store, { kind: 'feedback' })]).toEqual([undefined, []]);
    h.store.close();
  });

  it('updates row and task.row review counts on dismissal while keeping confidence and the reviewed head', async () => {
    const h = bootHarness();
    const review = { state: 'reviewed', blocking: 1, other: 1, confidence: 0.85, upTo: 'reviewed-head' } as const;
    const id = filedTask(h, 'fix the cart total', { reviewFindings: JSON.stringify(MINE), review });
    const off = rowNews(h.store, h.bus, () => true);
    try {
      for (const [at, other] of [[1, 1], [2, 0]] as const) {
        expect(dismissSaid(h, [id, String(at), 'settled by the owner']).ok).toBe(true);
        await Promise.resolve();
        const said = h.seen.findLast((e) => e.type === 'task.row' && e.taskId === id);
        const want = { ...review, blocking: 0, other };
        expect([taskIn(h.store, id)?.review, said?.type === 'task.row' ? said.row?.review : undefined]).toEqual([want, want]);
      }
      expect(h.seen.filter((e) => e.type === 'task.row' && e.taskId === id)).toHaveLength(2);
    } finally {
      off();
      h.store.close();
    }
  });

  it('takes the word that must-fix stand off the row as each is set aside, and leaves any other word', () => {
    const h = bootHarness();
    const must = (line: number) => ({ severity: 'must-fix', path: 'src/cart.ts', line, claim: `line ${String(line)} is wrong` });
    const review = { state: 'reviewed', blocking: 2, other: 1, confidence: null, upTo: 'read' } as const;
    const filed = (lastAction: string, o: { readonly state: 'reviewed' | 'failed' } = { state: 'reviewed' }): string =>
      filedTask(h, 'fix the cart total', { reviewFindings: JSON.stringify([must(1), must(2), MINE[1]]), review: { ...review, ...o }, lastAction });
    const says = (id: string, at: number): string | undefined => { expect(dismissSaid(h, [id, String(at), 'meant']).ok).toBe(true); return taskIn(h.store, id)?.lastAction; };
    try {
      const standing = '2 must-fix standing, no fix task — nothing changed since its review · /review 1 reads them', id = filed(standing);
      expect([says(id, 3), says(id, 1), says(id, 2)]).toEqual([standing, `1 must-fix standing, no fix task — /review ${id} reads them`, 'its must-fix were set aside']);
      const other = filed('fix task #9 takes them'), unread = filed(standing, { state: 'failed' });
      expect([says(other, 1), says(unread, 1)]).toEqual(['fix task #9 takes them', standing]);
    } finally { h.store.close(); }
  });

  // The owner's store, 2026-11-24: 32 dismissals of one project's reviews, every one of them read by every project.
  it('keeps the reason for the project reviewed alone, and for every review of it', () => {
    const h = bootHarness('/repos/a');
    const id = filedTask(h, 'fix the cart total', { reviewFindings: JSON.stringify(MINE) });
    expect(dismissSaid(h, [id, '1', 'meant']).ok).toBe(true);
    const note = 'Reviewing src/cart.ts: "total() counts a removed item twice" was dismissed — meant';
    expect(['/repos/a', '/repos/b'].map((repo) => [reviewNotes(h.store, repo), compileMemory(h.store, repo).feedback])).toEqual([[[note], `- ${note}`], [[], '']]);
    h.store.close();
  });

  it('dismisses the nth finding of that task through the pane’s operation, and keeps the reason as given', async () => {
    const { b, id, other } = await reviewed();
    const said = await b.front.run(`/dismiss ${id} 1 removal is undone by design`);
    expect(said.ok && said.value.text).toBe('dismissed: total() counts a removed item twice — kept as feedback so it stops coming back');
    expect(findingsOf(b.store, id)).toEqual([{ ...MINE[0], superseded: 'removal is undone by design' }, MINE[1]]);
    expect(findingsOf(b.store, other)).toEqual(THEIRS);
    expect(listMemories(b.store, { kind: 'feedback' }).map((m) => m.text)).toEqual(['Reviewing src/cart.ts: "total() counts a removed item twice" was dismissed — removal is undone by design']);
  });

  it('takes the task as #n too', async () => {
    const { b, id } = await reviewed();
    const said = await b.front.run(`/dismiss #${id} 2 the house style has none`);
    expect(said.ok && said.value.text).toContain('dismissed: name the constant');
    expect(findingsOf(b.store, id)[1]).toEqual({ ...MINE[1], superseded: 'the house style has none' });
  });

  it('refuses a missing reason by the pane’s own reason rule, and changes nothing', async () => {
    const said = await leftAlone((id) => `/dismiss ${id} 1`);
    expect(said.text).toContain('a finding dismissed without a reason comes straight back on the next review — say why');
    expect(said.ok).toBe(false);
  });

  it.each([
    ['a task with no number after it', (id: string) => `/dismiss ${id}`, 'usage: /dismiss <task> <n> <why>'],
    ['an unknown task', (id: string) => `/dismiss 9${id} 1 meant`, 'has 0 findings; there is no 1'],
    ['a number past the task’s list', (id: string) => `/dismiss ${id} 3 meant`, 'has 2 findings; there is no 3'],
    ['another task’s finding, by its number there', (_id: string, other: string) => `/dismiss ${other} 2 meant`, 'has 1 findings; there is no 2'],
    ['finding zero', (id: string) => `/dismiss ${id} 0 meant`, 'usage: /dismiss <task> <n> <why>'],
  ])('refuses %s as a refusal, and changes nothing', async (_what, line, why) => {
    const said = await leftAlone(line);
    expect(said.text).toContain(why);
    expect(said.ok).toBe(false);
  });

  // A word that is no number fits no way `/dismiss` reads, so the line is a sentence and the chat's (`core/router.ts`);
  // a door that runs the line as it is still answers the usage.
  it('hands a line whose number is no number to the chat, refuses it where the line is run as it is, and changes nothing', async () => {
    const { b, id, other } = await reviewed();
    const before = record(b, id, other), line = `/dismiss ${id} first meant`;
    expect([route(line).kind, route(`/dismiss ${id} 1 meant`).kind]).toEqual(['chat', 'command']);
    const said = await b.front.run(line);
    expect(said.ok).toBe(false);
    expect(turnText(said)).toContain(NO_INSTALLED_CHAT);
    const ran = await b.front.settings.line(line);
    expect(ran.ok ? '' : ran.error).toContain('usage: /dismiss <task> <n> <why>');
    expect(record(b, id, other)).toEqual(before);
  });
});
