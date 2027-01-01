// A daemon older than this client while agents work (task row 128): it is asked to restart at their next safe point,
// and one too old to know how is left to finish them, as before.
import { describe, expect, it } from 'vitest';
import { err } from './core/result.js';
import { boardRow } from './evals/board-fixture.js';
import { fakeClient } from './evals/frame-fixture.js';
import { freshen } from './freshen.js';
import { buildStamp } from './harness/install.js';

const SAID = 'the daemon restarts once every agent is between turns';
const busy = { build: 'an older build', board: [boardRow(1, 'running')], env: {}, start: () => Promise.resolve(err('never started here')) };

describe('a newer briefy while agents work (task row 128)', () => {
  it('asks the daemon to restart at their next safe point, and says so', async () => {
    const fake = fakeClient((method) => (method === 'daemon.update' ? SAID : null));
    const fresh = await freshen({ client: fake.client, ...busy });
    expect(fake.calls).toEqual(['daemon.timers', 'daemon.update']);
    expect([fresh.restarted, fresh.note]).toEqual([false, `a newer briefy is installed: ${SAID}`]);
  });

  it('leaves a daemon too old to know how to finish its tasks', async () => {
    const fake = fakeClient(() => null, (method) => (method === 'daemon.update' ? 'unknown method' : null));
    const fresh = await freshen({ client: fake.client, ...busy });
    expect(fresh.note).toContain('run briefy again when they finish');
  });

  it('leaves the old daemon while a chat reminder is due within the hour, and says when', async () => {
    const due = Date.now() + 30 * 60_000;
    const fake = fakeClient((method) => (method === 'daemon.timers' ? [{ repo: 'app', prompt: 'look at the deploy', when: '15:30', due }, { repo: 'app', prompt: 'stand-up', when: '0 9 * * 1-5', due: null }] : null));
    let started = 0;
    const fresh = await freshen({ client: fake.client, ...busy, board: [], start: () => { started += 1; return busy.start(); } });
    expect(fake.calls).toEqual(['daemon.timers']);
    expect([fresh.restarted, started, fresh.note]).toEqual([false, 0, 'a newer briefy is installed, but a chat reminder is due at 15:30: run briefy again after it']);
  });

  it('never restarts a daemon built after this copy: an install updated itself while this window was open', async () => {
    const fake = fakeClient(() => null);
    const fresh = await freshen({ client: fake.client, ...busy, build: String(Number(buildStamp()) + 1000), board: [] });
    expect(fake.calls).toEqual([]);
    expect([fresh.restarted, fresh.note]).toEqual([false, 'briefy was updated since this window opened: run briefy again for the new one']);
  });
});

// S127 (2026-10-15): a client opened in `dev/ao` — a repo the daemon had never seen, nothing on its board — stopped
// daemon 51483 while it ran 3 workers for another repo, and started a second daemon that swept them.
describe('a newer briefy opened in a quiet repo while another repo works', () => {
  const repo = (name: string, running: number) => ({ repo: `/Users/dev/${name}`, name, attached: true, tasks: running, counts: { running, 'needs you': 0 } });

  // A daemon too busy to answer in time, or one whose answer cannot be read, has not said it is idle.
  const held = [{ id: '12', repo: 'Briefy', doing: 'running' }];
  it.each([
    ['holds a worker in another repo', fakeClient((method) => (method === 'daemon.held' ? held : method === 'daemon.update' ? SAID : null)), ['daemon.timers', 'daemon.held', 'daemon.update']],
    ['refuses daemon.held', fakeClient((method) => (method === 'daemon.update' ? SAID : null), (method) => (method === 'daemon.held' ? 'timed out' : null)), ['daemon.timers', 'daemon.held', 'daemon.update']],
    ['answers daemon.held with nothing readable', fakeClient((method) => (method === 'daemon.held' ? 'not a list' : method === 'daemon.update' ? SAID : null)), ['daemon.timers', 'daemon.held', 'daemon.update']],
    // One too old to name them is counted by its lanes, as every daemon was before.
    ['is too old to name them, and its lanes hold tasks in another repo', fakeClient((method) => (method === 'repos.list' ? [repo('ao', 0), repo('Briefy', 3)] : method === 'daemon.update' ? SAID : null), (method) => (method === 'daemon.held' ? 'unknown method: daemon.held' : null)), ['daemon.timers', 'daemon.held', 'repos.list', 'daemon.update']],
  ])('asks a daemon that %s to restart at a safe point, and never stops it or starts another', async (_, fake, calls) => {
    let started = 0;
    const fresh = await freshen({ client: fake.client, ...busy, board: [], start: () => { started += 1; return busy.start(); } });
    expect(fake.calls).toEqual(calls);
    expect([fresh.restarted, started, fresh.note]).toEqual([false, 0, `a newer briefy is installed: ${SAID}`]);
  });
});
