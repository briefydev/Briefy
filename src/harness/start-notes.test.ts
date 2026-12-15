// What a request's allowance can hold on the route a task starts on, said on the start line before its work: once per
// request and route, in plain words, and nothing on a route whose cap holds to the token (`start-notes.ts`).
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from '../core/limits.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { RouteControls } from '../workers/adapter.js';
import { recordedHarness, type TestHarness } from './fixture.js';
import { filedUnderRequest, typedLine } from './request-fixture.js';
import { advisedStart } from './start-notes.js';

const ROUTE = 'some-cli';
const NOTHING = { said: '' };
const harness = (): TestHarness & { readonly line: (ref: string) => RequestIdentity; readonly task: (line: RequestIdentity) => string } => {
  const h = recordedHarness();
  return { ...h, line: (ref) => typedLine(h.store, ref), task: (request) => filedUnderRequest(h.store, request) };
};
/** What a start of `taskId` on a route of these controls says, its line then kept in the log as `tasks.ts` keeps it. */
const started = (h: TestHarness, taskId: string, controls: Pick<RouteControls, 'spendCap' | 'usage'>): string => {
  const { said } = advisedStart({ store: h.store, limits: () => DEFAULT_LIMITS }, { taskId, lease: { adapter: ROUTE, worker: { capability: { controls } } } }, NOTHING);
  h.bus.emit({ type: 'task.started', taskId, workerId: `${ROUTE}-1`, adapter: ROUTE, cwd: '/repo', rulesHash: '', cardHash: '', reason: `placed${said}`, light: false });
  return said;
};
const ALLOWANCE = 'its request’s 3.5M-token allowance';

describe('the start line says what a request’s allowance can hold on its route', () => {
  it.each([
    { usage: 'after-turn' as const, says: `is advisory on ${ROUTE}: its usage arrives after each turn, so one turn can pass it` },
    { usage: 'during-turn' as const, says: `is advisory on ${ROUTE}: its usage is counted call by call and no call is capped, so one call can pass it` },
    { usage: 'none' as const, says: `cannot hold ${ROUTE}: it reports no usage, so only what its request already spent stops a new step` },
  ])('says it once per request on a route whose usage is $usage', ({ usage, says }) => {
    const h = harness(), request = h.line('line-1');
    expect(started(h, h.task(request), { spendCap: 'advisory', usage })).toBe(` · ${ALLOWANCE} ${says}`);
    expect(started(h, h.task(request), { spendCap: 'advisory', usage })).toBe('');
    expect(started(h, h.task(h.line('line-2')), { spendCap: 'advisory', usage })).toBe(` · ${ALLOWANCE} ${says}`);
    h.store.close();
  });

  it('says nothing on a route whose cap holds to the token', () => {
    const h = harness(), taskId = h.task(h.line('line-1'));
    expect(started(h, taskId, { spendCap: 'hard', usage: 'during-turn' })).toBe('');
    h.store.close();
  });
});
