// A chat shell line ends with the daemon that runs it, and only then (review of task #2651): a line that ends by itself
// leaves what it started in the background alone, a line still waiting at shutdown says it never ran, and a line a
// crashed daemon left running is named at the next boot.
import { describe, expect, it } from 'vitest';
import { attempt } from '../core/result.js';
import { sleep } from '../core/time.js';
import { tempDir } from '../workers/fixture.js';
import { ended, onHost, signalPid } from '../workers/jail-fixture.js';
import { freshStore, recording } from './fixture.js';
import { afterRestart } from './restart.js';
import { createShellTurns, runShell } from './shell.js';

const REPO = '/repo';

describe('a chat shell line and the daemon', () => {
  // `!nohup server >/dev/null 2>&1 &` lived on after its line before lines were owned; an exit hook then killed it the
  // moment sh exited. `sleep 600 &` keeps the pipe as well: the line still ends with its sh, and the job lives on.
  onHost.each([
    ['nohup sleep 600 >/dev/null 2>&1 & echo $!', 'with its output elsewhere'],
    ['sleep 600 & echo $!', 'holding the line’s pipe'],
  ])('leaves `%s` running once its line ends by itself (%s)', async (command) => {
    const stop = new AbortController();
    const ran = await runShell(await tempDir(), command, undefined, { signal: stop.signal });
    const pid = Number(ran.output.trim());
    try {
      expect(ran.ok).toBe(true);
      await sleep(200);
      expect(ended(pid)).toBe(false);
    } finally { attempt(() => signalPid(pid, 'SIGKILL')); }
  });

  it('records a line that waited past shutdown as stopped, and refuses it', async () => {
    const { bus, seen } = recording();
    const shells = createShellTurns({ cwd: REPO, bus });
    await shells.close();
    expect(await shells.run({ turnId: 't2', input: '!echo queued', door: 'here' })).toEqual({ ok: false, error: 'Chat stopped' });
    expect(seen.flatMap((e) => (e.type === 'turn.error' ? [[e.turnId, e.message]] : []))).toEqual([['t2', 'Stopped at daemon shutdown: !echo queued']]);
  });

  it('names at boot each shell line a crashed daemon left without a result, and no line that ended', () => {
    const store = freshStore();
    const { bus } = recording(store);
    // An earlier boot ended its own t3 and t4: turn ids count from t0 again in every boot, and `!` lines all call 'shell'.
    bus.emit({ type: 'tool.called', turnId: 't3', callId: 'shell', name: 'shell', input: { command: 'pwd' } });
    bus.emit({ type: 'turn.error', turnId: 't3', message: 'cancelled' });
    bus.emit({ type: 'tool.called', turnId: 't4', callId: 'shell', name: 'shell', input: { command: 'date' } });
    bus.emit({ type: 'tool.result', turnId: 't4', callId: 'shell', name: 'shell', output: 'today', ms: 0 });
    // Ended with its result; and a call whose turn ended without one (a vendor's own call the turn stopped first).
    bus.emit({ type: 'tool.called', turnId: 't1', callId: 'shell', name: 'shell', input: { command: 'ls' } });
    bus.emit({ type: 'tool.result', turnId: 't1', callId: 'shell', name: 'shell', output: 'a', ms: 0 });
    bus.emit({ type: 'tool.called', turnId: 't2', callId: 'c1', name: 'shell', input: { command: 'make' } });
    bus.emit({ type: 'turn.error', turnId: 't2', message: 'cancelled' });
    // The daemon died under these two.
    bus.emit({ type: 'tool.called', turnId: 't3', callId: 'c2', name: 'read_file', input: { path: 'a' } });
    bus.emit({ type: 'tool.called', turnId: 't3', callId: 'c3', name: 'shell', input: { command: 'npm run dev' } });
    bus.emit({ type: 'tool.called', turnId: 't4', callId: 'shell', name: 'shell', input: { command: 'sleep 600' } });
    const after = recording(store);
    afterRestart(store, after.bus, REPO, undefined);
    expect(after.seen.flatMap((e) => (e.type === 'turn.error' ? [[e.turnId, e.message]] : []))).toEqual([
      ['t3', 'Stopped at daemon restart: npm run dev'],
      ['t4', 'Stopped at daemon restart: sleep 600'],
    ]);
    const again = recording(store);
    afterRestart(store, again.bus, REPO, undefined);
    expect(again.seen.filter((e) => e.type === 'turn.error')).toEqual([]);
    store.close();
  });
});
