// The jail and a worker's own terminal (M17 17.2, R20 review): the profile admits ioctls on the one tty the
// wrapper learns and on /dev/tty, and on nothing else under /dev; the wrapper is a shell that asks its tty. A command
// reads and writes its own terminal, and no other.
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORKER } from '../core/budgets.js';
import { workerEnv } from './env.js';
import { jailedAt, tempDir, until } from './fixture.js';
import { detectedJail, jailFor, seatbeltProfile, unjailed, type Jail } from './jail.js';
import { insideJail, onHost } from './jail-fixture.js';
import { isTerminal } from './jail-tty.js';
import { spawnPty, type Pty } from './pty.js';
import { runCommand } from './raw-tools.js';

const spec = { backend: 'seatbelt' as const, worktree: '/tmp/wt', writable: [], net: 'none' as const, home: homedir(), denied: [], guarded: [], vendor: [] };

describe('the jail and the tty', () => {
  it('admits ioctls on the marked tty and /dev/tty only, never on all of /dev, and never a pseudo-terminal', () => {
    const profile = seatbeltProfile(spec);
    expect(profile).toContain('(allow file-ioctl (literal "/dev/__briefy_tty__") (literal "/dev/tty"))');
    expect(profile).not.toContain('file-ioctl (subpath');
    expect(profile).not.toContain('pseudo-tty');
    const own = '(deny file-read-data file-write* (require-all (regex "^/dev/[pt]ty[p-w][0-9a-f]+$") (require-not (literal "/dev/__briefy_tty__")) (require-not (extension "com.apple.sandbox.pty"))))';
    const shared = seatbeltProfile({ ...spec, scratch: '/tmp/scratch', shared: ['/opt/notes'] }).split('\n');
    // The rule on terminals is the last on files that allows or closes them.
    expect(shared).toContain(own);
    expect(shared.slice(shared.indexOf(own)).filter((rule) => rule.startsWith('(allow file-'))).toEqual([]);
  });

  it('wraps a command on its own tty through a shell that learns the tty and writes it into the profile', () => {
    const jail = jailFor(spec);
    const on = jail.wrapOnTty('/bin/echo', ['hi']);
    // The scheduler step comes first (`nice -n N`), then the shell that learns the tty: zsh is told it ($TTY) where it
    // is, sh asks tty(1) — one process more on every open (task row 128).
    const zsh = existsSync('/bin/zsh');
    expect(on.file).toBe('nice');
    expect(on.args.slice(0, 3)).toEqual(['-n', String(WORKER.niceness), zsh ? '/bin/zsh' : '/bin/sh']);
    expect(on.args[4]).toContain(zsh ? '$TTY' : '$(tty)');
    expect(zsh ? on.args[6] : on.args[4]).toContain('/dev/__briefy_tty__');
    expect(on.args.slice(-2)).toEqual(['/bin/echo', 'hi']);
    expect(unjailed().wrapOnTty('/bin/echo', ['hi'])).toEqual({ file: '/bin/echo', args: ['hi'] });
  });
});

/** bubblewrap's /dev has no name for a terminal opened outside it, the command's own included. */
const onMac = it.runIf(process.platform === 'darwin' && !insideJail());
const SIZE = { cols: 40, rows: 6 };
const WAIT_MS = 8000;
/** The name `tty(1)` says, on a line of its own. */
const NAMED = /^terminal=(\/dev\/\S+)/mu;

/** `script` on a terminal of its own in `jail`, once it has said its terminal's name; `seen` is all it wrote. */
const onTerminal = async (cwd: string, jail: Jail, script: string): Promise<{ readonly pty: Pty; readonly name: string; readonly seen: () => string }> => {
  let seen = '';
  const pty = spawnPty({ file: '/bin/sh', args: ['-c', `echo "terminal=$(tty)"; ${script}`], cwd, env: workerEnv(), jail, size: SIZE, onData: (bytes) => { seen += bytes; }, onExit: () => undefined });
  if (!pty.ok) throw new Error(pty.error);
  if (!(await until(() => NAMED.test(seen), WAIT_MS))) { await pty.value.kill(); throw new Error(`no terminal was named: ${seen}`); }
  return { pty: pty.value, name: NAMED.exec(seen)?.[1] ?? '', seen: () => seen };
};

/** All that `script` wrote on a terminal of its own in `jail`, once it said `ended`. */
const saidOn = async (cwd: string, jail: Jail, script: string): Promise<string> => {
  const own = await onTerminal(cwd, jail, `${script}; echo ended; sleep 30`);
  try {
    expect(await until(() => own.seen().includes('ended'), WAIT_MS)).toBe(true);
    return own.seen();
  } finally { await own.pty.kill(); }
};

/** `tries` with the name of a terminal opened outside its sandbox, which then still has its own size and its own words alone. */
const besideAnother = async (tries: (cwd: string, outside: string) => Promise<void>): Promise<void> => {
  const cwd = await tempDir(), { pty, name, seen } = await onTerminal(cwd, unjailed(), 'read -r typed; echo "kept:$typed"; stty size; sleep 30');
  try {
    await tries(cwd, name);
    pty.write('mine\r');
    expect(await until(() => seen().includes('6 40'), WAIT_MS)).toBe(true);
    expect(seen()).toContain('kept:mine');
    expect(seen()).not.toContain('from-the-sandbox');
  } finally { await pty.kill(); }
};

describe('a command and the terminals of this machine', () => {
  it.each(['/dev/ttys001', '/dev/ttyp0', '/dev/ptyp0', '/dev/pts/3', '/dev/tty1'])('closes %s to the file tools of a CLI outside the sandbox', (terminal) => {
    const { rules } = jailFor(spec);
    expect([rules.reads(terminal), rules.writes(terminal)]).toEqual([false, false]);
  });

  it.each(['/dev/null', '/dev/tty', '/dev/random', '/dev/cu.usbserial-1', '/dev/tty.usbserial-1', '/dev/ttyS0', '/dev/ttyUSB0'])('counts %s as no other terminal', (device) => {
    expect(isTerminal(device)).toBe(false);
  });

  it('leaves /dev/null and a serial port open to those file tools', () => {
    const { rules } = jailFor(spec);
    expect(['/dev/null', '/dev/cu.usbserial-1'].map((device) => [rules.reads(device), rules.writes(device)])).toEqual([[true, true], [true, true]]);
  });

  // Seatbelt's rule on macOS; on Linux each sandbox has a /dev of its own, with its own pseudo-terminals.
  onHost('leaves a terminal opened outside its sandbox as it is: not read, not written, not resized', () => besideAnother(async (cwd, outside) => {
    const tried = async (line: string): Promise<boolean> => (await runCommand(cwd, line, jailedAt(cwd))).ok;
    expect(await tried('echo here > /dev/null')).toBe(true);
    expect(await tried(`echo from-the-sandbox > ${outside}`)).toBe(false);
    expect(await tried(`stty rows 9 cols 9 < ${outside}`)).toBe(false);
    expect(await tried(`exec 3< ${outside}`)).toBe(false);
  }));

  onMac('reads, writes and sizes its own terminal, by its name and as /dev/tty', async () => {
    const cwd = await tempDir();
    const own = await onTerminal(cwd, jailedAt(cwd), 'echo by-name > "$(tty)"; echo by-tty > /dev/tty; read -r a < "$(tty)"; echo "got:$a"; read -r b < /dev/tty; echo "then:$b"; stty size < /dev/tty; stty rows 9 cols 50; stty size; sleep 30');
    try {
      expect(await until(() => own.seen().includes('by-tty'), WAIT_MS)).toBe(true);
      expect(own.seen()).toContain('by-name');
      own.pty.write('one\r');
      expect(await until(() => own.seen().includes('got:one'), WAIT_MS)).toBe(true);
      own.pty.write('two\r');
      expect(await until(() => own.seen().includes('9 50'), WAIT_MS)).toBe(true);
      expect(own.seen()).toContain('then:two');
      expect(own.seen()).toContain('6 40');
    } finally { await own.pty.kill(); }
  });

  onMac('leaves another terminal as it is, from a command on its own', () => besideAnother(async (cwd, outside) => {
    const tried = [`echo from-the-sandbox > ${outside}`, `stty rows 9 cols 9 < ${outside}`, `(exec 3< ${outside})`].map((line, i) => `if ${line}; then echo "${String(i)}:open"; else echo "${String(i)}:closed"; fi`).join('; ');
    expect((await saidOn(cwd, jailedAt(cwd), tried)).match(/\d:(?:open|closed)/gu)).toEqual(['0:closed', '1:closed', '2:closed']);
  }));

  onMac('keeps a guarded path as it is spelled, one with the mark for the terminal in its name too', async () => {
    const cwd = await tempDir(), marked = resolve(cwd, 'dev', '__briefy_tty__');
    mkdirSync(marked, { recursive: true });
    const jail = detectedJail({ worktree: cwd, writable: [], guarded: [marked], vendor: [], net: 'none', home: homedir(), denied: [] });
    if (!jail.ok) throw new Error(jail.error);
    await saidOn(cwd, jail.value, 'echo beside > beside; echo x > dev/__briefy_tty__/x');
    expect([existsSync(resolve(cwd, 'beside')), existsSync(resolve(marked, 'x'))]).toEqual([true, false]);
  });

  onMac('gives Node its terminal as standard input', async () => {
    const cwd = await tempDir();
    const own = await onTerminal(cwd, jailedAt(cwd), `exec node -e 'process.stdin.setRawMode(true); console.log("raw=" + process.stdin.isRaw); process.stdin.once("data", (typed) => { console.log("typed=" + typed); process.exit(0); })'`);
    try {
      expect(await until(() => own.seen().includes('raw=true'), WAIT_MS)).toBe(true);
      own.pty.write('k');
      expect(await until(() => own.seen().includes('typed=k'), WAIT_MS)).toBe(true);
    } finally { await own.pty.kill(); }
  });

  // A case left out reads as green, so on GitHub's macOS machine each is named with what came of it.
  it.runIf(process.platform === 'darwin' && process.env['CI'] === 'true')('ran every case above on GitHub’s macOS machine', ({ task }) => {
    const cases = (task.suite?.tasks ?? []).filter((t) => t !== task).map((t) => `${t.mode} ${t.result?.state ?? 'none'}: ${t.name}`);
    process.stdout.write(`terminals on macOS:\n${cases.join('\n')}\n`);
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.filter((said) => !said.startsWith('run pass: '))).toEqual([]);
  });
});
