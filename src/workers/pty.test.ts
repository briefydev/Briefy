// The pseudo-terminal (M17 17.2; Bun's own since task row 128): a program sees a tty of the stated size, its bytes
// reach the interpreter as a screen, what the daemon types reaches it, a resize reaches it at once, a pause stops it
// and a resume lets it go on, and a kill takes the whole process group.
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { renderGrid } from '../core/cell.js';
import { sleep } from '../core/time.js';
import { createTerminal } from '../core/vt.js';
import { workerEnv } from './env.js';
import { jailedAt, tempDir, until } from './fixture.js';
import { unjailed, type Jail } from './jail.js';
import { spawnPty, stopProcess, type Pty } from './pty.js';
import { ended, onHost, signalPid } from './jail-fixture.js';

const SIZE = { cols: 40, rows: 6 };
const WAIT_MS = 8000;
/** A Ctrl+C that works lands in well under this; one that does not leaves `sleep` running for all of it. */
const INTERRUPT_MS = 3000;
const CTRL_C = '\u0003';
/** Long enough for bytes already on their way to have arrived. */
const SETTLE_MS = 150;
const alive = (pid: number): boolean => !ended(pid);

type Running = { readonly pty: Pty; readonly seen: () => string; readonly ended: () => { code: number | null; said: string } | null };

/** `script` run by `/bin/sh` on a terminal of `SIZE`, in the jail `jailOf` gives its folder: everything it has written
 *  (each chunk handed to `also` too), and how it ended. */
const shOnPty = async (script: string, o: { readonly jailOf?: (cwd: string) => Jail; readonly also?: (bytes: string) => void } = {}): Promise<Running> => {
  const cwd = await tempDir();
  let seen = '';
  let ended: { code: number | null; said: string } | null = null;
  const pty = spawnPty({
    file: '/bin/sh',
    args: ['-c', script],
    cwd,
    env: workerEnv(),
    jail: (o.jailOf ?? (() => unjailed()))(cwd),
    size: SIZE,
    onData: (bytes) => {
      seen += bytes;
      o.also?.(bytes);
    },
    onExit: (code, said) => {
      ended = { code, said };
    },
  });
  if (!pty.ok) throw new Error(pty.error);
  return { pty: pty.value, seen: () => seen, ended: () => ended };
};

/** Killed: its end is said, and nothing of it is left. */
const killedAndGone = async (r: Running): Promise<void> => {
  await r.pty.kill();
  expect(await until(() => r.ended() !== null, WAIT_MS)).toBe(true);
  expect(alive(r.pty.pid)).toBe(false);
};

/** Ctrl+C typed into the terminal, and whether the program on it stopped. A program a background job started
 *  inherits SIGINT ignored, so this was false for every program on every pty (2026-09-24, unfixed until 09-26). */
const stopsOnCtrlC = async (jailOf: (cwd: string) => Jail): Promise<boolean> => {
  const r = await shOnPty('echo ready; exec sleep 30', { jailOf });
  expect(await until(() => r.seen().includes('ready'), WAIT_MS)).toBe(true);
  r.pty.write(CTRL_C);
  const stopped = await until(() => r.ended() !== null, INTERRUPT_MS);
  await r.pty.kill();
  return stopped;
};

describe('a program on a pseudo-terminal', () => {
  onHost('sees a tty of the stated size, paints the grid, reads what is typed, and dies with its group', async () => {
    const term = createTerminal(SIZE);
    const r = await shOnPty('printf "size=%s\\n" "$(stty size)"; tty >/dev/null && echo tty=yes; read -r line; echo "got:$line"; printf "\\033[31mred\\033[0m\\n"; sleep 30', {
      also: (bytes) => {
        term.write(bytes);
      },
    });
    const text = (): string => renderGrid(term.grid()).join('\n');
    expect(await until(() => text().includes('tty=yes'), WAIT_MS)).toBe(true);
    expect(text()).toContain('size=6 40');
    r.pty.write('hello\r');
    expect(await until(() => text().includes('got:hello'), WAIT_MS)).toBe(true);
    expect(await until(() => text().includes('red'), WAIT_MS)).toBe(true);
    await killedAndGone(r);
  });

  onHost('hands the program the bytes typed exactly, a byte no text can carry included', async () => {
    const r = await shOnPty('stty raw -echo; echo ready; head -c 6 | od -An -tx1; sleep 30');
    expect(await until(() => r.seen().includes('ready'), WAIT_MS)).toBe(true);
    r.pty.write(Uint8Array.from([0x1b, 0x5b, 0x4d, 0x20, 0xb7, 0x24]));
    expect(await until(() => r.seen().replace(/\s+/gu, ' ').includes('1b 5b 4d 20 b7 24'), WAIT_MS)).toBe(true);
    await killedAndGone(r);
  });

  onHost('stops the program on Ctrl+C, as a terminal does', async () => {
    expect(await stopsOnCtrlC(() => unjailed())).toBe(true);
  });

  onHost('stops the program on Ctrl+C inside the jail too', async () => {
    expect(await stopsOnCtrlC(jailedAt)).toBe(true);
  });

  // Task row 122: Claude Code, killed on a switch, wrote its session's last lines a second after the kill returned —
  // into the home the room had set aside by then, so the next CLI's home held them.
  onHost('is ended, on a kill, only once the program has done ending', async () => {
    const last = join(await tempDir(), 'last-words');
    const r = await shOnPty(`trap 'sleep 0.4; echo said > ${last}; exit 0' TERM HUP; echo ready; while :; do sleep 0.05; done`);
    await sleep(SETTLE_MS * 2);
    await r.pty.kill();
    expect(existsSync(last)).toBe(true);
  });
});

// Front-door E4 (D18): a stop sent after the program ended could reach whatever took its number — `kill(-pid)` hits the
// group that leads it next. A program that has ended is signalled nothing.
describe('a stop for a program that has already ended', () => {
  it('signals nothing, since its number may be another process by now, and still ends what it was writing to', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    let eof = 0;
    try {
      await stopProcess(424_242, Promise.resolve(), () => { eof += 1; });
      expect(kill.mock.calls.filter(([target]) => Math.abs(target) === 424_242)).toEqual([]);
      expect(eof).toBe(1);
    } finally {
      kill.mockRestore();
    }
  });
});

describe('a flood met by the program waiting (task row 128)', () => {
  onHost('ends background group members even when the terminal program exits by itself', async () => {
    const r = await shOnPty(`(trap '' HUP TERM; echo child=$$; while :; do sleep 1; done) & echo background=$!; sleep 0.1; exit 0`);
    let child: number | undefined;
    try {
      expect(await until(() => r.ended() !== null, WAIT_MS)).toBe(true);
      child = Number(/background=(\d+)/u.exec(r.seen())?.[1]);
      expect(Number.isSafeInteger(child) && child > 1).toBe(true);
      expect(await until(() => ended(child), WAIT_MS)).toBe(true);
    } finally {
      await r.pty.kill();
      if (child !== undefined && Number.isSafeInteger(child) && child > 1 && !ended(child)) signalPid(child, 'SIGKILL');
    }
  });

  onHost('writes nothing while paused, goes on once resumed, and a kill ends it paused or not', async () => {
    const r = await shOnPty('i=0; while :; do i=$((i+1)); echo "n$i"; sleep 0.02; done');
    expect(await until(() => r.seen().includes('n5'), WAIT_MS)).toBe(true);
    r.pty.pause();
    await sleep(SETTLE_MS);
    const at = r.seen().length;
    await sleep(SETTLE_MS * 2);
    expect(r.seen().length).toBe(at);
    r.pty.resume();
    expect(await until(() => r.seen().length > at, WAIT_MS)).toBe(true);
    r.pty.pause();
    await killedAndGone(r);
  });

  onHost('tells the program its new size at once', async () => {
    const r = await shOnPty(`trap 'echo "w=$(stty size)"' WINCH; echo ready; while :; do sleep 0.05; done`);
    expect(await until(() => r.seen().includes('ready'), WAIT_MS)).toBe(true);
    expect(r.pty.resize({ cols: 50, rows: 9 })).toBe(true);
    expect(await until(() => r.seen().includes('w=9 50'), WAIT_MS)).toBe(true);
    await r.pty.kill();
  });
});

/** A daemon that opens a terminal and is gone at once, as a killed one is: no close, no kill. The program's pid. */
const openedThenGone = (cwd: string): number => {
  const code = [
    `const { spawnPty } = await import(${JSON.stringify(join(import.meta.dirname, 'pty.ts'))});`,
    `const { unjailed } = await import(${JSON.stringify(join(import.meta.dirname, 'jail.ts'))});`,
    `const r = spawnPty({ file: '/bin/sh', args: ['-c', 'exec sleep 300'], cwd: ${JSON.stringify(cwd)}, env: { PATH: process.env.PATH ?? '' }, jail: unjailed(), size: { cols: 20, rows: 4 }, onData: () => {}, onExit: () => {} });`,
    `console.log(r.ok ? r.value.pid : 0);`,
    'process.exit(0);',
  ].join('\n');
  return Number(execFileSync(process.execPath, ['-e', code], { encoding: 'utf8' }).trim());
};

describe('a terminal whose daemon is gone (task rows 86 and 128)', () => {
  // Its end closes the pty and the program is hung up, as by any terminal: nothing of it is left for launchd to hold
  // (nine shell-and-cat pairs, up to six days old, on 2026-10-07, when the pty was script's behind a FIFO).
  onHost('takes its program with it', async () => {
    const program = openedThenGone(await tempDir());
    expect(program).toBeGreaterThan(0);
    expect(await until(() => !alive(program), WAIT_MS)).toBe(true);
  });
});
