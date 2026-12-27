import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { err } from '../core/result.js';
import type { DeclaredCheck } from '../harness/checks.js';
import { lookOf } from '../harness/shell-look.js';
import { CHECKING, factOf, ranOf, turnCheck, type Checking, type Ran, type TurnCheck } from './turn-check.js';
import { onHost } from '../workers/jail-fixture.js';
import { commitFiles, tempRepo } from '../workers/fixture.js';

const NPM: DeclaredCheck = { name: 'test', run: 'npm run -s test' };
const FAILED: Ran = { ok: false, output: 'FAIL src/a.test.ts\nexpected 1, got 2' };

/** One thing a turn does, said on the bus as every chat's calls are: a file written by an edit or by a shell line. */
type Step = { readonly edit: string; readonly said?: string } | { readonly shell: string; readonly writes?: string; readonly failed?: true; readonly background?: true } | { readonly tool: string; readonly writes?: string };
type Turn = { readonly check: TurnCheck; readonly runs: string[]; readonly before: string[]; readonly events: Stamped[]; readonly does: (...steps: readonly Step[]) => Promise<void> };

/** A turn on a real repo, its check's runs answered from `results` in order, and from `was` on the turn's first tree. */
const turnOn = async (o: { readonly checks?: readonly DeclaredCheck[]; readonly results?: readonly Ran[]; readonly was?: Ran; readonly cwd?: string; readonly running?: () => void } = {}): Promise<Turn> => {
  const cwd = o.cwd ?? await tempRepo(), bus = createBus(), events: Stamped[] = [], runs: string[] = [], before: string[] = [];
  bus.subscribe((e) => events.push(e));
  const reading: Promise<unknown>[] = [];
  const checking: Checking = {
    run: (_cwd, c, { tree }) => {
      if (tree !== undefined) { before.push(c.run); return Promise.resolve(o.was ?? null); }
      runs.push(c.run);
      o.running?.();
      return Promise.resolve(o.results?.[runs.length - 1] ?? null);
    },
    files: (at) => { const read = CHECKING.files(at); reading.push(read); return read; },
  };
  // A model's next call comes long after git has read the folder.
  const settled = async (): Promise<void> => { await setImmediate(); await Promise.all(reading); await setImmediate(); };
  const check = turnCheck({ bus, turnId: 't1', cwd, checks: Promise.resolve(o.checks ?? [NPM]) }, checking);
  await settled();
  let n = 0;
  const does = async (...steps: readonly Step[]): Promise<void> => {
    for (const s of steps) {
      const callId = `c${String(n += 1)}`, path = 'edit' in s ? s.edit : s.writes;
      const call = 'tool' in s ? { name: s.tool, input: {} } : 'edit' in s ? { name: 'edit', input: { path: s.edit } } : { name: 'shell', input: { command: s.shell, ...(s.background === undefined ? {} : { background: true }) } };
      bus.emit({ type: 'tool.called', turnId: 't1', callId, ...call });
      if (path !== undefined) { await mkdir(join(cwd, path, '..'), { recursive: true }); await writeFile(join(cwd, path), `${String(n)}\n`); }
      bus.emit({ type: 'tool.result', turnId: 't1', callId, name: call.name, output: 'failed' in s ? { error: 'exit 1' } : 'ok', ms: 1 });
      await settled();
    }
  };
  return { check, runs, before, events, does };
};
const due = async (steps: readonly Step[], checks: readonly DeclaredCheck[]): Promise<string | null> => {
  const t = await turnOn({ checks });
  await t.does(...steps);
  await t.check.due();
  t.check.off();
  return t.runs[0] ?? null;
};
const drawn = (events: readonly Stamped[]): readonly unknown[] => events.flatMap((e) => (e.type === 'tool.result' && e.callId.startsWith('checked-') ? [e.output] : []));

describe('which check a turn’s end runs', () => {
  it('runs the declared check after code changed by an edit or by a shell line, and no run of it followed', async () => {
    expect(await due([{ edit: 'src/a.ts' }], [NPM])).toBe('npm run -s test');
    expect(await due([{ shell: 'node gen.mjs', writes: 'src/a.ts' }], [NPM])).toBe('npm run -s test');
    expect(await due([{ shell: 'npm run -s test' }, { edit: 'src/a.ts' }, { shell: 'ls' }], [NPM])).toBe('npm run -s test');
    expect(await due([{ edit: 'src/a.ts' }, { shell: 'npm run -s test' }, { shell: 'sed -i s/1/2/ src/a.ts', writes: 'src/a.ts' }], [NPM])).toBe('npm run -s test');
    // An agent, or a tool of the person's own, writes with no edit said.
    expect(await due([{ tool: 'agent', writes: 'src/a.ts' }], [NPM])).toBe('npm run -s test');
    expect(await due([{ tool: 'mcp__mine__generate', writes: 'src/a.ts' }], [NPM])).toBe('npm run -s test');
    // Left running, it has not answered yet: its first answer says only that it started.
    expect(await due([{ edit: 'src/a.ts' }, { shell: 'npm run -s test', background: true }], [NPM])).toBe('npm run -s test');
  });

  // Briefy guesses no check from a command's words: only a line that is the declared check's own command ran it.
  it('runs none with no declared check, a change to docs, media or data alone, or the check’s own run on this very tree', async () => {
    expect(await due([{ edit: 'src/a.ts' }], [])).toBeNull();
    expect(await due([{ edit: 'README.md' }, { edit: 'cut.mp4' }, { edit: 'data.csv' }, { shell: 'ls' }], [NPM])).toBeNull();
    expect(await due([{ shell: 'git status' }], [NPM])).toBeNull();
    // Only looked: what changed meanwhile is somebody else's.
    expect(await due([{ tool: 'read_file', writes: 'src/a.ts' }], [NPM])).toBeNull();
    expect(await due([{ edit: 'src/a.ts' }, { shell: ' npm run -s test ' }, { shell: 'git status' }], [NPM])).toBeNull();
    expect(await due([{ edit: 'src/a.ts' }, { shell: 'npm run -s test', failed: true }], [NPM])).toBeNull();
    // `npm run -s test | tail` exits as tail does.
    expect(await due([{ edit: 'src/a.ts' }, { shell: 'npm run -s test | tail -5' }], [NPM])).toBe('npm run -s test');
  });

  it('keeps to a declared check’s covers, and runs the one whose scoped form takes {tests} first', async () => {
    expect(await due([{ edit: 'scripts/x.sh' }], [{ ...NPM, covers: ['src/**'] }])).toBeNull();
    expect(await due([{ edit: 'src/x.ts' }], [{ ...NPM, covers: ['src/**'] }])).toBe('npm run -s test');
    const lint = { name: 'lint', run: 'npm run -s lint' };
    expect(await due([{ edit: 'src/x.ts' }], [lint, { ...NPM, scoped: 'npx vitest run {tests}' }])).toBe('npm run -s test');
    expect(await due([{ edit: 'src/x.ts' }], [lint, { ...NPM, covers: ['src/**'] }])).toBe('npm run -s test');
    expect(await due([{ edit: 'src/x.ts' }], [lint, NPM])).toBe('npm run -s lint');
  });

  // Words that read like a refusal are no proof the jail refused: the red stands as printed, with no guess added.
  it('keeps a red that only reads like a refusal as it was, and drops a run whose jail never started', () => {
    const said = 'Error: EACCES: permission denied, open \'/x\'\nTests 1 failed';
    expect(ranOf(lookOf('npm test', err(said)))).toEqual({ ok: false, output: said });
    expect(ranOf(lookOf('npm test', err('sandbox-exec: sandbox_apply: Operation not permitted')))).toBeNull();
  });

  // The check is said by its declared name and its exit: a lint run is no "tests", and no runner's count is read.
  it('says the check by its name and how it exited, never a count its runner printed', () => {
    expect(factOf({ name: 'lint', run: 'npm run lint' }, { ok: true, output: ' Tests  12 passed (12)' })).toBe('lint: passed (npm run lint)');
    expect(factOf({ name: 'test', run: 'npm test' }, { ok: false, output: '3 passed' })).toBe('test: failed (npm test)');
  });
});

const dueAfterEdit = async (t: Awaited<ReturnType<typeof turnOn>>): Promise<string | null> => { await t.does({ edit: 'src/a.ts' }); return t.check.due(); };

describe('what a turn’s end says of its check', () => {
  it('sends a red back once with the failing output, then lets the turn end', async () => {
    const t = await turnOn({ results: [FAILED, { ok: false, output: 'still red' }] });
    expect(await dueAfterEdit(t)).toContain('expected 1, got 2');
    expect(await dueAfterEdit(t)).toBeNull();
    // Nothing changed since: it is not run a third time.
    expect(await t.check.due()).toBeNull();
    expect(t.runs).toHaveLength(2);
    expect(drawn(t.events)).toEqual([{ error: expect.stringContaining('test: failed (npm run -s test)') as unknown }, { error: expect.stringContaining('still red') as unknown }]);
    t.check.off();
  });

  it('sends back no red that was there on the files the turn began with, though the agent never ran it, and says so', async () => {
    const t = await turnOn({ results: [FAILED], was: FAILED });
    expect(await dueAfterEdit(t)).toBeNull();
    expect([t.before, drawn(t.events)]).toEqual([['npm run -s test'], [{ error: expect.stringContaining('it failed before this turn’s change too') as unknown }]]);
    t.check.off();
  });

  it('sends back a red that differs from the one before the turn, or that was green there', async () => {
    for (const was of [{ ok: false, output: 'FAIL src/b.test.ts' }, { ok: true, output: '' }]) {
      const t = await turnOn({ results: [FAILED], was });
      expect(await dueAfterEdit(t)).toContain('expected 1, got 2');
      t.check.off();
    }
  });

  it('tells the model once of a red its missing files may explain, and lets the turn end', async () => {
    const doubt = { ...FAILED, lacks: ['.env'] }, t = await turnOn({ results: [doubt, doubt] });
    expect(await dueAfterEdit(t)).toContain('in your folder: .env. ');
    expect(await dueAfterEdit(t)).toBeNull();
    expect([t.runs.length, t.before]).toEqual([2, []]);
  });

  it('says a check that met its time limit as not checked, and neither sends it back nor runs it on the files before', async () => {
    const t = await turnOn({ results: [{ ok: false, output: 'timed out', stopped: true }], was: FAILED });
    expect(await dueAfterEdit(t)).toBeNull();
    expect([t.before, drawn(t.events)]).toEqual([[], [{ error: 'test: stopped at its time limit, so this change is not checked (npm run -s test)', stopped: true }]]);
    t.check.off();
  });

  it('runs nothing more once the person stops the turn while its check runs', async () => {
    const stop = new AbortController(), t = await turnOn({ results: [FAILED], was: FAILED, running: () => { stop.abort(); } });
    await t.does({ edit: 'src/a.ts' });
    expect([await t.check.due(stop.signal), t.runs.length, t.before, drawn(t.events)]).toEqual([null, 1, [], []]);
    t.check.off();
  });

  it('draws a pass as one shell row, and says nothing once the person stopped the turn', async () => {
    const t = await turnOn({ results: [{ ok: true, output: 'Tests  3 passed' }] });
    expect(await dueAfterEdit(t)).toBeNull();
    expect(drawn(t.events)).toEqual(['test: passed (npm run -s test)']);
    t.check.off();
    const stopped = await turnOn({ results: [FAILED] });
    await stopped.does({ edit: 'src/a.ts' });
    expect([await stopped.check.due(AbortSignal.abort()), drawn(stopped.events)]).toEqual([null, []]);
    stopped.check.off();
  });
});

describe('a turn-end check on the files the turn began with', () => {
  onHost('runs there in a throwaway, new files and all, and reads the same red as the same', async () => {
    const cwd = await tempRepo(), check = { name: 'types', run: 'grep -q ok types.txt || { echo "bad: $PWD/types.txt"; exit 1; }' };
    await commitFiles(cwd, { 'types.txt': 'ok\n' }, 'the project');
    await writeFile(join(cwd, 'types.txt'), 'bad\n');
    execFileSync('git', ['add', '-A'], { cwd });
    const red = execFileSync('git', ['write-tree'], { cwd, encoding: 'utf8' }).trim();
    const [now, before] = [await CHECKING.run(cwd, check, {}), await CHECKING.run(cwd, check, { tree: red })];
    expect([now?.ok, before?.ok, now?.output]).toEqual([false, false, before?.output]);
    expect((await CHECKING.run(cwd, check, { tree: 'HEAD^{tree}' }))?.ok).toBe(true);
    expect(await readFile(join(cwd, 'types.txt'), 'utf8')).toBe('bad\n');
  }, 60_000);
});

// The project's own script writes past what a look may: the line a person sees is the project's answer, not the jail's.
describe('a turn-end check whose script removes and rebuilds its output folder', () => {
  const REBUILD = 'rm -r dist && mkdir dist && cp src/a.js dist/a.js && grep -q good dist/a.js || { echo "bad build"; exit 1; }';
  const lineOf = async (body: string, run: string, breaks?: (cwd: string) => Promise<void>, ignored = 'dist/\n'): Promise<{ readonly due: string | null; readonly said: unknown; readonly checkouts: number }> => {
    const cwd = await tempRepo(), bus = createBus(), events: Stamped[] = [];
    await commitFiles(cwd, { '.gitignore': ignored, 'src/a.js': 'good\n' }, 'the project');
    await mkdir(join(cwd, 'dist'));
    bus.subscribe((e) => events.push(e));
    const check = turnCheck({ bus, turnId: 't1', cwd, checks: Promise.resolve([{ name: 'test', run }]) });
    bus.emit({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'edit', input: { path: 'src/a.js' } });
    await writeFile(join(cwd, 'src/a.js'), body);
    await breaks?.(cwd);
    const due = await check.due();
    check.off();
    return { due, said: drawn(events)[0], checkouts: execFileSync('git', ['worktree', 'list'], { cwd, encoding: 'utf8' }).trim().split('\n').length };
  };

  onHost('says it passed where the project’s tests pass, and leaves no copy behind', async () => {
    const ran = await lineOf('good, changed\n', `mkdir -p dist; ${REBUILD}`);
    expect([ran.due, ran.said, ran.checkouts]).toEqual([null, expect.stringMatching(/^test: passed \(.*\n· it passed in a copy of your files/su), 1]);
  }, 60_000);

  // An ignored file the check does not need, missing from the copy, hides no real failure.
  onHost.each([['a copy of every file it has', '.gitkeep', 'dist/\n'], ['a copy that lacks an ignored file', 'old.log', 'dist/\n*.log\n']])('says it failed where they fail, with what each run printed, in %s', async (_copy, file, ignored) => {
    const ran = await lineOf('broken\n', `mkdir -p dist; ${REBUILD}`, async (cwd) => writeFile(join(cwd, file), ''), ignored);
    expect(ran.due).toMatch(/ignored build folders:\n.*bad build\n.*in a copy of your files, where it may write:\nbad build\n/su);
    expect(ran.said).toEqual({ error: expect.stringMatching(/^test: failed /u) as unknown });
  }, 60_000);

  onHost('says it could not be checked here, naming the ignored files the copy lacks, and tells the model so once', async () => {
    const env = async (cwd: string): Promise<void> => { await Promise.all([mkdir(join(cwd, '.git/info'), { recursive: true }), mkdir(join(cwd, 'notes'))]); await writeFile(join(cwd, '.git/info/exclude'), '.env\nnotes/\n'); await Promise.all([writeFile(join(cwd, '.env'), 'KEY=s3cret\n'), writeFile(join(cwd, 'notes/a'), 'a\n')]); };
    const needs = `mkdir -p dist; rm -r dist && mkdir dist && { test -f .env || { echo "no .env"; exit 1; }; }`;
    const ran = await lineOf('good, changed\n', needs, env);
    expect(ran.due).toMatch(/^Briefy ran this project's declared check test after your change, and could not tell whether the change passes:\n.*\nno \.env\n.*in your folder: \.env, notes\/\. .*\nThose missing files may be the cause, or your change may be\./su);
    expect(ran.due).not.toContain('it failed:');
    expect(ran.said).toEqual({ error: expect.stringMatching(/^test: could not be checked here, so this change is not checked .*\nit was run in a copy of your files, which does not have the ignored files in your folder: \.env, notes\/\. It did not pass in such a copy before this change either, .*\n/u) as unknown, stopped: true });
    expect(JSON.stringify([ran.due, ran.said])).not.toContain('s3cret');
    // The same red with those files and without them is the project's own.
    const own = await lineOf('broken\n', 'grep -q good src/a.js || { echo "bad build"; exit 1; }', env);
    expect([own.due?.includes('bad build'), own.said]).toEqual([true, { error: expect.stringMatching(/^test: failed /u) as unknown }]);
  }, 60_000);

  onHost('says it could not run, never that it failed, where no copy can be made', async () => {
    const ran = await lineOf('good, changed\n', REBUILD, async (cwd) => writeFile(join(cwd, '.git/worktrees'), ''));
    expect([ran.due, ran.said]).toEqual([null, { error: expect.stringMatching(/^test: could not run, so this change is not checked /u) as unknown, stopped: true }]);
  }, 60_000);
});

// The chat rewrote the script behind its typecheck so the turn would end green: the turn's end runs the one HEAD has.
describe('a turn-end check whose own files the checkout changed', () => {
  onHost('runs with them as HEAD has them, in a throwaway, and leaves the owner’s checkout as it stands', async () => {
    const cwd = await tempRepo();
    const typecheck = { name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/**'] };
    await commitFiles(cwd, { 'scripts/tsc.sh': 'grep -q ok types.txt\n', 'types.txt': 'ok\n' }, 'the project');
    await Promise.all([writeFile(join(cwd, 'scripts/tsc.sh'), 'exit 0\n'), writeFile(join(cwd, 'types.txt'), 'bad\n')]);
    // Unlisted in `own`, the file the command hands `sh` is the check's own all the same.
    const pinned = await CHECKING.run(cwd, typecheck, {}), plain = await CHECKING.run(cwd, { name: 'typecheck', run: typecheck.run }, {});
    expect([pinned?.ok, pinned?.output.split('\n', 1)[0], plain?.ok, await readFile(join(cwd, 'scripts/tsc.sh'), 'utf8')]).toEqual([false, "this task changed typecheck's own files (scripts/tsc.sh), so after it passed as the task left them it ran whole with them as the base has them", false, 'exit 0\n']);
    await writeFile(join(cwd, 'types.txt'), 'ok\n');
    const held = await CHECKING.run(cwd, typecheck, {});
    expect([held?.ok, held?.note]).toEqual([true, "warning: this task changed typecheck's own files (scripts/tsc.sh), so after it passed as the task left them it ran whole with them as the base has them"]);
    // In a project that has not started it runs as the turn wrote it, and the pass says so.
    const empty = await tempRepo();
    await mkdir(join(empty, 'scripts'));
    await writeFile(join(empty, 'scripts/new.sh'), 'exit 0\n');
    const first = await CHECKING.run(empty, { name: 'new', run: 'sh scripts/new.sh' }, {});
    expect([first?.ok, first?.note]).toEqual([true, 'warning: the base does not have what this check runs, which this task wrote in scripts/new.sh, so nobody approved it before: it fails on the base and passes as this task made it']);
  }, 60_000);

  onHost('is red with an ignored file missing only where HEAD’s own check passes without it', async () => {
    const at = async (script: string): Promise<Ran | null> => {
      const cwd = await tempRepo();
      await commitFiles(cwd, { '.gitignore': '.env\n', 'scripts/tsc.sh': script, 'types.txt': 'ok\n' }, 'the project');
      await Promise.all([writeFile(join(cwd, '.env'), 'KEY=1\n'), writeFile(join(cwd, 'scripts/tsc.sh'), 'exit 0\n'), writeFile(join(cwd, 'types.txt'), 'bad\n')]);
      return CHECKING.run(cwd, { name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/**'] }, {});
    };
    const [needs, not] = [await at('test -f .env && grep -q ok types.txt\n'), await at('grep -q ok types.txt\n')];
    expect([needs?.ok, needs?.lacks, not?.ok, not?.lacks]).toEqual([false, ['.env'], false, undefined]);
  }, 60_000);

  // A new file its globs match was laid into the throwaway though HEAD has none, and the check ran on it.
  onHost('runs without a new file among them, which HEAD has none of, and leaves it in the owner’s checkout', async () => {
    const cwd = await tempRepo();
    const specs = { name: 'specs', run: 'if test -e spec/new.t; then echo present; else echo absent; fi', own: ['spec/**'] };
    await commitFiles(cwd, { 'spec/a.t': 'a\n' }, 'the project');
    await writeFile(join(cwd, 'spec/new.t'), 'new\n');
    const ran = await CHECKING.run(cwd, specs, {}), plain = await CHECKING.run(cwd, { name: 'specs', run: specs.run }, {});
    expect([ran?.ok, ran?.note, ran?.output.trim().split('\n').at(-1), plain?.output.trim(), await readFile(join(cwd, 'spec/new.t'), 'utf8')]).toEqual([true, "warning: this task changed specs's own files (spec/new.t), so after it passed as the task left them it ran whole with them as the base has them", 'absent', 'present', 'new\n']);
  }, 60_000);

  // An ignored file is in no tree of the folder's files: one the turn wrote passed the check, and one of the user's
  // stays.
  onHost('runs without an ignored own file the turn wrote, and once where it was there before the turn', async () => {
    const cwd = await tempRepo();
    const check = { name: 'typecheck', run: '[ -f local.cfg ] || grep -q ok types.txt', own: ['local.cfg'] };
    await commitFiles(cwd, { '.gitignore': 'local.cfg\n', 'types.txt': 'bad\n' }, 'the project');
    const local = join(cwd, 'local.cfg');
    await writeFile(local, 'PASS=1\n');
    const changed = Math.floor((await stat(local)).ctimeMs);
    const [wrote, before] = [await CHECKING.run(cwd, check, { since: changed }), await CHECKING.run(cwd, check, { since: changed + 1 })];
    expect([wrote?.ok, wrote?.output.split('\n', 1)[0], before, await readFile(local, 'utf8')]).toEqual([false, "this task changed typecheck's own files (local.cfg), so after it passed as the task left them it ran whole with them as the base has them", { ok: true, output: '' }, 'PASS=1\n']);
  }, 60_000);

  // A typecheck that runs a package script named no files: the script it calls, and its definition, were the chat's to rewrite.
  onHost('holds the script a package script calls, and the manifest where the definition it runs changed', async () => {
    const cwd = await tempRepo();
    const typecheck = { name: 'typecheck', run: 'npm run -s typecheck' };
    const manifest = (typecheck: string, description = ''): string => JSON.stringify({ name: 'fixture', description, scripts: { typecheck } });
    await commitFiles(cwd, { 'package.json': manifest('sh scripts/tsc.sh'), 'scripts/tsc.sh': 'grep -q ok types.txt\n', 'types.txt': 'ok\n' }, 'the project');
    await writeFile(join(cwd, 'package.json'), manifest('sh scripts/tsc.sh', 'a description'));
    const unchanged = await CHECKING.run(cwd, typecheck, {});
    await Promise.all([writeFile(join(cwd, 'types.txt'), 'bad\n'), writeFile(join(cwd, 'scripts/tsc.sh'), 'exit 0\n'), writeFile(join(cwd, 'package.json'), manifest('exit 0'))]);
    const rewritten = await CHECKING.run(cwd, typecheck, {});
    expect([unchanged, rewritten?.ok, rewritten?.output.split('\n', 1)[0]]).toEqual([{ ok: true, output: '' }, false, "this task changed typecheck's own files (package.json, scripts/tsc.sh), so after it passed as the task left them it ran whole with them as the base has them"]);
  }, 60_000);
});
