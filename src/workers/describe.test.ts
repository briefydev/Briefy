import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { paths } from '../core/paths.js';
import { machineGate, type Card } from '../harness/gate-fixture.js';
import { policyUnder, ruleFor, type Verdict } from '../harness/modes.js';
import type { Decision, PermissionRequest, SpawnOptions } from './adapter.js';
import { permissionGate } from './claude-stream.js';
import { describePermission, inWorktree, reachesScratch, targetOf } from './describe.js';
import { rawSpawn, tempDir } from './fixture.js';
import { scratchDirs, unjailed } from './jail.js';
import { SOCKET_SCRATCH } from './jail-backend.js';
import { preToolVerdict } from './pty-worker.js';
import { callRawTool } from './raw-tools.js';
import { GOAL_FILES, scratchOf } from './scratch.js';

describe('describePermission', () => {
  it('names the file for edits and marks them reversible', () => {
    expect(describePermission('Edit', { file_path: 'src/a.ts' })).toMatchObject({ what: 'Edit src/a.ts', blastRadius: 'one file in the worktree', reversible: true });
  });
  it('shows the command for Bash and marks it irreversible', () => {
    expect(describePermission('Bash', { command: 'rm -rf dist' })).toMatchObject({ what: 'run: rm -rf dist', reversible: false });
  });
  it('flags paths outside the worktree', () => {
    // The named root must exist on this machine (see `isPlace`): /etc does everywhere the suite runs.
    expect(describePermission('Bash', { command: 'cd /etc/nginx && git commit' }, '/wt/slot-1').blastRadius).toBe('shell reaching OUTSIDE the worktree');
    expect(describePermission('Write', { file_path: '/wt/slot-1/a.ts' }, '/wt/slot-1').reversible).toBe(true);
  });
  it('does not read code passed to a command as paths (the full-auto wolf-cry, plan §13)', () => {
    // The owner's card: node -e with JS comments in it was "shell reaching OUTSIDE the worktree".
    const js = 'node -e "\nimport(\'./src/utils/time.js\').then(({g})=>{\n // fractional\n const re = /ab/u;\n console.log(1e20 / 3600)})"';
    expect(describePermission('Bash', { command: js }, '/wt/slot-1').blastRadius).toBe('shell in the worktree');
    // A real place named inside the same kind of command still warns.
    expect(describePermission('Bash', { command: 'node -e "fs.readFileSync(\'/etc/hosts\')"' }, '/wt/slot-1').blastRadius).toBe('shell reaching OUTSIDE the worktree');
    // A line that only reads says it reads there (the reviewer's look, 2026-11-30).
    expect(describePermission('Bash', { command: 'ls --dir=/etc/cron.d' }, '/wt/slot-1').blastRadius).toBe('shell reading OUTSIDE the worktree');
  });
  // The reviewer's look, 2026-11-30: every shell call was irreversible, so a look was carded as one. A line that only
  // reads has nothing for git to take back; a write, a redirect into a file, a delete, a move, a push, an install, a
  // fetch, a program with a writing form and a program the line cannot name are each no look.
  it('marks a line that only reads reversible, and every other line irreversible', () => {
    const looks = ['ls src', 'cat a 2>/dev/null', 'git log --oneline | head', 'grep -rn x src >&2', 'wc -l a b &>/dev/null', 'ls /etc 2>&1 | head -3'];
    const acts = ['rm -rf dist', 'cat a > b', 'cat a >> /dev/null.log', 'mv a b', 'git push origin main', 'npm install', 'curl https://example.com', 'cat a | tee b', "sed -n 'w f' a", 'sort -of a', 'cat2>&1', 'FOO=1 cat a', '/bin/cat a', '$CMD a', 'ls "$(rm -rf x)"'];
    const reversible = (command: string): boolean => describePermission('Bash', { command }, '/wt/slot-1').reversible;
    expect([looks.filter(reversible), acts.filter(reversible)]).toEqual([looks, []]);
  });
  it('reads /private/tmp and /tmp as the same place, whichever side spells it', () => {
    expect(describePermission('Edit', { file_path: '/private/tmp/h/worktrees/r/slot-1/test.js' }, '/tmp/h/worktrees/r/slot-1').blastRadius).toBe('one file in the worktree');
    expect(describePermission('Edit', { file_path: '/tmp/h/worktrees/r/slot-1/test.js' }, '/private/tmp/h/worktrees/r/slot-1').blastRadius).toBe('one file in the worktree');
    // Beside the worktree, not in it: the jail's scratch, under either spelling.
    expect(describePermission('Edit', { file_path: '/private/tmp/elsewhere/a.js' }, '/tmp/h/worktrees/r/slot-1').blastRadius).toBe("one file in the jail's scratch");
  });
  it("keeps the worker's own home apart from every other home", () => {
    // The worker's own private vendor home is not outside anything: Briefy made it, the jail keeps it writable,
    // and the CLI keeps its sessions and its own plan documents there. Reading it as OUTSIDE raised the one card
    // no dial lifts, so full-auto stopped on Briefy's own plumbing (the owner, 2026-09-04, #49). Rooted in `/usr`,
    // which is no scratch: under `/tmp` every one of these would be the jail's scratch.
    const own = '/usr/h/vendor/w-1';
    expect(describePermission('Edit', { file_path: `${own}/plans/a.md` }, '/usr/h/worktrees/r/slot-1', own).blastRadius).toBe("one file in this worker's own home");
    expect(describePermission('Bash', { command: `cat ${own}/briefy/report.json` }, '/usr/h/worktrees/r/slot-1', own).blastRadius).toBe("shell in this worker's own home");
    // Every other home stays outside: another worker's, and the daemon's own store beside it.
    expect(describePermission('Edit', { file_path: '/usr/h/vendor/w-2/plans/a.md' }, '/usr/h/worktrees/r/slot-1', own).blastRadius).toBe('a file OUTSIDE the worktree');
    expect(describePermission('Edit', { file_path: '/usr/h/briefy.sqlite' }, '/usr/h/worktrees/r/slot-1', own).blastRadius).toBe('a file OUTSIDE the worktree');
  });
  it('flags network tools', () => {
    expect(describePermission('WebFetch', { url: 'https://x' }).blastRadius).toBe('network');
  });

  // aside-tail row 4 (strays filing): only a path spelled from `/` was read, so a command whose danger is its `>` was
  // "shell in the worktree" — `echo probe > ../outside-probe.txt` was allowed on full-auto, and only the jail stood
  // between it and the file. A redirect's word is read where the shell reads it, from the worktree.
  // Rooted in `/usr`, which is no scratch: `../` from a worktree under `/tmp` lands in the jail's scratch.
  it('reads where a redirect writes, and names the redirect when that is outside', () => {
    const wt = '/usr/h/worktrees/r/slot-1';
    const reach = (command: string): string => describePermission('Bash', { command }, wt).blastRadius;
    expect(['echo probe > ../outside-probe.txt', 'echo x >> ~/.zshrc', 'npm test 2>../log', 'echo x >"$HOME/.profile"', 'echo x > ../slot-10/a.ts'].map(reach)).toEqual([
      'shell writing OUTSIDE the worktree: > ../outside-probe.txt',
      'shell writing OUTSIDE the worktree: >> ~/.zshrc',
      'shell writing OUTSIDE the worktree: 2> ../log',
      'shell writing OUTSIDE the worktree: > $HOME/.profile',
      // A sibling checkout whose name starts with this one's is not this one.
      'shell writing OUTSIDE the worktree: > ../slot-10/a.ts',
    ]);
    // Inside the worktree, a descriptor copied, a process fed, an arrow in code, and the null device: nothing leaves.
    expect(['echo x > notes.md', 'echo x > sub/../notes.md', 'npm test 2>/dev/null >&2', 'tee >(grep x) < in', 'node -e "const f = (a) => ~/a"', 'echo "$(cat a) -> ../b"'].map(reach)).toEqual(Array<string>(6).fill('shell in the worktree'));
  });

  // The R20 review of aside-tail: a `>` beside a pattern's `/` read as a write to the root, and a relative word after
  // a `cd` was read from the worktree it had left — two new false cards. And a `>` glued to the word before it was
  // not read at all.
  // Reading the glued side then read `<base>..<head>` as a write to `..`: a directory is no redirect's file.
  it('reads no write in a pattern’s delimiter or a placeholder, follows no cd, and reads a redirect glued on both sides', () => {
    const reach = (command: string): string => describePermission('Bash', { command }, '/usr/h/worktrees/r/slot-1').blastRadius;
    expect(["sed -i 's/ > / >= /g' src/a.ts", "sed -i 's/foo/>/' notes.md", "perl -pi -e 's/>/ ~/g' a.txt", 'cd packages/app && npm test > ../../test.log', '(cd web && npm run build 2> ../build.log)', 'echo "usage: range <base>..<head>"'].map(reach)).toEqual(Array<string>(6).fill('shell in the worktree'));
    expect(['echo probe>../outside-probe.txt', 'cd web && echo x >> ~/.zshrc'].map(reach)).toEqual(['shell writing OUTSIDE the worktree: > ../outside-probe.txt', 'shell writing OUTSIDE the worktree: >> ~/.zshrc']);
  });
});

// The owner's run, 2026-09-26: an app's route `'/etc'` (or `'/users'` — `/Users` on a case-blind disk) written into a
// file by a heredoc read as the command reaching OUTSIDE the worktree, and the write parked as outward.
describe('a heredoc body', () => {
  it('is text written, not places reached — while the file it writes to still counts', () => {
    const write = "cat > src/nav.ts <<'EOF'\nexport const nav = [{ to: '/etc' }, { to: '/tmp' }]\nEOF";
    expect(describePermission('Bash', { command: write }, '/wt/slot-1').blastRadius).toBe('shell in the worktree');
    expect(describePermission('Bash', { command: "cat > /etc/hosts <<'EOF'\nx\nEOF" }, '/wt/slot-1').blastRadius).toContain('OUTSIDE');
  });

  it('is read where a shell runs it', () => {
    expect(describePermission('Bash', { command: "bash <<'EOF'\ncd /etc && git commit\nEOF" }, '/wt/slot-1').blastRadius).toBe('shell reaching OUTSIDE the worktree');
  });
});

// The same reading for a commit's message (task 8, 2026-11-15): words git keeps reach no place.
describe('a commit message', () => {
  it('names no place reached, while a path the command itself takes still counts', () => {
    const reach = (command: string): string => describePermission('Bash', { command }, '/wt/slot-1').blastRadius;
    expect(reach('git commit -m "read /etc/hosts lazily" -m "a > /etc/b is no redirect"')).toBe('shell in the worktree');
    expect(reach('git commit -m "x" && cat /etc/hosts')).toBe('shell reaching OUTSIDE the worktree');
  });
});

// Decided 2026-11-16: the program a command runs is no place it acts on; its arguments are. `sandbox-exec -p '…'
// /usr/bin/true` was parked three times on the 2026-11-15/16 bench as "it reaches past the worktree".
describe('a program run by its path', () => {
  const reach = (command: string): string => describePermission('Bash', { command }, '/wt/slot-1').blastRadius;

  it('is the program, where programs are installed — itself or behind a wrapper', () => {
    for (const command of ['/usr/bin/git status', "/bin/zsh -c 'ls'", "sandbox-exec -p '(version 1)(allow default)' /usr/bin/true; echo \"exit=$?\"", 'sudo -u bob /usr/bin/make build', 'nice -n 5 /usr/bin/true']) {
      expect([command, reach(command)]).toEqual([command, 'shell in the worktree']);
    }
  });

  it('leaves every place its arguments name: a read, a write into a program directory, a script elsewhere', () => {
    // The script sits in the home, which every machine has: a path whose root folder is missing names no place
    // (`describe.ts isPlace`), and `/Users/someone/other/deploy.sh` read as the worktree on the Linux CI runner.
    for (const command of ['/bin/cp x /etc/y', 'cp x /usr/local/bin/y', "/bin/zsh -c 'cat /etc/passwd'", join(homedir(), 'other', 'deploy.sh')]) {
      expect([command, reach(command)]).toEqual([command, 'shell reaching OUTSIDE the worktree']);
    }
    // A read names the place it reads, and says it reads it.
    expect(reach('cat /etc/passwd')).toBe('shell reading OUTSIDE the worktree');
    // The jail's scratch is read as it was: a copy into /tmp is scratch, not the worktree (#192–#218).
    expect(reach('cp x /tmp/y')).toBe("shell in the jail's scratch");
  });
});

// Tonight's cards (#192, #203, #212, #215, #218): more than 40, most for a log, a probe or a backup in /tmp, each
// read as "shell reaching OUTSIDE the worktree" — while the jail keeps those folders writable as scratch.
describe("the jail's scratch", () => {
  const wt = '/usr/h/worktrees/r/slot-1';
  const card = (tool: string, input: Record<string, unknown>): Verdict => policyUnder('auto-edits', 'implement', describePermission(tool, input, wt));

  it('is scratch, reversible, and no card under the default dial: a write, a cp and a redirect to /tmp/x', () => {
    expect(describePermission('Write', { file_path: '/tmp/x' }, wt)).toMatchObject({ blastRadius: "one file in the jail's scratch", reversible: true });
    expect(describePermission('Bash', { command: 'cp notes.md /tmp/x' }, wt).blastRadius).toBe("shell in the jail's scratch");
    expect(describePermission('Bash', { command: 'npm test > /tmp/x 2>&1' }, wt).blastRadius).toBe("shell in the jail's scratch");
    expect([card('Write', { file_path: '/tmp/x' }), card('Bash', { command: 'cp notes.md /tmp/x' }), card('Bash', { command: 'npm test > /tmp/x 2>&1' })]).toEqual(['allow', 'allow', 'allow']);
    // A delete there reaches no further than a write: the reach is the same, and the dial reads the command itself.
    expect(describePermission('Bash', { command: 'rm -f /private/tmp/x' }, wt).blastRadius).toBe("shell in the jail's scratch");
  });

  it('is every folder the jail lists, the temp dir it resolves to among them', () => {
    expect(scratchDirs()).toContain(tmpdir());
    expect(describePermission('Write', { file_path: join(tmpdir(), 'probe.log') }, wt).blastRadius).toBe("one file in the jail's scratch");
    // …and a goal's files, its tasks' hand-on (#2192's search for #2191's frames read as OUTSIDE, and it was parked).
    expect(describePermission('Bash', { command: `ls ${join(paths.goalFiles, 'g176')} && cat ${join(paths.goalFiles, 'g176', 'frame.txt')}` }, wt).blastRadius).toBe("shell in the jail's scratch");
    expect(describePermission('Bash', { command: `cat ${join(paths.home, 'briefy.sqlite')}` }, wt).blastRadius).toBe('shell reading OUTSIDE the worktree');
  });

  it("reads and writes the worker's own TMPDIR under Briefy's home as scratch, without opening sibling scratch", () => {
    const original = paths.home;
    // A daemon's short home, outside the OS temp roots and independent of this test run's enclosing lease.
    Object.defineProperty(paths, 'home', { value: '/usr/briefy' });
    vi.stubEnv(SOCKET_SCRATCH, undefined);
    try {
      const scratch = scratchOf(wt).dir;
      const file_path = join(scratch, 'split-check', 'vitest.log');
      const write = describePermission('Write', { file_path }, wt);
      expect.soft(write).toMatchObject({ blastRadius: "one file in the jail's scratch", reversible: true });
      expect.soft(describePermission('Bash', { command: `cat ${file_path}` }, wt).blastRadius).toBe("shell in the jail's scratch");
      expect.soft(policyUnder('auto-edits', 'implement', write)).toBe('allow');
      const outside = [scratch, `${scratch}-other/probe.log`, join(scratchOf(`${wt}-other`).dir, 'probe.log'), join(scratch, '..', 'probe.log')];
      expect(outside.map((file_path) => describePermission('Write', { file_path }, wt).blastRadius)).toEqual(Array<string>(outside.length).fill('a file OUTSIDE the worktree'));
    } finally {
      vi.unstubAllEnvs();
      Object.defineProperty(paths, 'home', { value: original });
    }
  });

  it('is nowhere else: a write to ~/x still asks, and one place outside makes the whole command outside', () => {
    const home = join(homedir(), 'x');
    expect(describePermission('Write', { file_path: home }, wt)).toMatchObject({ blastRadius: 'a file OUTSIDE the worktree', reversible: false });
    expect(card('Write', { file_path: home })).toBe('ask');
    expect(describePermission('Bash', { command: 'cp /tmp/x /etc/hosts' }, wt).blastRadius).toBe('shell reaching OUTSIDE the worktree');
    expect(describePermission('Bash', { command: 'echo x > /tmp/x > ~/x' }, wt).blastRadius).toBe('shell writing OUTSIDE the worktree: > ~/x');
  });

  // The R20 review of #223: a `..` was never resolved, so a path that only starts in /tmp read as scratch.
  it('resolves `..` first: a write or a cp that climbs out of /tmp is outside, and asks', () => {
    expect(describePermission('Write', { file_path: '/tmp/../etc/hosts' }, wt)).toMatchObject({ blastRadius: 'a file OUTSIDE the worktree', reversible: false });
    expect(card('Write', { file_path: `/tmp/..${homedir()}/.zshrc` })).toBe('ask');
    expect(describePermission('Bash', { command: 'cp x /tmp/../etc/hosts' }, wt).blastRadius).toBe('shell reaching OUTSIDE the worktree');
    expect(card('Bash', { command: 'cp x /tmp/../etc/hosts' })).toBe('ask');
  });

  it('is never a root itself: rm -rf /tmp stays a card', () => {
    expect(['rm -rf /tmp', 'rm -rf /tmp/', 'rm -rf /private/tmp'].map((command) => describePermission('Bash', { command }, wt).blastRadius)).toEqual(Array<string>(3).fill('shell reaching OUTSIDE the worktree'));
    expect(describePermission('Write', { file_path: '/tmp' }, wt).blastRadius).toBe('a file OUTSIDE the worktree');
  });

  it.skipIf(!existsSync('/private/var/folders'))('is below /private/var/folders, and never that root', () => {
    expect(describePermission('Write', { file_path: '/private/var/folders/ab/probe.log' }, wt).blastRadius).toBe("one file in the jail's scratch");
    expect(describePermission('Bash', { command: 'rm -rf /private/var/folders' }, wt).blastRadius).toBe('shell reaching OUTSIDE the worktree');
  });

  it('follows a TMPDIR behind a symlink to the folder it names', () => {
    // The real folder sits in this checkout, which no scratch root holds; TMPDIR names it through a link.
    const real = mkdtempSync(join(process.cwd(), '.scratch-real-'));
    const link = `${real}-link`;
    const was = process.env['TMPDIR'];
    try {
      symlinkSync(real, link);
      process.env['TMPDIR'] = link;
      expect(scratchDirs()).toContain(link);
      expect([join(link, 'x'), join(real, 'x')].map((file_path) => describePermission('Write', { file_path }, wt).blastRadius)).toEqual(Array<string>(2).fill("one file in the jail's scratch"));
    } finally {
      if (was === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = was;
      rmSync(link, { force: true });
      rmSync(real, { recursive: true, force: true });
    }
  });
});

type Front = 'stream' | 'terminal' | 'raw';

/** Invoke only the permission callback: the stand-in denies the command before any handler can run it. */
const ask = async (front: Front, o: SpawnOptions, command: string): Promise<void> => {
  if (front === 'stream') {
    const gate = permissionGate(o, { own: join(o.cwd, 'cli'), reporting: new Set(), asksDeveloper: new Map() });
    await gate('Bash', { command }, { signal: new AbortController().signal, toolUseID: 'scratch', requestId: 'scratch' });
  } else if (front === 'terminal') {
    await preToolVerdict({
      ...o, factsDir: join(o.cwd, 'cli', 'facts'), reportPath: join(o.cwd, 'report.json'),
      reporting: new Set(), asksDeveloper: new Map(),
    }, { hook_event_name: 'PreToolUse', transcript_path: '', tool_name: 'Bash', tool_input: { command } });
  } else {
    await callRawTool(o, 'bash', { command });
  }
};

/** What each command raised through one front's callback, in a worker of `cwd` with `jail`, every card refused. */
const seenThrough = async (front: Front, at: Pick<SpawnOptions, 'cwd' | 'jail'>, commands: readonly string[]): Promise<readonly PermissionRequest[]> => {
  const seen: PermissionRequest[] = [];
  const o: SpawnOptions = { ...rawSpawn({ cwd: at.cwd, onPermission: (req) => { seen.push(req); return Promise.resolve('deny'); } }), jail: at.jail };
  for (const command of commands) await ask(front, o, command);
  return seen;
};

// Dependable part 10: 202 worker calls parked "(unknown: it reaches past the worktree)" for the worker's own TMPDIR or
// goal folder under Briefy's home, and the leash paused 28 tasks for it (2026-10-28).
describe("a worker's assigned scratch under Briefy's home", () => {
  const cwd = join(paths.worktrees, 'repo', 'slot-1');
  const scratch = join(paths.home, 'tmp', 'slot-1'), goalFiles = join(paths.home, 'other-home', 'goal-files', 'g10');
  const reach = (path: string): string => describePermission('Write', { file_path: path }, cwd, { scratch, goalFiles }).blastRadius;
  afterEach(() => { vi.unstubAllEnvs(); });

  it('reaches its own scratch and goal folder, roots included, and keeps siblings, parents and daemon state outside', () => {
    expect([scratch, goalFiles, join(goalFiles, 'red.txt')].map(reach)).toEqual(Array<string>(3).fill("one file in the jail's scratch"));
    expect(describePermission('Bash', { command: `ls ${goalFiles}; find ${scratch}` }, cwd, { scratch, goalFiles }).blastRadius).toBe("shell in the jail's scratch");
    expect([
      join(scratch, '..', 'slot-10', 'probe.txt'),
      join(goalFiles, '..', 'g11', 'red.txt'),
      join(paths.home, 'briefy.sqlite'),
    ].map(reach)).toEqual(Array<string>(3).fill('a file OUTSIDE the worktree'));
    const command = `cat ${join(scratch, 'probe.txt')} ${join(paths.home, 'briefy.sqlite')}`;
    expect(describePermission('Bash', { command }, cwd, { scratch, goalFiles }).blastRadius).toBe('shell reading OUTSIDE the worktree');
  });

  // The review of #2689: a daemon whose TMPDIR holds Briefy's home (/tmp on a CI) granted every path below that home.
  it("grants nothing from the daemon's own TMPDIR or goal folder when the jail names no scratch", () => {
    vi.stubEnv('TMPDIR', paths.home);
    vi.stubEnv(GOAL_FILES, join(paths.home, 'daemon-goal'));
    expect([join(paths.home, 'briefy.sqlite'), join(paths.home, 'daemon-goal', 'red.txt')]
      .map((path) => describePermission('Write', { file_path: path }, cwd, {}).blastRadius)).toEqual(Array<string>(2).fill('a file OUTSIDE the worktree'));
  });

  it.each<Front>(['stream', 'terminal', 'raw'])('uses the worker jail grants in the %s callback, not the daemon environment', async (front) => {
    vi.stubEnv('TMPDIR', join(paths.home, 'daemon-scratch'));
    vi.stubEnv(GOAL_FILES, join(paths.home, 'daemon-goal'));
    const scratch = join(paths.home, 'tmp', 'worker'), goalFiles = join(paths.home, 'worker-goals', 'g7');
    const seen = await seenThrough(front, { cwd, jail: { ...unjailed(), scratch, goalFiles } }, [join(scratch, 'probe.txt'), join(goalFiles, 'red.txt')].map((file) => `cat ${file}`));
    expect(seen.map((req) => [req.blastRadius, policyUnder('auto-edits', 'implement', req)])).toEqual([
      ["shell in the jail's scratch", 'allow'],
      ["shell in the jail's scratch", 'allow'],
    ]);
  });
});

// The reviewer's look (2026-11-30, a new user's demo, store /tmp/bvh-live4): the made-file review put the owner's
// 30-second ask beside the 15-second film it was handed and ran this one command. It was carded "shell reaching OUTSIDE
// the worktree · irreversible", nobody answered in ten minutes, and the review paused. A look writes nothing, and the kept
// folders a reviewer is handed are its to read, and only to read. That daemon's home was /tmp/bvh-live4, kept from every
// worker as Briefy's home is: this run's home is taken to be it, so the folders read as they did there, never as scratch.
describe("a reviewer's look at the kept files it was handed", () => {
  const HOME = '/tmp/bvh-live4';
  const LIVE = `ls ${HOME}/artifacts/b9/ ${HOME}/artifacts/3d 2>&1 | head; git show 009f1a5 --stat | cat; wc -l short.html index.html; cat package.json`;
  const B9 = `${HOME}/artifacts/b9`, D3 = `${HOME}/artifacts/3d`;
  // A review is handed each kept file's own folder, a level below its shard (`harness/kept.ts placeOf`,
  // `harness/kept-shown.ts keptFoldersFor`): the live store's two, by their fingerprints.
  const SHORT = `${B9}/b93ceffb68db92d1fdd4a9c24e100ae29338f4de32e6852452487bf1220180be`, FINAL = `${D3}/3d51576cc32f769355451f3079d37b3174c651360a062c6e50cf86c9ab420823`;
  const cwd = '/usr/h/worktrees/coffee/slot-5';
  const review = { shown: [SHORT, FINAL] };
  const original = paths.home;
  beforeEach(() => { Object.defineProperty(paths, 'home', { value: HOME }); });
  afterEach(() => { Object.defineProperty(paths, 'home', { value: original }); });
  /** One call at the machine's gate (`harness/gate-fixture.ts`) as reviewer #5 made it, on `dial`; a card is answered `deny`. */
  const gated = async (dial: 'auto-edits' | 'full-auto', req: PermissionRequest): Promise<{ readonly decision: Decision; readonly cards: readonly Card[] }> => {
    const m = machineGate(dial, 'deny');
    const decision = await m.ask(cwd, { workerId: 'claude-code-4', taskId: '5', mode: 'review' }, req);
    return { decision, cards: m.cards() };
  };

  it('runs the exact live command on the dial with no card, as a look that writes nothing', async () => {
    const req = describePermission('Bash', { command: LIVE }, cwd, review);
    expect([req.blastRadius, req.reversible]).toEqual(['shell reading the kept files it was handed', true]);
    for (const dial of ['auto-edits', 'full-auto'] as const) {
      const { decision, cards } = await gated(dial, req);
      expect([dial, decision, cards.length]).toEqual([dial, 'allow', 0]);
    }
  });

  // On full-auto a path past the worktree goes on, said (the owner's pick, 2026-12-12): the jail opens the handed folders
  // to read and never to write (`jail.test.ts`, a shared folder on either backend), so it is the jail that refuses this.
  it('still asks the same command where it removes or writes a file there; full-auto leaves that write to the jail', async () => {
    for (const command of [`${LIVE}; rm ${SHORT}/x`, `${LIVE} > ${SHORT}/x`]) {
      const req = describePermission('Bash', { command }, cwd, review);
      expect([command, req.blastRadius.includes('OUTSIDE'), req.reversible]).toEqual([command, true, false]);
      const asked = await gated('auto-edits', req);
      const unasked = await gated('full-auto', req);
      expect([command, asked.decision, asked.cards.length, unasked.decision, unasked.cards.length]).toEqual([command, 'deny', 1, 'allow', 0]);
    }
  });

  // A bare `ls /etc` is a read the gate lets through wherever it points (R27, `harness/modes.test.ts`); a look it cannot
  // prove plain — the live command's own shape, with its `2>&1` — asks, and says it only reads there.
  it('still asks a look past the folders it was handed, said as a read outside that changes nothing', async () => {
    expect(describePermission('Bash', { command: 'ls /etc' }, cwd, review)).toMatchObject({ blastRadius: 'shell reading OUTSIDE the worktree', reversible: true });
    const { decision, cards } = await gated('auto-edits', describePermission('Bash', { command: 'ls /etc 2>&1 | head' }, cwd, review));
    expect([decision, cards.map((c) => [c.reach, c.reversible])]).toEqual(['deny', [['shell reading OUTSIDE the worktree', true]]]);
  });

  it('hands a worker no kept folders, and leaves a write and a push there as they were', () => {
    expect(describePermission('Bash', { command: LIVE }, cwd, {})).toMatchObject({ blastRadius: 'shell reading OUTSIDE the worktree', reversible: true });
    expect(describePermission('Write', { file_path: `${SHORT}/sheet.png` }, cwd, review)).toMatchObject({ blastRadius: 'a file OUTSIDE the worktree', reversible: false });
    expect(describePermission('Bash', { command: 'git push origin main' }, cwd, review)).toMatchObject({ blastRadius: 'shell in the worktree', reversible: false });
  });

  // The live look listed the two shard folders above the folders the review held (the read of 2026-11-30): a look at
  // its own folder's shard lists what the jail lets it see, which is that folder alone. A sibling in the shard is another
  // task's kept file, and outside as anything else is.
  it('reads the folders a review holds and their shard folders, and asks for another task’s folder in the shard', async () => {
    const into = LIVE.replace(`${B9}/ ${D3} `, `${SHORT}/ ${FINAL} `);
    const sibling = `ls ${B9}/${'0'.repeat(64)}/ 2>&1 | head`;
    const cards = async (command: string): Promise<readonly string[]> => (await gated('auto-edits', describePermission('Bash', { command }, cwd, review))).cards.map((c) => c.reach);
    expect([await cards(into), await cards(LIVE), await cards(sibling)]).toEqual([[], [], ['shell reading OUTSIDE the worktree']]);
  });

  // The read of 2026-11-30: a spaced `2> /dev/null` named the null device as a place OUTSIDE, for a build and a review alike.
  it('reads the null device as nowhere, spaced or not', () => {
    for (const command of ['grep -rn todo src 2> /dev/null', 'grep -rn todo src 2>/dev/null', `ls ${SHORT} > /dev/null 2>&1`]) {
      expect([command, describePermission('Bash', { command }, cwd, review).blastRadius.includes('OUTSIDE')]).toEqual([command, false]);
    }
  });

  it.each<Front>(['stream', 'terminal', 'raw'])('reads the folders off the review’s jail in the %s callback', async (front) => {
    const seen = await seenThrough(front, { cwd, jail: { ...unjailed(), ...review } }, [LIVE]);
    expect(seen.map((req) => [req.blastRadius, req.reversible])).toEqual([['shell reading the kept files it was handed', true]]);
  });
});

// The plan of 2026-11-30 (PR-C item 3): a film's review carded `ffprobe` of the take it was handed, then any `ffmpeg` that
// framed it. A place in a kept folder it was handed is no reach past its checkout, for any line: the jail opens the folder
// to read and nothing more, and `verify.ts` refuses any change a review makes. A redirect into it, or a name there that
// is not there yet, is a write, and stays OUTSIDE.
describe("a review's line on the take it was handed", () => {
  const cwd = '/usr/h/worktrees/coffee/slot-5';
  const original = paths.home;
  let home = '', handed = '', beside = '';
  // A short home under /tmp: a worker's scratch socket under the suite's own home runs past 100 bytes (`scratch.ts`).
  beforeEach(() => {
    home = realpathSync(mkdtempSync('/tmp/bh-'));
    handed = join(home, 'artifacts', 'ab', 'a'.repeat(64));
    beside = join(home, 'artifacts', 'ab', 'b'.repeat(64));
    for (const [dir, file] of [[handed, 'final.mp4'], [beside, 'other.mp4']] as const) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), 'film');
    }
    Object.defineProperty(paths, 'home', { value: home });
  });
  afterEach(() => {
    Object.defineProperty(paths, 'home', { value: original });
    rmSync(home, { recursive: true, force: true });
  });
  /** The card count at the machine's gate on auto-edits, a card answered `deny`, beside the review rule's own verdict. */
  const ruled = async (command: string, shown: readonly string[] = [handed]): Promise<readonly [boolean, string, number]> => {
    const req = describePermission('Bash', { command }, cwd, { shown });
    const m = machineGate('auto-edits', 'deny');
    await m.ask(cwd, { workerId: 'claude-code-4', taskId: '5', mode: 'review' }, req);
    return [req.blastRadius.includes('OUTSIDE'), ruleFor('review', req).verdict, m.cards().length];
  };

  it('frames the take it was handed with no card', async () => {
    expect(await ruled(`ffprobe ${handed}/final.mp4 && ffmpeg -i ${handed}/final.mp4 -vf fps=1 $TMPDIR/f%d.png`)).toEqual([false, 'allow', 0]);
  });

  it('asks a redirect into the folder, and a file it would make there, said OUTSIDE', async () => {
    for (const command of [`ffprobe ${handed}/final.mp4 > ${handed}/probe.txt`, `ffmpeg -i ${handed}/final.mp4 -f null - 2>> ${handed}/log`, `ffmpeg -i ${handed}/final.mp4 ${handed}/cut.mp4`, `ffprobe -o ${handed}/x.txt ${handed}/final.mp4`]) {
      expect([command, ...(await ruled(command))]).toEqual([command, true, 'ask', 1]);
    }
  });

  it('makes nothing beside the folders it was handed inside: a sibling in the shard, the shard, another place, an unhanded review', async () => {
    for (const [command, shown] of [[`ffmpeg -i ${beside}/other.mp4 -f null -`, [handed]], [`ffmpeg -i ${dirname(handed)} -f null -`, [handed]], ['ffmpeg -i /etc/hosts -f null -', [handed]], [`ffmpeg -i ${handed}/final.mp4 -f null -`, []]] as const) {
      expect([command, ...(await ruled(command, shown))]).toEqual([command, true, 'ask', 1]);
    }
  });
});

// The read of PR #563: `ffprobe` stays a look at the gate (`core/shell-reads.ts readOnlyShell`), so a worker on manual
// is not asked for a plain one — and is for one that writes a report.
describe('ffprobe at the gate on manual', () => {
  it('asks no card for a plain ffprobe, and one for an ffprobe that writes', async () => {
    const cwd = '/usr/h/worktrees/coffee/slot-5';
    const cards = async (command: string): Promise<number> => {
      const m = machineGate('manual', 'deny');
      await m.ask(cwd, { workerId: 'claude-code-4', taskId: '5', mode: 'implement' }, describePermission('Bash', { command }, cwd));
      return m.cards().length;
    };
    expect([await cards('ffprobe -v error -show_format out/final.mp4'), await cards('ffprobe -report out/final.mp4')]).toEqual([0, 1]);
  });
});

// The review of task #687: `mv a b`, `cp x existing` and `echo hi > existing` replace a file the worktree holds, and
// git cannot give back work in it that is not committed. The reach names the file, so the dial can read it.
describe('a shell line that replaces a file', () => {
  const cwd = process.cwd();
  const reach = (command: string): string => describePermission('Bash', { command }, cwd).blastRadius;

  it('names the file a `>`, a `cp` or an `mv` replaces in the worktree, quoted or after a variable', () => {
    expect(reach('echo hi > package.json')).toBe('shell in the worktree, overwriting package.json');
    expect(reach('cp "/tmp/a b.ts" package.json 2>/dev/null')).toBe("shell in the jail's scratch, overwriting package.json");
    expect(reach('mv probe.txt src/cli.ts')).toBe('shell in the worktree, overwriting src/cli.ts');
    expect(reach('FORCE=1 cp /tmp/modes.ts src/harness')).toBe("shell in the jail's scratch, overwriting src/harness/modes.ts");
    expect(reach('echo hi > $OUT')).toBe('shell in the worktree, overwriting $OUT');
    expect(reach('cd src && echo hi > cli.ts')).toBe('shell in the worktree, overwriting cli.ts');
  });

  it('follows a `cd` on a line of its own, so a `>` after it names the file it lands on', () => {
    expect(['pwd\ncd src\necho hi > cli.ts', 'pwd\r\ncd src\r\ncp /tmp/x cli.ts'].map(reach)).toEqual(['shell in the worktree, overwriting cli.ts', "shell in the jail's scratch, overwriting cli.ts"]);
  });

  it('names nothing for a new file, an append, a stream, a `cp` in a string, or a file in the scratch', async () => {
    const log = join(await tempDir(), 'tc.log');
    writeFileSync(log, 'the last run\n');
    expect(['echo hi > probe.txt', 'cp src/cli.ts src/cli.ts.bak', 'mv probe.txt src/harness', 'echo hi >> package.json', 'npm test 2>/dev/null', 'echo "x; cp a package.json"', "echo 'a > package.json'"].map(reach)).toEqual(Array<string>(7).fill('shell in the worktree'));
    expect(reach(`npm run typecheck > ${log} 2>&1`)).toBe("shell in the jail's scratch");
  });

  it('keeps a line that also writes the scratch read as the scratch, so a tainted task still holds it', () => {
    expect(reachesScratch(describePermission('Bash', { command: 'cp /tmp/x package.json' }, cwd))).toBe(true);
  });
});

describe('what an "always" is keyed on', () => {
  it('describes the kind of reach, never this worker\'s own path', () => {
    // A remembered "always" is matched on the blast radius: with a worktree path in it, the answer is stored
    // against a directory that will never exist again, so every new worker asks the same question (R27 session).
    const edit = describePermission('Edit', { file_path: '/w/src/a.ts' }, '/w');
    const shell = describePermission('Bash', { command: 'npm test' }, '/w');
    expect(edit.blastRadius).not.toContain('/w');
    expect(shell.blastRadius).not.toContain('/w');
  });
});

describe('a target inside a worktree (the owner\'s worker screen, 2026-09-02)', () => {
  it('is shown as the worker means it — from the worktree down, never the home-long prefix', () => {
    const root = `${paths.worktrees}/triage-4bc874/slot-2`;
    expect(targetOf({ file_path: `${root}/src/palindrome.js` })).toBe('src/palindrome.js');
    expect(targetOf({ file_path: `${root}/package.json` })).toBe('package.json');
    // Not under the worktrees root, or the root itself: left alone.
    expect(targetOf({ file_path: '/etc/hosts' })).toBe('/etc/hosts');
    expect(targetOf({ command: `cd ${root} && npm test` })).toBe(`cd ${root} && npm test`);
    expect(inWorktree(root)).toBe(root);
  });
});

describe('a subject inside a worktree (W3)', () => {
  it('loses the root, the repo and the branch — the slot too — and keeps the path the worker meant', () => {
    const root = paths.worktrees;
    expect(inWorktree(`${root}/app-1a2b3c4d/briefy/slot-61465-5adaed6d-1/src/app.js`)).toBe('src/app.js');
    expect(inWorktree(`${root}/app-1a2b3c4d/briefy/task-58/src/app.js`)).toBe('src/app.js');
    expect(inWorktree(`${root}/app-1a2b3c4d/main-fix/src/app.js`)).toBe('src/app.js');
    expect(inWorktree('/etc/hosts')).toBe('/etc/hosts');
  });
});
