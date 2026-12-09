import { afterEach, expect, it, vi } from 'vitest';
import * as pid from '../pid.js';
import { ended } from './jail-fixture.js';

afterEach(() => { vi.restoreAllMocks(); });

// A zombie answers signal 0 until its parent collects it. Collected between the signal and the table reading, it has
// no row either: only a second signal says it is gone. Read as alive, a case's cleanup killed it and failed ESRCH.
it.each([
  { second: 'fails', is: true },
  { second: 'answers', is: false },
] as const)('reads a process with no table row whose second signal $second as ended: $is', ({ second, is }) => {
  vi.spyOn(pid, 'ended').mockReturnValue(false);
  const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => true).mockImplementationOnce(() => {
    if (second === 'fails') throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    return true;
  });
  expect(ended(4242)).toBe(is);
  expect(kill.mock.calls).toEqual([[4242, 0], [4242, 0]]);
});
