// The jail and a worker's own terminal (M17 17.2, R20 review): the profile admits ioctls on the one tty the
// wrapper learns, on /dev/tty and on a pseudo-terminal the jail opened, and on nothing else under /dev; the wrapper is a
// shell that asks its tty. A command reads and writes its own terminal and those its jail opened, and no other.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORKER } from '../core/budgets.js';
import { workerEnv } from './env.js';
import { jailedAt, tempDir, until } from './fixture.js';
import { detectedJail, jailFor, seatbeltProfile, unjailed, type Jail } from './jail.js';
import { insideJail, needs, onHost, shellIn, signalPid } from './jail-fixture.js';
import { isTerminal } from './jail-tty.js';
import { spawnPty, type Pty } from './pty.js';
import { runCommand } from './raw-tools.js';

const spec = { backend: 'seatbelt' as const, worktree: '/tmp/wt', writable: [], net: 'none' as const, home: homedir(), denied: [], guarded: [], vendor: [] };

describe('the jail and the tty', () => {
  it('admits ioctls on the marked tty, /dev/tty and a pseudo-terminal the jail opened itself, never on another process’s or on all of /dev', () => {
    const profile = seatbeltProfile(spec);
    expect(profile).toContain('(allow pseudo-tty)');
    // Every ioctl rule there is: a terminal by its number alone is in none, only with the mark macOS gives one opened here.
    expect(profile.split('\n').filter((rule) => rule.includes('file-ioctl'))).toEqual([
      '(allow file-ioctl (literal "/dev/__briefy_tty__") (literal "/dev/tty"))',
      '(allow file-ioctl (literal "/dev/ptmx") (require-all (regex "^/dev/[pt]ty[p-w][0-9a-f]+$") (extension "com.apple.sandbox.pty")))',
    ]);
    expect(profile).not.toContain('file-ioctl (subpath');
    const own = '(deny file-read-data file-write* (require-all (regex "^/dev/[pt]ty[p-w][0-9a-f]+$") (require-not (literal "/dev/__briefy_tty__")) (require-not (extension "com.apple.sandbox.pty"))))';
    const shared = seatbeltProfile({ ...spec, scratch: '/tmp/scratch', shared: ['/opt/notes'] }).split('\n');
    // The rule on terminals is the last on files that allows or closes them.
    expect(shared).toContain(own);
    expect(shared.slice(shared.indexOf(own)).filter((rule) => rule.startsWith('(allow file-'))).toEqual([]);
  });

  it('gives the task port of the jail’s own processes and no other’s, and named semaphores', () => {
    const rules = seatbeltProfile(spec).split('\n');
    expect(rules.filter((rule) => /task-port|system-debug/u.test(rule))).toEqual(['(allow mach-priv-task-port (target same-sandbox))', '(allow system-debug (target same-sandbox))']);
    expect(rules.some((rule) => rule.startsWith('(allow') && rule.includes('ipc-posix-sem'))).toBe(true);
    expect(seatbeltProfile({ ...spec, noTaskPort: true })).not.toMatch(/task-port|system-debug/u);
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

/** The name of a terminal a sandboxed script had, as it says it, and how many are opened until the system gives it again. */
const HAD = /had=(\/dev\/ttys\w+);/u, MOST_TERMINALS = 64;
/** A debugger's own start is slow the first time on a machine. */
const LLDB_MS = 60_000;

const PROGRAM = 'debuggee', STOPPED = /Process \d+ stopped/u;
const WAYS = ['attach to', 'start'] as const;
type Way = (typeof WAYS)[number];
type Places = { readonly outside: string; readonly inside: string };

/** A folder with a program that makes the file it is given once its `main` runs, and then sleeps. */
const debuggee = async (): Promise<string> => {
  const cwd = await tempDir();
  writeFileSync(resolve(cwd, `${PROGRAM}.c`), '#include <fcntl.h>\n#include <unistd.h>\nint main(int count, char **given) { if (count > 1) close(creat(given[1], 0600)); sleep(300); return 0; }\n');
  const built = shellIn(unjailed(), { cwd, home: homedir() })(`cc -g -o ${PROGRAM} ${PROGRAM}.c`);
  expect(built.status, built.stderr).toBe(0);
  return cwd;
};

/** All that `line` wrote in `jail`, whole, whatever came of it. */
const allSaid = async (cwd: string, jail: Jail, line: string): Promise<string> => {
  const ran = await runCommand(cwd, `{ ${line}; } 2>&1; true`, jail, { ms: LLDB_MS, shown: (text) => Promise.resolve(text) });
  return ran.ok ? ran.value : ran.error;
};

/** A process is refused to a debugger by the kernel's policy modules, which name both in the system log. */
const ON_DEBUGGER = `process == "debugserver" OR (process IN {"kernel", "amfid", "taskgated", "syspolicyd", "sandboxd"} AND (eventMessage CONTAINS "debugserver" OR eventMessage CONTAINS "lldb" OR eventMessage CONTAINS "${PROGRAM}"))`;

type Readings = { readonly said: Readonly<Record<Way, Places>>; /** Every reading, and where one failed, the machine and its log. */ readonly all: string };
const takeReadings = async (): Promise<Readings> => {
  const cwd = await debuggee(), jail = jailedAt(cwd);
  const attach = (at: Jail, up: string): Promise<string> => allSaid(cwd, at, `./${PROGRAM} ${up} & pid=$!; until [ -e ${up} ]; do sleep 0.1; done; lldb --batch -p $pid -o 'process status'; kill $pid`);
  const start = (at: Jail): Promise<string> => allSaid(cwd, at, `lldb --batch -o 'breakpoint set --name main' -o run -o 'process status' -o kill -- ./${PROGRAM}`);
  const said = {
    'attach to': { outside: await attach(unjailed(), 'up-outside'), inside: await attach(jail, 'up-inside') },
    start: { outside: await start(unjailed()), inside: await start(jail) },
  };
  const parts = WAYS.flatMap((way) => (['outside', 'inside'] as const).map((place) => ({ title: `${way}, ${place} the sandbox`, text: said[way][place] })));
  if (parts.some(({ text }) => !STOPPED.test(text))) {
    parts.push({ title: 'the machine', text: await allSaid(cwd, unjailed(), 'sw_vers; lldb --version; DevToolsSecurity -status') });
    parts.push({ title: 'its system log on these programs (no line: none was kept)', text: await allSaid(cwd, unjailed(), `log show --last 10m --style compact --predicate '${ON_DEBUGGER}' || echo 'the system log cannot be read here'`) });
  }
  return { said, all: parts.map(({ title, text }) => `== ${title}\n${text}`).join('\n') };
};
/** Taken once, for the cases that each judge a part. */
let readings: Promise<Readings> | undefined;
const debuggerReadings = (): Promise<Readings> => (readings ??= takeReadings());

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

  onMac('opens a terminal of its own, whose program sets its modes and reads and writes it by name', async () => {
    const line = 'zmodload zsh/zpty && zpty t \'stty -echo && echo made > "$(tty)" && read -r a < "$(tty)" && echo "got:$a"\' && zpty -r t said "*made*" && zpty -w t mine && zpty -r t then "*got:mine*" && print -r -- "$said$then"';
    const cwd = await tempDir(), { file, args } = jailedAt(cwd).wrap('/bin/zsh', ['-fc', line]);
    const said = execFileSync(file, [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: WAIT_MS });
    expect(said).toContain('made');
    expect(said).toContain('got:mine');
  });

  onMac('signals a process of its own sandbox, and none of another’s on the same folder or outside one', async () => {
    const cwd = await tempDir(), pids: number[] = [];
    const sleeper = (jail: Jail): number => { const { file, args } = jail.wrap('/bin/sleep', ['30']), { pid } = spawn(file, [...args], { stdio: 'ignore' }); if (pid === undefined) throw new Error('no process'); pids.push(pid); return pid; };
    try {
      const line = shellIn(jailedAt(cwd), { cwd, home: homedir() });
      expect(line('sleep 30 & kill -0 $! && kill $! && echo own').stdout).toBe('own\n');
      for (const pid of [sleeper(jailedAt(cwd)), sleeper(unjailed())]) expect(line(`kill -0 ${String(pid)} && echo reached`).stdout).toBe('');
    } finally { for (const pid of pids) signalPid(pid, 'SIGKILL'); }
  });

  onMac('has no way to a terminal opened outside by a name its sandbox once had', async () => {
    const cwd = await tempDir(), outside: Pty[] = [];
    // The sandbox opens a terminal, says its name, closes it, and tries that name once it is told to go on.
    writeFileSync(resolve(cwd, 'again.zsh'), [
      'zmodload zsh/zpty', "zpty t 'stty -echo; tty; sleep 30'", "zpty -r t said '*/dev/ttys*\n'", 'zpty -d t',
      "name=/dev/ttys${${said##*/dev/ttys}%%[^0-9a-f]*}", 'print -r -- "had=$name;"', 'read -r go',
      'for tried in "echo from-the-sandbox > $name" "stty rows 9 cols 9 < $name" "exec 3< $name"; do if (eval $tried) 2>/dev/null; then print open; else print closed; fi; done', 'print ended', 'sleep 30',
    ].join('\n'));
    const own = await onTerminal(cwd, jailedAt(cwd), 'exec /bin/zsh -f again.zsh');
    try {
      expect(await until(() => HAD.test(own.seen()), WAIT_MS)).toBe(true);
      const had = HAD.exec(own.seen())?.[1] ?? '';
      let again: Awaited<ReturnType<typeof onTerminal>> | undefined;
      while (again?.name !== had && outside.length < MOST_TERMINALS) {
        again = await onTerminal(cwd, unjailed(), 'read -r go; stty size; echo "kept:$go"; sleep 30');
        outside.push(again.pty);
      }
      expect(again?.name).toBe(had);
      own.pty.write('go\r');
      expect(await until(() => own.seen().includes('ended'), WAIT_MS)).toBe(true);
      expect(own.seen().match(/^(?:open|closed)/gmu)).toEqual(['closed', 'closed', 'closed']);
      again?.pty.write('mine\r');
      expect(await until(() => again?.seen().includes('kept:mine') === true, WAIT_MS)).toBe(true);
      expect(again?.seen()).toContain('6 40');
      expect(again?.seen()).not.toContain('from-the-sandbox');
    } finally { await Promise.all([own.pty, ...outside].map((pty) => pty.kill())); }
  });

  for (const way of WAYS) onMac(`lets a debugger ${way} a program of its own sandbox, as outside one`, async (ctx) => {
    const { said, all } = await debuggerReadings();
    needs(ctx, { [`a machine whose debugger can ${way} a program outside the sandbox\n${all}`]: STOPPED.test(said[way].outside) });
    expect(STOPPED.test(said[way].inside), all).toBe(true);
  }, 8 * LLDB_MS);

  onMac('lets a debugger attach to no program of a second sandbox with the same profile, and to none outside one', async () => {
    const cwd = await debuggee(), pids: number[] = [];
    const started = async (jail: Jail, up: string): Promise<number> => {
      const { file, args } = jail.wrap(resolve(cwd, PROGRAM), [up]), { pid } = spawn(file, [...args], { cwd, stdio: 'ignore' });
      if (pid === undefined) throw new Error('no process');
      pids.push(pid);
      expect(await until(() => existsSync(resolve(cwd, up)), WAIT_MS)).toBe(true);
      return pid;
    };
    try {
      for (const pid of [await started(jailedAt(cwd), 'second'), await started(unjailed(), 'outside')]) {
        const said = await allSaid(cwd, jailedAt(cwd), `lldb --batch -p ${String(pid)} -o 'process status'`);
        expect(said).toMatch(/attach failed/u);
        expect(said).not.toMatch(STOPPED);
      }
    } finally { for (const pid of pids) signalPid(pid, 'SIGKILL'); }
  }, 3 * LLDB_MS);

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

  // A case left out reads as green, so on GitHub's macOS machine each is named with what came of it. `skip skip` is one
  // that `needs` left out as it ran, with its reason in the run's output; one never tried has no result.
  it.runIf(process.platform === 'darwin' && process.env['CI'] === 'true')('ran every case above on GitHub’s macOS machine', ({ task }) => {
    const cases = (task.suite?.tasks ?? []).filter((t) => t !== task).map((t) => `${t.mode} ${t.result?.state ?? 'none'}: ${t.name}`);
    process.stdout.write(`terminals on macOS:\n${cases.join('\n')}\n`);
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.filter((said) => !said.startsWith('run pass: ') && !said.startsWith('skip skip: '))).toEqual([]);
  });
});
