// The boot line on the stream it is written to (row 41): `briefy say "hi" 2>&1 | od -c` showed `\r 033 [ 2 K`
// glued in front of the answer, because the line was cleared on every stream and ended on none.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { bootWriter } from './boot-line.js';
import * as reload from './client-reload.js';
import * as homes from './core/paths.js';
import { ok } from './core/result.js';
import { fakeTerm } from './engine/fake.js';
import * as loop from './engine/loop.js';
import { createSession } from './engine/session.js';
import { fakeClient } from './evals/frame-fixture.js';
import * as updates from './freshen.js';
import * as install from './harness/install.js';
import { openClient } from './open.js';
import * as daemon from './start.js';
import { capsLine } from './ui/caps.js';

vi.mock('node:fs/promises', { spy: true });

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Everything a boot writes on a stream that is a terminal or is not: the line, two beats of the wave, the end. */
const booted = (o: { readonly tty: boolean }): string => {
  const written: string[] = [];
  const line = bootWriter({ isTTY: o.tty, write: (s: string) => written.push(s) }, { TERM: 'xterm-256color' });
  line.start();
  line.tick(1);
  line.tick(2);
  line.done();
  return written.join('');
};

describe('the boot line', () => {
  it('keeps the blank-screen permission hint until the first paint reports ready', async () => {
    const { client } = fakeClient(() => null);
    // Bypass the real home/tty preflight; all daemon and file reads use stand-ins.
    vi.spyOn(homes, 'homeUnusable').mockReturnValue('stand-in home');
    vi.spyOn(reload, 'readClientReload').mockResolvedValue(undefined);
    vi.spyOn(daemon, 'connectOrStart').mockResolvedValue(ok(client));
    vi.spyOn(updates, 'freshen').mockResolvedValue({ client, restarted: false, note: null });
    vi.spyOn(install, 'otherCopy').mockReturnValue(null);
    vi.mocked(readFile).mockResolvedValue('');
    vi.useFakeTimers();
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    for (const ready of [false, true]) {
      const run = vi.spyOn(loop, 'runClient').mockImplementation((props) => {
        if (ready) props.onReady?.();
        return { state: createSession(props, { cols: 120, rows: 40 }).state, frame: () => [], plan: () => [], regionAt: () => null, flush: () => undefined, quit: () => undefined, done: Promise.resolve(), parting: () => '' };
      });
      stderr.mockClear();
      await openClient({}, fakeTerm({ cols: 120, rows: 40 }));
      vi.runOnlyPendingTimers();
      const caps = run.mock.calls.at(-1)?.[0].caps;
      expect(stderr.mock.calls.map(([bytes]) => bytes)).toEqual(ready ? [] : [
        `briefy: nothing has drawn yet — ${caps === undefined ? '' : capsLine(caps)}\nif the screen stays blank, your terminal may be waiting on a permission prompt; run \`briefy doctor\`.\n`,
      ]);
    }
  });

  it('on a pipe or a file: one plain line ending in a newline, and never a \\r or an escape', () => {
    const all = booted({ tty: false });
    expect(all).toBe('starting the daemon for this repo…\n');
    expect(all.includes('\u001b')).toBe(false);
    expect(all.includes('\r')).toBe(false);
  });

  it('on a terminal: the moving line, and the row cleared once the daemon answers', () => {
    const all = booted({ tty: true });
    expect(all.startsWith('starting the daemon for this repo…')).toBe(true);
    expect(all.endsWith('\r\u001b[2K')).toBe(true);
  });
});
