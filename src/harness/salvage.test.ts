import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { err, ok } from '../core/result.js';
import { commitFiles, fixtureRepo, gitIn, headSha } from '../workers/fixture.js';
import { ownHomeEach } from '../workers/home-fixture.js';
import { emptyReport, NO_REPORT } from '../workers/report.js';
import { changesOf, keep, keptLine, keptOn, salvaged } from './salvage.js';
import { createAsker } from './ask.js';
import { createBus } from '../core/events.js';
import { stoppedBy } from '../core/words.js';
import { useKeptOut } from '../core/secrets.js';
import { git } from '../core/git-output.js';
import { secretLanding } from '../workers/landed-secrets.js';

// A yes said here is kept in a home of this file's own, so it passes no other file's landing.
ownHomeEach();

describe('salvaged', () => {
  it('a session that committed but sent no report is handed to the verifier with every changed path', async () => {
    const cwd = await fixtureRepo({ 'a.txt': 'a\n', 'gone.txt': 'x\n' }, 'base');
    const base = headSha(cwd);
    execFileSync('git', ['-C', cwd, 'rm', '-q', 'gone.txt']);
    await commitFiles(cwd, { 'a.txt': 'a2\n', 'b.txt': 'b\n' }, 'work');
    const r = await salvaged(err(NO_REPORT), { cwd, base });
    const report = r.ok ? r.value : null;
    expect(report?.confidence).toBe(0);
    // What judges it is the verdict's to say: a repo may declare no check at all.
    expect(report?.summary).toBe('salvaged: the work is in 1 commit touching 3 paths, but the worker sent no report — this line was read from git');
    expect(new Set(report?.changes.map((c) => `${c.kind} ${c.path}`))).toEqual(new Set(['modified a.txt', 'added b.txt', 'deleted gone.txt']));
  });
  it('nothing committed stays the failure it was', async () => {
    const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
    expect(await salvaged(err(NO_REPORT), { cwd, base: headSha(cwd) })).toEqual(err(NO_REPORT));
  });
  it('any other ending, and any report, pass through untouched', async () => {
    const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
    expect(await salvaged(err('worker threw: aborted'), { cwd, base: headSha(cwd) })).toEqual(err('worker threw: aborted'));
    const report = ok(emptyReport({ summary: 'done' }));
    expect(await salvaged(report, { cwd, base: headSha(cwd) })).toBe(report);
  });
  it('reads a rename as the path it became', () => {
    expect(changesOf('R100\told.ts\tnew.ts\nM\tx.ts\n').map((c) => [c.kind, c.path])).toEqual([
      ['modified', 'new.ts'],
      ['modified', 'x.ts'],
    ]);
  });
});

// S110: #250 was stopped at its leg cap with twelve files changed and nothing committed.
/** A checkout on a detached HEAD that ignores `ignored.log`, with these files written over it and left uncommitted. */
const leftWith = async (files: Readonly<Record<string, string>>): Promise<{ readonly cwd: string; readonly base: string }> => {
  const cwd = await fixtureRepo({ 'a.txt': 'a\n', '.gitignore': 'ignored.log\n' }, 'base');
  const base = headSha(cwd);
  gitIn(cwd, ['checkout', '-q', '--detach']);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(cwd, path), text);
  return { cwd, base };
};

/** An asker that answers every card `answer` at once, and the cards it was shown. */
const answering = (answer: string): { readonly asker: ReturnType<typeof createAsker>; readonly cards: string[] } => {
  const bus = createBus(), asker = createAsker(bus), cards: string[] = [];
  bus.subscribe((e) => { if (e.type === 'question.asked') { cards.push(`${e.text} [${e.options.join('|')}]`); asker.answer(e.questionId, answer, 'owner'); } });
  return { asker, cards };
};

describe('keep', () => {
  it('names the report save when its worker dies on a now-clean tree', async () => {
    const { cwd } = await leftWith({ 'a.txt': 'saved at report\n' });
    const kept = await keep(cwd, '7', { message: 'Keep the reported change', told: () => undefined });
    if (!kept.ok || kept.value === null) throw new Error('the report did not save its work');
    const stopped = await keptOn(err('exit 143'), { cwd, taskId: '7', died: true, byYou: new Map(), reported: kept.value });
    expect(stopped).toEqual(err(`exit 143${keptLine(kept)}`));
  });

  it.each(['completed', 'paused by you; /resume to continue', 'killed by you', 'real hang', 'worker threw', 'exit 143'])('keeps uncommitted work only where its worker died: %s', async (stop) => {
    const { cwd, base } = await leftWith({ 'a.txt': 'preserved\n' });
    const outcome = stop === 'completed' ? ok(emptyReport({ summary: 'finished' })) : err(stop);
    const capped = stop === 'exit 143';
    const result = await keptOn(outcome, {
      cwd, taskId: '7',
      died: capped,
      byYou: new Map(stop.includes('by you') ? [['7', stop]] : []),
    });
    expect(gitIn(cwd, ['rev-list', '--count', `${base}..HEAD`])).toBe(capped ? '1' : '0');
    expect(gitIn(cwd, ['rev-parse', 'main'])).toBe(base);
    if (capped) {
      expect(gitIn(cwd, ['show', 'HEAD:a.txt'])).toBe('preserved');
      expect(result.ok ? '' : result.error).toContain(stop);
    } else expect(result).toEqual(stop === 'killed by you' ? err('killed by you — 1 changed file uncommitted, kept in its worktree') : outcome);
  });

  // Bench task h-7f106085 (2026-12-03): the fix was made and its test passed, then the CLI was ended (exit 143) before it
  // reported; nothing was committed, so the branch held nothing and the work went with the worktree.
  it.each([
    ['The installed CLI exited with code 143.', {}, true],
    ['worker ran too long', {}, true],
    ['paused by you; /resume to continue', {}, false],
    ['killed by you', { byYou: true }, false],
    ['The installed CLI exited with code 143.', { untouched: true }, false],
  ] as const)('keeps a dead worker’s uncommitted build as a work-in-progress commit: %s %o', async (stop, how, keeps) => {
    const { cwd, base } = await leftWith({ 'a.txt': 'fixed\n' });
    const result = await keptOn(err(stop), { cwd, taskId: '7', byYou: new Map('byYou' in how ? [['7', stop]] : []), died: !('untouched' in how) });
    expect(gitIn(cwd, ['rev-list', '--count', `${base}..HEAD`])).toBe(keeps ? '1' : '0');
    if (!keeps) { expect(result).toEqual(err('byYou' in how ? `${stop} — 1 changed file uncommitted, kept in its worktree` : stop)); return; }
    expect([gitIn(cwd, ['show', 'HEAD:a.txt']), gitIn(cwd, ['log', '-1', '--format=%s']), gitIn(cwd, ['rev-parse', 'main'])]).toEqual(['fixed', 'Work in progress: kept when its worker stopped', base]);
    expect(result).toEqual(err(`${stop} — its uncommitted work is kept as ${headSha(cwd).slice(0, 8)} on its branch`));
  });

  // The chat said nothing was built over 21 new files in one new folder, which git's status names as one line.
  it('says how many files a kill left uncommitted, each file of a new folder counted, and nothing over a clean checkout', async () => {
    const { cwd, base } = await leftWith({ 'a.txt': 'a2\n', 'ignored.log': 'x\n' }), stop = 'killed by you: stopped with /kill';
    mkdirSync(join(cwd, 'src'));
    for (const name of ['parse.ts', 'check.ts', 'print.ts']) writeFileSync(join(cwd, 'src', name), 'x\n');
    const killed = (at: string): ReturnType<typeof keptOn> => keptOn(err(stop), { cwd: at, taskId: '7', byYou: new Map([['7', stop]]), died: true });
    const said = await killed(cwd), message = said.ok ? '' : said.error;
    expect([message, headSha(cwd)]).toEqual([`${stop} — 4 changed files uncommitted, kept in its worktree`, base]);
    expect(stoppedBy(message)).toBe('by you with /kill — 4 changed files uncommitted, kept in its worktree');
    expect(await killed((await leftWith({ 'ignored.log': 'x\n' })).cwd)).toEqual(err(stop));
  });

  it('keeps a stopped task’s uncommitted work as one commit on the HEAD its branch follows, never an ignored file', async () => {
    const { cwd, base } = await leftWith({ 'a.txt': 'a2\n', 'b.txt': 'b\n', 'ignored.log': 'x\n' });
    const kept = await keep(cwd, '7');
    const sha = kept.ok ? kept.value : null;
    expect(sha).toBe(headSha(cwd));
    expect(gitIn(cwd, ['rev-list', '--count', `${base}..HEAD`])).toBe('1');
    expect(gitIn(cwd, ['show', '--name-only', '--format=', 'HEAD']).split('\n').sort()).toEqual(['a.txt', 'b.txt']);
    expect(gitIn(cwd, ['log', '-1', '--format=%B'])).toContain('R29');
    // Which task it was is its trace, never a number in the subject (2026-10-29).
    expect([gitIn(cwd, ['log', '-1', '--format=%s']), gitIn(cwd, ['log', '-1', '--format=%(trailers:key=Briefy-Task,valueonly)']).trim()]).toEqual(['Keep the work a cap stopped before it was committed', '7']);
    expect(gitIn(cwd, ['rev-parse', 'main'])).toBe(base);
    expect(keptLine(kept)).toContain((sha ?? '').slice(0, 8));
  });
  // Long names, so the listing is past Node's own 1 MiB for a program's answer, and the paths past a command line's room.
  it.each([undefined, { message: 'Keep the reported change', told: (): void => undefined }])('keeps the work of a task that made thousands of files: %o', async (reported) => {
    const { cwd, base } = await leftWith({ 'a.txt': 'a2\n' });
    const deep = join(cwd, ...Array.from({ length: 4 }, () => 'd'.repeat(200)));
    mkdirSync(deep, { recursive: true });
    for (let i = 0; i < 2600; i += 1) writeFileSync(join(deep, `f${String(i)}.txt`), 'x\n');
    const kept = await keep(cwd, '7', reported);
    expect(kept).toEqual(ok(headSha(cwd)));
    expect(gitIn(cwd, ['diff', '--shortstat', `${base}..HEAD`])).toContain('2601 files changed');
    expect(gitIn(cwd, ['status', '--porcelain'])).toBe('');
  }, 60_000);

  it('leaves secret-named files out, named in the message, and stops with the file named where one holds a key Briefy holds', async () => {
    const { cwd } = await leftWith({ 'a.txt': 'a2\n', '.env': 'PORT=1\n', 'server.key': 'fixture\n', 'test-credentials.json': '{}\n' });
    gitIn(cwd, ['add', '.env']);
    expect((await keep(cwd, '7')).ok).toBe(true);
    expect(gitIn(cwd, ['show', '--name-only', '--format=', 'HEAD'])).toBe('a.txt');
    expect(gitIn(cwd, ['log', '-1', '--format=%B'])).toContain('Left in the worktree as secrets: .env (named as secrets are), server.key (named as secrets are), test-credentials.json (named as secrets are).');
    expect(gitIn(cwd, ['show', ':.env'])).toBe('PORT=1');
    vi.stubEnv('OPENAI_API_KEY', 'sk-held-key-value-0123456789');
    try {
      const held = await leftWith({ 'a.txt': 'a2\n', 'config.txt': 'key=sk-held-key-value-0123456789\n' });
      const kept = await keep(held.cwd, '7');
      expect([kept, headSha(held.cwd)]).toEqual([err('config.txt holds a key Briefy holds, so nothing is committed: take the key out and read it from the environment'), held.base]);
      expect(keptLine(kept)).toContain('config.txt holds a key Briefy holds');
      // Named as a secret, it stays out whatever the card would say, and the rest is kept.
      const yes = answering('commit'), named = await leftWith({ 'a.txt': 'a2\n', '.env': 'KEY=sk-held-key-value-0123456789\n' });
      const ended = await keptOn(err('exit 143'), { cwd: named.cwd, taskId: '7', died: true, byYou: new Map(), asker: yes.asker });
      expect([yes.cards, gitIn(named.cwd, ['show', '--name-only', '--format=', 'HEAD']), ended]).toEqual([
        [], 'a.txt', err(`exit 143 — its uncommitted work is kept as ${headSha(named.cwd).slice(0, 8)} on its branch — left uncommitted in its worktree as secrets: .env (holds a key Briefy holds)`),
      ]);
    } finally { vi.unstubAllEnvs(); }
  });
  // The card can be up for minutes while the worker still writes: what it cleared before is read again once it is answered.
  it('reads the rest again once its card is answered, and leaves out unasked a file that took a secret meanwhile', async () => {
    const bus = createBus(), asker = createAsker(bus), { cwd } = await leftWith({ 'a.txt': 'a2\n', 'notes.md': 'plain\n', '.env': 'PORT=1\n' });
    bus.subscribe((e) => { if (e.type === 'question.asked') { writeFileSync(join(cwd, 'notes.md'), `plain\nghp_${'c'.repeat(36)}\n`); asker.answer(e.questionId, 'leave out', 'owner'); } });
    const ended = await keptOn(err('exit 143'), { cwd, taskId: '7', died: true, byYou: new Map(), asker });
    expect([gitIn(cwd, ['show', '--name-only', '--format=', 'HEAD']), ended]).toEqual([
      'a.txt', err(`exit 143 — its uncommitted work is kept as ${headSha(cwd).slice(0, 8)} on its branch — left uncommitted in its worktree as secrets: .env (named as secrets are), notes.md (holds a credential in its vendor’s format)`),
    ]);
  });
  // A file named like a secret was left out with no way to say yes, and a dead worker that changed only such files
  // ended with nothing said of them.
  it('asks before committing a secret-named file, commits it on a yes, and names it in the end note otherwise', async () => {
    const yes = answering('commit'), both = await leftWith({ 'a.txt': 'a2\n', '.env': 'PORT=1\n' });
    const kept = await keptOn(err('exit 143'), { cwd: both.cwd, taskId: '7', died: true, byYou: new Map(), asker: yes.asker });
    expect([yes.cards, gitIn(both.cwd, ['show', '--name-only', '--format=', 'HEAD']).split('\n').sort(), kept]).toEqual([
      ['This task’s commit leaves out .env (named as secrets are). Commit it too? [leave out|commit]'], ['.env', 'a.txt'], err(`exit 143 — its uncommitted work is kept as ${headSha(both.cwd).slice(0, 8)} on its branch`),
    ]);
    const no = answering('leave out'), only = await leftWith({ '.env': 'PORT=1\n', 'id_rsa': 'key\n' });
    const ended = await keptOn(err('exit 143'), { cwd: only.cwd, taskId: '7', died: true, byYou: new Map(), asker: no.asker });
    expect([no.cards.length, headSha(only.cwd), ended]).toEqual([1, only.base, err('exit 143 — left uncommitted in its worktree as secrets: .env (named as secrets are), id_rsa (named as secrets are)')]);
    const nobody = answering('commit'), unasked = await leftWith({ '.env': 'PORT=1\n' });
    const quiet = await keptOn(err('exit 143'), { cwd: unasked.cwd, taskId: '7', died: true, byYou: new Map(), asker: nobody.asker, nobodyAsked: () => true });
    expect([nobody.cards, headSha(unasked.cwd), quiet]).toEqual([[], unasked.base, err('exit 143 — left uncommitted in its worktree as secrets: .env (named as secrets are)')]);
  });
  it('asks at this machine alone before committing a secret-named file of a worker with no sandbox, where the dial that asks nobody was not set there', async () => {
    const asked = async (lease: { readonly open?: true }): Promise<readonly unknown[]> => {
      const bus = createBus(), asker = createAsker(bus), { cwd } = await leftWith({ '.env': 'PORT=1\n' }), here: unknown[] = [];
      bus.subscribe((e) => { if (e.type === 'question.asked') { here.push(asker.pending()[0]?.here); asker.answer(e.questionId, 'leave out', 'owner'); } });
      await keptOn(err('exit 143'), { cwd, taskId: '7', lease, died: true, byYou: new Map(), asker, nobodyAsked: (by) => by?.open !== true });
      return here;
    };
    expect([await asked({ open: true }), await asked({})]).toEqual([[true], []]);
  });
  // `git rm --cached .env` shows the file as deleted while it stays on disk: only a file gone from the worktree is a
  // removal kept unasked.
  it('keeps a secret-named file’s removal unasked only where it is gone from the worktree', async () => {
    const tracked = async (): Promise<{ readonly cwd: string; readonly base: string }> => {
      const { cwd } = await leftWith({});
      await commitFiles(cwd, { '.env': 'X=1\n' }, 'Track the env');
      writeFileSync(join(cwd, 'a.txt'), 'a2\n');
      return { cwd, base: headSha(cwd) };
    };
    const asked = answering('commit');
    const removed = await tracked();
    rmSync(join(removed.cwd, '.env'));
    await keptOn(err('exit 143'), { cwd: removed.cwd, taskId: '7', died: true, byYou: new Map(), asker: asked.asker });
    expect([asked.cards, gitIn(removed.cwd, ['show', '--name-status', '--format=', 'HEAD']).split('\n').sort()]).toEqual([[], ['D\t.env', 'M\ta.txt']]);
    // Staged new and then gone from disk: nothing of it is committed, its staged bytes least of all.
    const staged = await leftWith({ 'a.txt': 'a2\n' });
    writeFileSync(join(staged.cwd, '.env'), 'X=supersecret\n');
    gitIn(staged.cwd, ['add', '.env']);
    rmSync(join(staged.cwd, '.env'));
    await keptOn(err('exit 143'), { cwd: staged.cwd, taskId: '7', died: true, byYou: new Map(), asker: asked.asker });
    expect([asked.cards, gitIn(staged.cwd, ['show', '--name-status', '--format=', 'HEAD'])]).toEqual([[], 'M\ta.txt']);
    for (const ignored of [false, true]) {
      const untracked = await tracked();
      gitIn(untracked.cwd, ['rm', '--cached', '-q', '.env']);
      writeFileSync(join(untracked.cwd, '.env'), 'X=supersecret\n');
      if (ignored) writeFileSync(join(untracked.cwd, '.gitignore'), 'ignored.log\n.env\n');
      const ended = await keptOn(err('exit 143'), { cwd: untracked.cwd, taskId: '7', died: true, byYou: new Map() });
      expect([ended.ok ? '' : ended.error, gitIn(untracked.cwd, ['show', 'HEAD:.env']), gitIn(untracked.cwd, ['show', 'HEAD:a.txt'])]).toEqual([
        `exit 143 — its uncommitted work is kept as ${headSha(untracked.cwd).slice(0, 8)} on its branch — left uncommitted in its worktree as secrets: .env (named as secrets are)`, 'X=1', 'a2',
      ]);
    }
  });
  it('keeps nothing where the task is stopped while its card is up', async () => {
    const bus = createBus(), asker = createAsker(bus), byYou = new Map<string, string>();
    bus.subscribe((e) => { if (e.type === 'question.asked') { byYou.set('7', 'killed by you'); asker.withdraw('7', 'stopped'); } });
    const { cwd, base } = await leftWith({ 'a.txt': 'a2\n', '.env': 'PORT=1\n' });
    expect([await keptOn(err('exit 143'), { cwd, taskId: '7', died: true, byYou, asker }), headSha(cwd)]).toEqual([err('exit 143 — 2 changed files uncommitted, kept in its worktree'), base]);
  });
  it('asks before committing a file of any name that holds a credential in its vendor’s format', async () => {
    const no = answering('leave out'), left = await leftWith({ 'a.txt': 'a2\n', 'deploy.sh': `export GH=ghp_${'c'.repeat(36)}\n` });
    await keptOn(err('exit 143'), { cwd: left.cwd, taskId: '7', died: true, byYou: new Map(), asker: no.asker });
    expect([no.cards, gitIn(left.cwd, ['show', '--name-only', '--format=', 'HEAD'])]).toEqual([['This task’s commit leaves out deploy.sh (holds a credential in its vendor’s format). Commit it too? [leave out|commit]'], 'a.txt']);
  });
  it('asks before committing a file of any name that holds a value no worker is given, and leaves it out unasked', async () => {
    const value = 'kept-out-fixture-value-0123456789';
    useKeptOut([{ said: 'the value of DB_PASSWORD', value }]);
    try {
      const yes = answering('commit'), asked = await leftWith({ 'a.txt': 'a2\n', 'config.yml': `password: ${value}\n` });
      await keptOn(err('exit 143'), { cwd: asked.cwd, taskId: '7', died: true, byYou: new Map(), asker: yes.asker });
      expect([yes.cards, gitIn(asked.cwd, ['show', '--name-only', '--format=', 'HEAD']).split('\n').sort()]).toEqual([
        ['This task’s commit leaves out config.yml (holds a value of your environment no worker is given). Commit it too? [leave out|commit]'], ['a.txt', 'config.yml'],
      ]);
      // The yes lands with the task, for that file as it was asked about alone: a change to it after is read again.
      expect(await secretLanding(git, asked.cwd, [`${asked.base}..HEAD`])).toBeNull();
      await commitFiles(asked.cwd, { 'config.yml': `password: ${value}\nreplica: ${value}\n` }, 'Add a replica');
      expect(await secretLanding(git, asked.cwd, [`${asked.base}..HEAD`])).toBe(`config.yml in ${gitIn(asked.cwd, ['rev-parse', '--short', 'HEAD'])} holds a secret Briefy knows or a credential in its vendor’s format — take it out of the commits, or land them yourself`);
      const unasked = await leftWith({ 'a.txt': 'a2\n', 'config.yml': `password: ${value}\n` });
      const ended = await keptOn(err('exit 143'), { cwd: unasked.cwd, taskId: '7', died: true, byYou: new Map() });
      expect([gitIn(unasked.cwd, ['show', '--name-only', '--format=', 'HEAD']), ended.ok ? '' : ended.error]).toEqual([
        'a.txt', `exit 143 — its uncommitted work is kept as ${headSha(unasked.cwd).slice(0, 8)} on its branch — left uncommitted in its worktree as secrets: config.yml (holds a value of your environment no worker is given)`,
      ]);
    } finally { useKeptOut([]); }
  });
  it('keeps both sides of a rename', async () => {
    const { cwd } = await leftWith({});
    gitIn(cwd, ['mv', 'a.txt', 'moved.txt']);
    await keep(cwd, '7');
    expect([gitIn(cwd, ['show', '--name-status', '--format=', 'HEAD']), gitIn(cwd, ['status', '--porcelain'])]).toEqual(['R100\ta.txt\tmoved.txt', '']);
  });
  it('makes no commit where nothing was left, and the failure names none', async () => {
    const { cwd, base } = await leftWith({ 'ignored.log': 'x\n' });
    const kept = await keep(cwd, '7');
    expect([kept, keptLine(kept), headSha(cwd)]).toEqual([ok(null), '', base]);
  });
  it('runs none of the checkout\'s hooks, says why where git refused it, and refuses a task with no worktree', async () => {
    const { cwd } = await leftWith({ 'a.txt': 'a2\n' });
    const ran = join(cwd, '.git', 'HOOK-RAN');
    writeFileSync(join(cwd, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${ran}\nexit 1\n`, { mode: 0o755 });
    expect((await keep(cwd, '7')).ok).toBe(true);
    expect(existsSync(ran)).toBe(false);
    writeFileSync(join(cwd, 'a.txt'), 'a3\n');
    writeFileSync(join(cwd, '.git', 'index.lock'), '');
    const kept = await keep(cwd, '7');
    expect(kept.ok).toBe(false);
    expect(keptLine(kept)).toContain('not kept');
    const ended = await keptOn(err('exit 143'), { cwd, taskId: '7', died: true, byYou: new Map() });
    expect(ended.ok).toBe(false);
    if (!ended.ok) expect(ended.error).toContain('uncommitted work was not kept');
    expect((await keep('', '7')).ok).toBe(false);
  });
});
