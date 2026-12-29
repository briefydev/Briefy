// The acts kept for a goal, made again: only where the page still means the same by them.
import { describe, expect, it } from 'vitest';
import type { Kept } from './flows.js';
import { played, SITE, type OnAct, type Page, type Played, type Script } from './loop-fixture.js';

const ARCHIVE = { goal: 'archive the request from Bob' };
/** A list of requests, each with an Archive button of its own; `names` by row. */
const requests = (names: readonly string[]): Page => ({
  url: SITE,
  lines: names.flatMap((name, i) => [`text "${name}" [e${String(i * 2 + 1)}]`, `button "Archive" [e${String(i * 2 + 2)}]`]),
  rows: Object.fromEntries(names.map((name, i) => [`e${String(i * 2 + 2)}`, `${name} Archive`])),
});
const archives: OnAct = (s, page) => {
  if (s.step !== 'click' || !('ref' in s) || s.ref === undefined) return undefined;
  page.lines = [...page.lines, `text "Archived: ${page.rows?.[s.ref]?.replace(' Archive', '') ?? '?'}" [e90]`];
  return { outcome: 'changed' };
};
const press = { steps: [{ step: 'click', ref: 'e4', does: 'changes', outcome: 'archives the request' }], done: { answer: 'Archived.', shows: ['Archived: Bob'] } };
const STUCK = { steps: [], stuck: 'no' };

/** What a run left, as the next run of its goal finds it. */
const keptOf = (run: Played, over: Partial<Kept> = {}): Kept => {
  const flow = run.ended.left.flow;
  if (flow === null) throw new Error('nothing was kept');
  const acts = structuredClone(flow), steps = acts.map((x) => x.step), prints = acts.map((x) => x.print);
  return { id: 1, steps, prints, requests: [], module: null, okRuns: 1, ended: '', ...over };
};
const first = (o: Partial<Script> = {}): Promise<Played> => played({ page: requests(['Ann', 'Bob', 'Eve']), on: archives, ask: ARCHIVE, moves: [press], ...o });
const again = async (names: readonly string[], o: Partial<Script> = {}): Promise<Played> => played({ page: requests(names), on: archives, ask: ARCHIVE, moves: [STUCK], kept: keptOf(await first()), ...o });
const pressed = (run: Played): readonly unknown[] => run.sent.flat().flatMap((s) => (s.step === 'click' && 'ref' in s ? [s.ref] : []));

describe('acts kept for a goal', () => {
  it('reach it with no word to the model, on the row they were kept for, wherever it stands now', async () => {
    const run = await again(['Zoe', 'Ann', 'Bob']);
    expect([run.ended.by, run.said, pressed(run)]).toEqual(['done', [], ['e6']]);
  });

  it('press nothing where the row is gone, the last one of its name included, and the model goes on', async () => {
    for (const names of [['Ann', 'Eve'], ['Eve']]) {
      const run = await again(names);
      expect(pressed(run)).toEqual([]);
      expect(run.said[0]).toContain('Archive');
      expect(run.ended.left).toMatchObject({ differed: true, flow: null });
    }
    const alone = keptOf(await played({ page: requests(['Bob']), on: archives, ask: ARCHIVE, moves: [{ ...press, steps: [{ ...press.steps[0], ref: 'e2' }] }] }));
    expect(pressed(await again(['Eve'], { kept: alone }))).toEqual([]);
    expect(pressed(await again(['Bob', 'Bob'], { kept: alone }))).toEqual([]);
  });

  it('press nothing where they say nothing of their row', async () => {
    const kept = keptOf(await first());
    expect(pressed(await again(['Ann', 'Bob', 'Eve'], { kept: { ...kept, prints: kept.prints.map((p) => (p === null ? null : { text: p.text, path: p.path })) } }))).toEqual([]);
  });

  it('stop at the first one that is not answered as before, and the model is told what was made', async () => {
    const run = await again(['Ann', 'Bob', 'Eve'], { on: () => ({ outcome: 'nothing changed' }) });
    expect(run.sent).toHaveLength(1);
    expect(run.said[0]).toContain('nothing changed on the page');
    expect(run.said[0]).toContain('the page differed from that time');
  });

  it('are held like any other act', async () => {
    const removal = keptOf(await first({ moves: [{ ...press, steps: [{ ...press.steps[0], does: 'removes' }] }] }));
    const run = await again(['Ann', 'Bob', 'Eve'], { kept: removal, card: 'refused' });
    expect([run.cards.length, run.sent, run.ended.by]).toEqual([1, [], 'refused']);
    const paid = await again(['Ann', 'Bob', 'Eve'], { kept: keptOf(await first(), { pays: true }), card: 'refused' });
    expect([paid.cards.length, paid.sent, paid.ended.by]).toEqual([1, [], 'refused']);
  });

  it('are no answer for a goal that only read: the model reads the page as it is now', async () => {
    const reads: Partial<Script> = { on: () => ({ outcome: 'changed' }), ask: { goal: 'who asks first?' }, page: requests(['Ann']) };
    const kept = keptOf(await played({ ...reads, moves: [{ steps: [{ step: 'click', ref: 'e2', does: 'reads' }], done: { answer: 'Ann', shows: ['Ann'] } }] }));
    const run = await played({ ...reads, page: requests(['Ann']), kept, moves: [{ steps: [], done: { answer: 'Ann', shows: ['Ann'] } }] });
    expect([run.said.length, run.ended.by, run.ended.said]).toEqual([1, 'done', 'Ann']);
  });

  it('are not made again where code an earlier goal left may have made them, which the model is told first', async () => {
    const left = 'code that an earlier goal ran in this page has ended since: the code returned: 1', run = await again(['Ann', 'Bob', 'Eve'], { left });
    expect(run.sent).toEqual([]);
    expect(run.said[0]).toContain(`Before you began: ${left}.`);
    expect(run.said[0]).toContain('Bob');
  });

  it('are kept only from a run in which every act worked', async () => {
    const missed: OnAct = (s, page) => (s.step === 'click' && s.does === 'reads' ? { outcome: 'nothing changed' } : archives(s, page));
    const run = await first({ on: missed, moves: [{ steps: [{ step: 'click', ref: 'e2', does: 'reads' }] }, press] });
    expect([run.ended.by, run.ended.left.flow]).toEqual(['done', null]);
  });
});
