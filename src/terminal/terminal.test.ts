// Row 5: the terminal the video films — its keys, its page, and its hands on a real shell in a real jail.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { blank, type Grid } from '../core/cell.js';
import { ok } from '../core/result.js';
import { sleep } from '../core/time.js';
import { CLOCK_SAID, clockSaid } from '../drive/clock.js';
import { hexOf256 } from '../engine/emit.js';
import { filmShell } from '../harness/pr-term.js';
import { killGroup } from '../harness/kill-group.js';
import type { Hands } from '../drive/hands.js';
import { openTerminal } from './hands.js';
import { treeCpuMs } from './busy.js';
import { keyOf } from './keys.js';
import { cssOf, htmlOf } from './mirror.js';
import { onHost } from '../workers/jail-fixture.js';
import { unjailed } from '../workers/jail.js';
import { spawnPty } from '../workers/pty.js';

vi.mock('node:child_process', { spy: true });
vi.mock('node:os', { spy: true });
vi.mock('../workers/pty.js', { spy: true });

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const SHELL_MS = 20_000;

describe('keys', () => {
  it('names a key the way a planner writes it, and sends what a keyboard would', () => {
    expect(['Enter', 'escape', 'ctrl+c', 'Up', 'shift+tab', 'q', 'Backspace', 'alt+x', 'PageDown'].map(keyOf)).toEqual(['\r', '\u001b', '\u0003', '\u001b[A', '\u001b[Z', 'q', '\u007f', '\u001bx', '\u001b[6~']);
    expect(keyOf('the any key')).toBe('');
  });
});

describe('the goal’s line', () => {
  it('names the terminal as the hands that did the work, and a gate still reads it', () => {
    const line = clockSaid(8500, { modelMs: 4900, handsMs: 3700, calls: 0 }, 'terminal');
    expect(line).toBe('8.5 s (model 4.9 · terminal 3.7) · 0 calls');
    expect(CLOCK_SAID.test(line)).toBe(true);
  });
});

describe('the CPU clock of a process tree', () => {
  // T5 / M4 (2026-10-22): real table parsing and quiet-wait, with only OS reads and the pty replaced.
  it('counts the whole tree and holds quiet while silent descendants work', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(0);
    vi.mocked(platform).mockReturnValue('darwin');
    let descendant = '1:02:03.40';
    const read = vi.mocked(execFileSync).mockImplementation(() =>
      `43 42 ${descendant}\n99 1 9:59.99\n42 41 1:02.30\n41 1 0:01.20\n`);
    expect([treeCpuMs(41), treeCpuMs(42), treeCpuMs(43), treeCpuMs(404)]).toEqual([3_786_900, 3_785_700, 3_723_400, 0]);
    expect(read.mock.calls).toEqual(Array.from({ length: 4 }, () => ['ps', ['-Ao', 'pid=,ppid=,time='], { encoding: 'utf8' }]));
    read.mockClear();
    const kill = vi.fn(() => Promise.resolve());
    vi.mocked(spawnPty).mockReturnValue(ok({ pid: 41, write: vi.fn(), kill, resize: () => true, pause: vi.fn(), resume: vi.fn() }));
    const opening = openTerminal({ cwd: process.cwd(), env: {}, jail: unjailed(), where: 'sh', late: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(300);
    const hands = await opening;
    if (!hands.ok) throw new Error(hands.error);
    expect(read).toHaveBeenCalledTimes(2);
    try {
      read.mockClear();
      const finished = vi.fn();
      const waiting = hands.value.run([{ step: 'wait', signal: 'quiet' }]).then(finished);
      expect(read).toHaveBeenCalledOnce();
      // A silent grandchild keeps working over two full windows; the screen never changes.
      for (const sample of ['1:02:03.47', '1:02:03.54']) {
        descendant = sample;
        await vi.advanceTimersByTimeAsync(250);
        expect(finished).not.toHaveBeenCalled();
      }
      expect(read).toHaveBeenCalledTimes(3);
      // An unchanged sample releases the very same wait.
      await vi.advanceTimersByTimeAsync(250);
      await waiting;
      expect(finished.mock.calls).toEqual([[{ ok: true, value: { done: 1, error: '' } }]]);
      expect(read).toHaveBeenCalledTimes(4);
      // The quiet boundary includes exactly 60 ms of CPU, rather than requiring zero.
      const boundary = hands.value.run([{ step: 'wait', signal: 'quiet' }]);
      descendant = '1:02:03.60';
      await vi.advanceTimersByTimeAsync(250);
      expect(await boundary).toEqual({ ok: true, value: { done: 1, error: '' } });
      expect(read).toHaveBeenCalledTimes(6);
    } finally {
      hands.value.close();
    }
    expect(kill).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  /** A shell whose child spins, or sleeps: its tree's CPU time from a moment after it started, until it has passed
   *  `BUSY_MS` or `wait` is over. A spinner on a loaded machine gets a share of a core, not all of it — exactly 200 ms
   *  in 400 under the gate once (2026-09-26) — so a working program is given the time to show it; a waiting one
   *  never passes it however long it is watched. */
  const BUSY_MS = 200;
  const used = async (program: string, wait: number): Promise<number> => {
    const sh = spawn('/bin/sh', ['-c', `node -e "${program}"`], { stdio: 'ignore', detached: true });
    const { pid } = sh;
    if (pid === undefined) throw new Error('the CPU test shell has no pid');
    await sleep(300);
    const before = treeCpuMs(pid);
    for (const end = Date.now() + wait; Date.now() < end && treeCpuMs(pid) - before <= BUSY_MS; ) await sleep(50);
    const after = treeCpuMs(pid);
    await killGroup(sh, 'SIGKILL');
    return after - before;
  };

  onHost('sees a program working, and one waiting, apart — on this machine’s own process table', async () => {
    expect(await used('for (;;) {}', 5000)).toBeGreaterThan(BUSY_MS);
    expect(await used('setTimeout(() => {}, 5000)', 400)).toBeLessThan(60);
  }, SHELL_MS);
});

describe('the page', () => {
  const grid = (cells: Grid['cells']): Grid => ({ cols: cells.length, rows: 1, cells });

  it('reads every colour a cell carries: a name, the 256 table, a hex, the terminal’s own', () => {
    expect([cssOf('green'), cssOf('i1'), cssOf('i196'), cssOf('i232'), cssOf('#123456'), cssOf('')]).toEqual(['#0dbc79', '#cd3131', '#ff0000', '#080808', '#123456', '']);
    expect([hexOf256(16), hexOf256(21), hexOf256(255)]).toEqual(['#000000', '#0000ff', '#eeeeee']);
  });

  it('draws the screen as runs of one paint, the cursor inverted, the text escaped', () => {
    const cells = ['a', '<', 'b'].map((ch) => ({ ...blank(''), ch, fg: ch === 'a' ? 'red' : '' }));
    const html = htmlOf(grid(cells), { row: 0, col: 2, visible: true });
    expect(html).toContain('<span style="color:#cd3131">a</span>');
    expect(html).toContain('&lt;');
    expect(html).toContain('background:#d4d4d4">b</span>');
  });
});

describe('the hands', () => {
  /** The film's own shell (`harness/pr-term.ts filmShell`): its jail, its environment, its home. */
  const opened = async (late = new AbortController()): Promise<{ readonly hands: Awaited<ReturnType<typeof openTerminal>>; readonly late: AbortController; readonly shown: number[] }> => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-term-'));
    const shell = await filmShell(dir);
    if (!shell.ok) throw new Error(shell.error);
    const shown: number[] = [];
    const hands = await openTerminal({ cwd: dir, env: shell.value.env, jail: shell.value.jail, where: 'sh', late: late.signal, show: (g) => shown.push(g.cells.length) });
    return { hands, late, shown };
  };
  /** The hands, open. */
  const handsOn = async (late?: AbortController): Promise<Hands> => {
    const { hands } = await opened(late);
    if (!hands.ok) throw new Error(hands.error);
    return hands.value;
  };

  onHost('types a command, runs it, waits for what it prints, and reads it back — every change shown', async () => {
    const { hands, shown } = await opened();
    if (!hands.ok) throw new Error(hands.error);
    const ran = await hands.value.run([{ step: 'type', text: 'printf "Hello, %s\\n" Ada' }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'text', value: 'hello, ada' }, { step: 'expect', fact: 'text', value: 'Hello, Ada' }, { step: 'wait', signal: 'quiet' }]);
    expect(ran).toEqual({ ok: true, value: { done: 5, error: '' } });
    const look = await hands.value.look();
    expect(look.ok && look.value.text.split('\n')).toEqual(['$ printf "Hello, %s\\n" Ada', 'Hello, Ada', '$']);
    expect(shown.length).toBeGreaterThan(1);
    expect((await hands.value.navigate('https://example.com')).ok).toBe(false);
    hands.value.close();
  }, SHELL_MS);

  onHost('a check that does not hold, and a step no terminal runs, are the run’s error — not a crash', async () => {
    const hands = await handsOn();
    expect(await hands.run([{ step: 'expect', fact: 'text', value: 'Hello, Ada' }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 expect: expected text Hello, Ada, and it does not hold' } });
    expect(await hands.run([{ step: 'click', ref: 'e1' }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 click: not a step a terminal runs' } });
    hands.close();
  }, SHELL_MS);

  onHost('the jail keeps the shell to its checkout and its own home — where a program may keep a socket, as Briefy’s daemon does', async () => {
    const hands = await handsOn();
    const outside = join(homedir(), `briefy-film-escape-${String(process.pid)}`);
    await hands.run([{ step: 'type', text: `touch ${outside}` }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'idle' }]);
    const serve = `node -e "require('net').createServer().listen(require('path').join(require('os').tmpdir(), 's.sock'), function () { console.log('listening'); this.close(); })"`;
    const ran = await hands.run([{ step: 'type', text: serve }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'text', value: 'listening' }]);
    const look = await hands.look();
    // macOS's seatbelt says the one, Linux's read-only bind the other.
    expect(look.ok && /Operation not permitted|Read-only file system/u.test(look.value.text)).toBe(true);
    expect(ran).toEqual({ ok: true, value: { done: 3, error: '' } });
    hands.close();
  }, SHELL_MS);

  onHost('Ctrl+C stops a program and gives the prompt back, the way it does at a person’s keyboard', async () => {
    const hands = await handsOn();
    const ran = await hands.run([{ step: 'type', text: 'sleep 30' }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'idle' }, { step: 'key', text: 'ctrl+c' }, { step: 'type', text: 'echo "af""ter"' }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'text', value: 'after' }]);
    expect(ran).toEqual({ ok: true, value: { done: 7, error: '' } });
    const look = await hands.look();
    expect(look.ok && look.value.text).not.toContain('job control');
    hands.close();
  }, SHELL_MS);

  onHost('past its time every call is refused, and the shell ends', async () => {
    const late = new AbortController();
    const hands = await handsOn(late);
    late.abort();
    expect(await hands.run([{ step: 'key', text: 'Enter' }])).toEqual({ ok: false, error: 'the terminal ran out of time' });
    expect((await hands.look()).ok).toBe(false);
    hands.close();
  }, SHELL_MS);
});
