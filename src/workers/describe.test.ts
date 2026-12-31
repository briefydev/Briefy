import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { paths } from '../core/paths.js';
import { machineGate } from '../harness/gate-fixture.js';
import { rulingUnder, type Verdict } from '../harness/modes.js';
import type { PermissionRequest, SpawnOptions } from './adapter.js';
import { permissionGate } from './claude-stream.js';
import { describePermission, inWorktree, targetOf } from './describe.js';
import { rawSpawn } from './fixture.js';
import { scratchDirs, unjailed } from './jail.js';
import { SOCKET_SCRATCH } from './jail-backend.js';
import { preToolVerdict } from './pty-worker.js';
import { callRawTool } from './raw-tools.js';
import { GOAL_FILES, scratchOf } from './scratch.js';

describe('describePermission', () => {
  it('names the file for edits and marks them reversible', () => {
    expect(describePermission('Edit', { file_path: 'src/a.ts' })).toMatchObject({ what: 'Edit src/a.ts', blastRadius: 'one file in the worktree', reversible: true, plain: 'Change a file inside the project folder' });
  });
  it('shows the command for Bash and marks it irreversible', () => {
    expect(describePermission('Bash', { command: 'rm -rf dist' })).toMatchObject({ what: 'run: rm -rf dist', reversible: false });
  });
  it('flags paths outside the worktree', () => {
    // The named root must exist on this machine (see `isPlace`): /etc does everywhere the suite runs.
    expect(describePermission('Write', { file_path: '/etc/hosts' }, '/wt/slot-1')).toMatchObject({ blastRadius: 'a file OUTSIDE the worktree', reversible: false, plain: 'Change a file OUTSIDE the project folder' });
    // A command's reach is the wall's to hold: the card says where it runs, and reads no path off its words.
    expect(describePermission('Bash', { command: 'cd /etc/nginx && git commit' }, '/wt/slot-1').blastRadius).toBe('shell in the worktree');
    expect(describePermission('Write', { file_path: '/wt/slot-1/a.ts' }, '/wt/slot-1').reversible).toBe(true);
  });
  // The reviewer's look, 2026-11-30: every shell call was irreversible, so a look was carded as one. A line that only
  // reads has nothing for git to take back; a write, a redirect into a file, a delete, a move, a push, an install, a
  // fetch, a program with a writing form and a program the line cannot name are each no look.
  it('marks a line that only reads reversible, and every other line irreversible', () => {
    const looks = ['ls src', 'cat a 2>/dev/null', 'grep -rn x src >&2', 'wc -l a b &>/dev/null', 'ls /etc 2>&1 | head -3'];
    const acts = ['git log --oneline | head', 'git diff "--output=a.ts"', 'rm -rf dist', 'cat a > b', 'cat a >> /dev/null.log', 'mv a b', 'git push origin main', 'npm install', 'curl https://example.com', 'cat a | tee b', "sed -n 'w f' a", 'sort -of a', 'cat2>&1', 'FOO=1 cat a', '/bin/cat a', '$CMD a', 'ls "$(rm -rf x)"'];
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
    // and the CLI keeps its sessions and its own plan documents there. Read as OUTSIDE, it would raise the one card no
    // dial lifts, and full-auto would stop on Briefy's own plumbing. Rooted in `/usr`, which is no scratch: under
    // `/tmp` every one of these would be the jail's scratch.
    const own = '/usr/h/vendor/w-1';
    expect(describePermission('Edit', { file_path: `${own}/plans/a.md` }, '/usr/h/worktrees/r/slot-1', own).blastRadius).toBe("one file in this worker's own home");
    // Every other home stays outside: another worker's, and the daemon's own store beside it.
    expect(describePermission('Edit', { file_path: '/usr/h/vendor/w-2/plans/a.md' }, '/usr/h/worktrees/r/slot-1', own).blastRadius).toBe('a file OUTSIDE the worktree');
    expect(describePermission('Edit', { file_path: '/usr/h/briefy.sqlite' }, '/usr/h/worktrees/r/slot-1', own).blastRadius).toBe('a file OUTSIDE the worktree');
  });
  it('flags network tools', () => {
    expect(describePermission('WebFetch', { url: 'https://x' }).blastRadius).toBe('network');
  });
});

// Tonight's cards (#192, #203, #212, #215, #218): more than 40, most for a log, a probe or a backup in /tmp, each
// read as "shell reaching OUTSIDE the worktree" — while the jail keeps those folders writable as scratch.
describe("the jail's scratch", () => {
  const wt = '/usr/h/worktrees/r/slot-1';
  const card = (tool: string, input: Record<string, unknown>): Verdict => rulingUnder('auto-edits', 'implement', describePermission(tool, input, wt)).verdict;

  it('is scratch, reversible, and no card under the default dial', () => {
    expect(describePermission('Write', { file_path: '/tmp/x' }, wt)).toMatchObject({ blastRadius: "one file in the jail's scratch", reversible: true });
    expect(card('Write', { file_path: '/tmp/x' })).toBe('allow');
  });

  it('is every folder the jail lists, the temp dir it resolves to among them', () => {
    expect(scratchDirs()).toContain(tmpdir());
    expect(describePermission('Write', { file_path: join(tmpdir(), 'probe.log') }, wt).blastRadius).toBe("one file in the jail's scratch");
    // …and a goal's files, its tasks' hand-on.
    expect(describePermission('Write', { file_path: join(paths.goalFiles, 'g176', 'frame.txt') }, wt).blastRadius).toBe("one file in the jail's scratch");
    expect(describePermission('Write', { file_path: join(paths.home, 'briefy.sqlite') }, wt).blastRadius).toBe('a file OUTSIDE the worktree');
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
        expect.soft(rulingUnder('auto-edits', 'implement', write).verdict).toBe('allow');
      const outside = [scratch, `${scratch}-other/probe.log`, join(scratchOf(`${wt}-other`).dir, 'probe.log'), join(scratch, '..', 'probe.log')];
      expect(outside.map((file_path) => describePermission('Write', { file_path }, wt).blastRadius)).toEqual(Array<string>(outside.length).fill('a file OUTSIDE the worktree'));
    } finally {
      vi.unstubAllEnvs();
      Object.defineProperty(paths, 'home', { value: original });
    }
  });

  it('is nowhere else: a write to ~/x is outside', () => {
    const home = join(homedir(), 'x');
    expect(describePermission('Write', { file_path: home }, wt)).toMatchObject({ blastRadius: 'a file OUTSIDE the worktree', reversible: false });
  });

  // The R20 review of #223: a `..` was never resolved, so a path that only starts in /tmp read as scratch.
  it('resolves `..` first: a write that climbs out of /tmp is outside', () => {
    expect(describePermission('Write', { file_path: '/tmp/../etc/hosts' }, wt)).toMatchObject({ blastRadius: 'a file OUTSIDE the worktree', reversible: false });
  });

  it('is never a root itself', () => {
    expect(describePermission('Write', { file_path: '/tmp' }, wt).blastRadius).toBe('a file OUTSIDE the worktree');
  });

  it.skipIf(!existsSync('/private/var/folders'))('is below /private/var/folders, and never that root', () => {
    expect(describePermission('Write', { file_path: '/private/var/folders/ab/probe.log' }, wt).blastRadius).toBe("one file in the jail's scratch");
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
const ask = async (front: Front, o: SpawnOptions, path: string): Promise<void> => {
  if (front === 'stream') {
    const gate = permissionGate(o, { own: join(o.cwd, 'cli'), reporting: new Set() });
    await gate('Write', { file_path: path }, { signal: new AbortController().signal, toolUseID: 'scratch', requestId: 'scratch' });
  } else if (front === 'terminal') {
    await preToolVerdict({
      ...o, factsDir: join(o.cwd, 'cli', 'facts'), reportPath: join(o.cwd, 'report.json'),
      reporting: new Set(), asksDeveloper: new Map(),
    }, { hook_event_name: 'PreToolUse', transcript_path: '', tool_name: 'Write', tool_input: { file_path: path } });
  } else {
    await callRawTool(o, 'write_file', { path, content: '' });
  }
};

/** What a write of each file raised through one front's callback, in a worker of `cwd` with `jail`, every card refused. */
const seenThrough = async (front: Front, at: Pick<SpawnOptions, 'cwd' | 'jail'>, files: readonly string[]): Promise<readonly PermissionRequest[]> => {
  const seen: PermissionRequest[] = [];
  const o: SpawnOptions = { ...rawSpawn({ cwd: at.cwd, onPermission: (req) => { seen.push(req); return Promise.resolve('deny'); } }), jail: at.jail };
  for (const file of files) await ask(front, o, file);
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
    expect([
      join(scratch, '..', 'slot-10', 'probe.txt'),
      join(goalFiles, '..', 'g11', 'red.txt'),
      join(paths.home, 'briefy.sqlite'),
    ].map(reach)).toEqual(Array<string>(3).fill('a file OUTSIDE the worktree'));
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
    const seen = await seenThrough(front, { cwd, jail: { ...unjailed(), scratch, goalFiles } }, [join(scratch, 'probe.txt'), join(goalFiles, 'red.txt')]);
    expect(seen.map((req) => [req.blastRadius, rulingUnder('auto-edits', 'implement', req).verdict])).toEqual([
      ["one file in the jail's scratch", 'allow'],
      ["one file in the jail's scratch", 'allow'],
    ]);
  });
});

// `ffprobe` writes a report or a file by some of its flags, and a reading of those flags is no proof it writes nothing
// (`core/shell-reads.ts readOnlyShell`): a worker on manual is asked for every ffprobe, as for any program that can write.
describe('ffprobe at the gate on manual', () => {
  it('asks a card for ffprobe, plain or writing a report', async () => {
    const cwd = '/usr/h/worktrees/coffee/slot-5';
    const cards = async (command: string): Promise<number> => {
      const m = machineGate('manual', 'deny');
      await m.ask(cwd, { workerId: 'claude-code-4', taskId: '5', mode: 'implement' }, describePermission('Bash', { command }, cwd));
      return m.cards().length;
    };
    expect([await cards('ffprobe -v error -show_format out/final.mp4'), await cards('ffprobe -report out/final.mp4'), await cards('cat out/final.srt')]).toEqual([1, 1, 0]);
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

describe('a target inside a worktree', () => {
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
