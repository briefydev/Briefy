// A worker starts open only where everything it takes holds: each input alone turned away from that is the sandbox.
import { afterEach, describe, expect, it } from 'vitest';
import { capabilityNamed } from '../evals/kit.js';
import { holdSettings, settingPatchSchema } from '../core/setting.js';
import { opensOn } from './sandbox-for.js';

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

  it('is not a client’s to set', () => {
    expect(settingPatchSchema.parse({ ownWork: 'open', coauthor: 'on' })).toEqual({ coauthor: 'on' });
  });
});
