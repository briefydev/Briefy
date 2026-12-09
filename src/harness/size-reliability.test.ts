import { describe, expect, it } from 'vitest';
import { taskRows, type TaskRow } from '../memory/store.js';
import { freshStore } from './fixture.js';
import { MIN_SAMPLE, sizeLimitLine, sizesByRoute, sizesText } from './size-reliability.js';

const MINUTE = 60_000;

/** One real row, then copies of it with the route, state, repo and length each case names. */
const rowsOf = (cases: readonly { readonly adapter: string | null; readonly state: string; readonly minutes: number; readonly repo?: string }[]): readonly TaskRow[] => {
  const store = freshStore();
  const id = store.addTask('size', 'implement');
  if (!id.ok) throw id.error;
  const [base] = taskRows(store);
  if (base === undefined) throw new Error('no row');
  return cases.map((c, i) => ({ ...base, id: String(i + 1), repo: c.repo ?? '/r', adapter: c.adapter, state: c.state, at: 0, updatedAt: c.minutes * MINUTE }));
};
const times = <T>(n: number, x: T): readonly T[] => Array.from({ length: n }, () => x);
/** Codex: 5 of 5 short tasks finished, 3 of 5 at 15m-1h. */
const codexRows = (): readonly { readonly adapter: string; readonly state: string; readonly minutes: number }[] => [
  ...times(MIN_SAMPLE, { adapter: 'codex', state: 'merged', minutes: 5 }),
  ...times(3, { adapter: 'codex', state: 'done', minutes: 30 }),
  ...times(2, { adapter: 'codex', state: 'failed', minutes: 30 }),
];

// Plan S5: outcome by elapsed-time band per route, read against a stated threshold rather than one average.
describe('reliability by task length, per route', () => {
  it('counts ended tasks per route and band, and names how far each route holds the target', () => {
    const rows = rowsOf([
      // codex: short work holds (5 of 5), the next band does not (3 of 5), so it holds up to <15m.
      ...codexRows(),
      { adapter: 'codex', state: 'blocked', minutes: 300 },
      // raw-openai: too few ended tasks anywhere to hold anything.
      { adapter: 'raw-openai', state: 'done', minutes: 1 },
      // Not counted: still open, or another repo's.
      { adapter: 'codex', state: 'running', minutes: 1 },
      { adapter: 'codex', state: 'failed', minutes: 1, repo: '/other' },
    ]);
    const routes = sizesByRoute(rows, '/r');
    expect(routes.map((r) => r.route)).toEqual(['codex', 'raw-openai']);
    expect(routes[0]?.bands).toEqual([
      { label: '<15m', ended: 5, finished: 5 },
      { label: '15m-1h', ended: 5, finished: 3 },
      { label: '1-4h', ended: 0, finished: 0 },
      { label: '>=4h', ended: 1, finished: 0 },
    ]);
    expect(routes[0]?.holdsTo).toBe('<15m');
    expect(routes[1]?.holdsTo).toBeNull();
    const text = sizesText(rows, '/r').split('\n');
    expect(text[1]).toBe('  codex: <15m 5/5 100% · 15m-1h 3/5 60% · 1-4h — · >=4h 0/1 0% — holds it up to <15m');
    expect(text[2]).toBe('  raw-openai: <15m 1/1 100% · 15m-1h — · 1-4h — · >=4h — — holds the target at no length yet');
  });

  it('tells the planner where a route falls below the target, and nothing while none measurably does', () => {
    const rows = rowsOf([
      ...codexRows(),
      { adapter: 'raw-openai', state: 'failed', minutes: 30 },
    ]);
    expect(sizeLimitLine(rows, '/r')).toBe('On this repo, codex finished 3 of 5 tasks at 15m-1h, and 80% or more up to <15m. Keep each task shorter than the length where its route falls below 80%: split longer work into ordered tasks that each leave the repo passing its checks.');
    expect(sizeLimitLine(rowsOf([{ adapter: 'codex', state: 'failed', minutes: 30 }]), '/r')).toBe('');
  });

  it('says so when nothing has ended', () => {
    expect(sizesText(rowsOf([{ adapter: 'codex', state: 'running', minutes: 1 }]), '/r')).toContain('no ended task in this repo yet');
  });
});
