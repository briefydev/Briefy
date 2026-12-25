// A worker starts open only where everything it takes holds: each input alone turned away from that is the sandbox.
import { afterEach, describe, expect, it } from 'vitest';
import { capabilityNamed } from '../evals/kit.js';
import { seedStore } from '../memory/fixture.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { holdSettings, settingPatchSchema } from '../core/setting.js';
import { forRepo } from '../memory/store-repo.js';
import { err, ok } from '../core/result.js';
import type { WorkerAdapter } from './adapter.js';
import { couldOpen, opensOn } from './sandbox-for.js';

const REPO = '/repo';
const POOL: Parameters<typeof opensOn>[0] = { jail: 'seatbelt', repo: REPO, traced: (id) => id === '1' };
const CLI = capabilityNamed('claude-code', 'plan');
const START: Parameters<ReturnType<typeof opensOn>>[0] = { adapter: { capability: { ...CLI, mayOpen: true } }, taskId: '1', mode: 'implement' };

afterEach(() => { holdSettings({}); });

describe('whether a worker starts open', () => {
  it('is so for the user’s own work, on an adapter that may open, where their setting opens it', () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    expect(opensOn(POOL)(START)).toBe(true);
  });

  it.each<{ readonly but: string; readonly pool?: Partial<typeof POOL>; readonly start?: Partial<typeof START>; readonly setting?: 'sandbox' | null }>([
    { but: 'the machine confines nothing', pool: { jail: 'off' } },
    { but: 'the setting is another project’s', pool: { repo: '/other' } },
    { but: 'the task is not known to be theirs', pool: { traced: () => false } },
    { but: 'its adapter does not say it may', start: { adapter: { capability: CLI } } },
    { but: 'it is a room', start: { room: {} } },
    { but: 'it is a review', start: { mode: 'review' } },
    { but: 'it answers from the checkout', start: { answer: true } },
    { but: 'it is a spare, with no task', pool: { traced: () => true }, start: { taskId: null } },
    { but: 'the setting is the sandbox', setting: 'sandbox' },
    { but: 'nothing is set', setting: null },
  ])('is not where $but', ({ pool, start, setting }) => {
    holdSettings(setting === null ? {} : { [REPO]: { ownWork: setting ?? 'open' } });
    expect(opensOn({ ...POOL, ...pool })({ ...START, ...start })).toBe(false);
  });

  it('is not where nobody tells the pool whose work it is', () => {
    holdSettings({ [REPO]: { ownWork: 'open' } });
    expect(opensOn({ jail: 'seatbelt', repo: REPO })(START)).toBe(false);
  });

  it('stays the sandbox for work that could not open as it was filed, whatever is set since', () => {
    const store = seedStore([]), own = ownWorkIn(() => store, () => undefined), here = forRepo(store, REPO, REPO, () => couldOpen({ jail: ok('seatbelt'), repo: REPO, adapters: () => [START.adapter] }));
    const filed = (): string => { const id = here.addTaskFrom(own.asPerson({ kind: 'typed', ref: 't1' }), 'tidy the parser', 'implement'); if (!id.ok) throw id.error; return id.value; };
    const opens = (taskId: string): boolean => opensOn({ ...POOL, traced: (id) => own.traced(id) && own.ownContext(id) })({ ...START, taskId });
    holdSettings({ [REPO]: { ownWork: 'sandbox' } });
    const before = filed();
    holdSettings({ [REPO]: { ownWork: 'open' } });
    const since = filed();
    expect([before, since].map((id) => [own.ownContext(id), opens(id)])).toEqual([[false, false], [true, true]]);
    // Set back, nothing opens, and what the work's workers are told stays as it was settled.
    holdSettings({ [REPO]: { ownWork: 'sandbox' } });
    expect([before, since].map((id) => [own.ownContext(id), opens(id)])).toEqual([[false, false], [true, false]]);
    store.close();
  });

  it('is possible in a repo where the machine confines, the setting opens and an adapter there may, one signed in to since included', () => {
    const there: Pick<WorkerAdapter, 'capability'>[] = [START.adapter], here = (jail: Parameters<typeof couldOpen>[0]['jail']): readonly boolean[] => [REPO, '/other'].map((repo) => couldOpen({ jail, repo, adapters: () => there }));
    expect(here(ok('bwrap'))).toEqual([false, false]);
    holdSettings({ [REPO]: { ownWork: 'open' } });
    expect([here(ok('bwrap')), here(ok('off')), here(err('no jail here'))]).toEqual([[true, false], [false, false], [false, false]]);
    there.splice(0, 1, { capability: CLI });
    expect(here(ok('bwrap'))).toEqual([false, false]);
    there.push(START.adapter);
    expect(here(ok('bwrap'))).toEqual([true, false]);
  });

  it('is not a client’s to set', () => {
    expect(settingPatchSchema.parse({ ownWork: 'open', coauthor: 'on' })).toEqual({ coauthor: 'on' });
  });
});
