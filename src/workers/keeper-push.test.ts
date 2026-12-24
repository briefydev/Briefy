// A push of a session with no sandbox goes only on the daemon's word, and a refusal says what makes it pass.
import { describe, expect, it, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { rawSpawn } from './fixture.js';
import { hearKeeperOn, registerKeeper } from './keeper-callbacks.js';
import { PROTOCOL } from './keeper-place.js';
import { PUSH_NOT_ASKED, pushOver } from './keeper-push.js';
import type { HeldPush, RoomPush } from './session-calls.js';

const PUSH = { at: '/repo', remote: 'origin', url: 'https://host.test/a.git', to: 'https://host.test/a.git', refs: ['refs/heads/a 1 refs/heads/a 0'], whole: true, exact: 'its digest' }, HELD = { ...PUSH, allowed: 'c-1' };
const NOBODY: Result<unknown, string> = err('the daemon has not reattached this room');

describe('a push the holder asks about', () => {
  it.each([['is let go on null', ok(null), true, null], ['is refused in the daemon’s words', ok('you said no'), true, 'you said no'],
    ['is refused where the answer is neither', ok(true), true, expect.stringMatching(/^not pushed: .*Push again/u)], ['is refused where the daemon has not taken the session up yet', NOBODY, true, expect.stringMatching(/^not pushed: the daemon has not reattached this room\. Push again/u)],
    ['is refused with no daemon, which it names, with what makes it pass', NOBODY, false, expect.stringMatching(/^not pushed: .*daemon is not running.*Open Briefy, then push again\.$/u)],
  ] as const)('%s', async (_what, said, connected, told) => {
    const ask = vi.fn(() => Promise.resolve(said)), { signal } = new AbortController();
    expect(await pushOver(ask, 'room-1', { allowed: () => Promise.resolve('c-1'), connected: () => connected })(PUSH, signal)).toEqual(told);
    expect(ask).toHaveBeenCalledWith('push', { workerId: 'room-1', push: HELD }, signal);
  });

  it('reaches the session’s own question in the daemon, and is refused where it has none', async () => {
    const asked: unknown[] = [], push: RoomPush<HeldPush> = (p) => { asked.push(p); return Promise.resolve(null); };
    const heard = async (question: { readonly push?: RoomPush<HeldPush> }): Promise<unknown> => {
      const kept = registerKeeper({ ...rawSpawn({ cwd: '/repo', onPermission: () => Promise.resolve('deny') }), workerId: 'room-1' }, { session: 's', resume: false, cli: { file: '', version: '', note: '' }, token: null, told: () => undefined, ...question });
      try { return await hearKeeperOn(PROTOCOL)('push', { workerId: 'room-1', push: HELD }); } finally { kept.unregister(); }
    };
    expect([await heard({ push }), await heard({})]).toEqual([ok(null), ok(PUSH_NOT_ASKED)]);
    expect(asked).toEqual([HELD]);
  });
});
