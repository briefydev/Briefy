// What a request's allowance can hold on the route a task starts on, said on the start line before its work: once per
// request and route, in plain words, and nothing on a route whose cap holds to the token (`start-notes.ts`).
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from '../core/limits.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { RouteControls } from '../workers/adapter.js';
import { recordedHarness, type TestHarness } from './fixture.js';
import { filedUnderRequest, typedLine } from './request-fixture.js';
import { advisedStart, carriedOnAsked } from './start-notes.js';
import { pausedOutcome } from './legs.js';

const ROUTE = 'some-cli';
const NOTHING = { said: '', held: '' };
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

  it('says nothing on a route whose cap holds to the token, and leaves a version hold as it is', () => {
    const h = harness(), taskId = h.task(h.line('line-1'));
    expect(started(h, taskId, { spendCap: 'hard', usage: 'during-turn' })).toBe('');
    const held = { said: '', held: 'on an untested CLI' };
    expect(advisedStart({ store: h.store, limits: () => DEFAULT_LIMITS }, { taskId, lease: { adapter: ROUTE, worker: { capability: { controls: { spendCap: 'advisory', usage: 'after-turn' } } } } }, held)).toBe(held);
    h.store.close();
  });
});

// The first-run walk, 2026-11-28: the plan card's first answer put the dial at full-auto on a CLI newer than its route's
// range; both tasks were held before their first turn, and going on took `/mode` and a `/resume` typed for each.
describe('a start held with nobody to ask carries on once the dial is where someone answers', () => {
  const HELD = pausedOutcome('on an untested CLI: some-cli 9.9.9 is newer than the versions Briefy was tested on (1.0.0). Nobody is asked here');
  const setUp = (nobody: () => boolean): { readonly h: ReturnType<typeof harness>; readonly resumed: string[]; readonly ids: { readonly held: string; readonly other: string; readonly running: string } } => {
    const h = harness(), request = h.line('line-1'), resumed: string[] = [];
    const ids = { held: h.task(request), other: h.task(request), running: h.task(request) };
    h.store.updateTask(ids.held, { state: 'paused', summary: HELD });
    h.store.updateTask(ids.other, { state: 'paused', summary: pausedOutcome('by you') });
    h.store.updateTask(ids.running, { state: 'running', summary: HELD });
    carriedOnAsked({ store: h.store, bus: h.bus, nobody, resume: (id) => resumed.push(id) });
    return { h, resumed, ids };
  };

  it('resumes the task that hold paused, and no other paused or running task', () => {
    const { h, resumed, ids } = setUp(() => false);
    h.bus.emit({ type: 'profile.changed', profile: 'auto-edits' });
    expect(resumed).toEqual([ids.held]);
    h.store.close();
  });

  it('resumes nothing while nobody is asked still, and stops listening when stopped', () => {
    let nobody = true;
    const { h, resumed, ids } = setUp(() => nobody);
    h.bus.emit({ type: 'profile.changed', profile: 'full-auto' });
    expect(resumed).toEqual([]);
    nobody = false;
    const again = carriedOnAsked({ store: h.store, bus: h.bus, nobody: () => false, resume: (id) => resumed.push(`again ${id}`) });
    again.stop();
    h.bus.emit({ type: 'profile.changed', profile: 'manual' });
    expect(resumed).toEqual([ids.held]);
    h.store.close();
  });
});
