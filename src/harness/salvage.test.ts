import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { err, ok } from '../core/result.js';
import { commitFiles, fixtureRepo, gitIn, headSha } from '../workers/fixture.js';
import { emptyReport, NO_REPORT } from '../workers/report.js';
import { changesOf, keep, keptLine, keptOn, salvaged } from './salvage.js';


describe('salvaged', () => {
  it('a session that committed but sent no report is handed to the verifier with every changed path', async () => {
    const cwd = await fixtureRepo({ 'a.txt': 'a\n', 'gone.txt': 'x\n' }, 'base');
    const base = headSha(cwd);
    execFileSync('git', ['-C', cwd, 'rm', '-q', 'gone.txt']);
    await commitFiles(cwd, { 'a.txt': 'a2\n', 'b.txt': 'b\n' }, 'work');
    const r = await salvaged(err(NO_REPORT), { cwd, base });
    const report = r.ok ? r.value : null;
    expect(report?.confidence).toBe(0);
    expect(report?.summary).toMatch(/^salvaged: the work is in 1 commit touching 3 paths, but the worker sent no report/u);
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

describe('keep', () => {
  it('names the report save when its worker dies on a now-clean tree', async () => {
    const { cwd } = await leftWith({ 'a.txt': 'saved at report\n' });
    const kept = await keep(cwd, '7', { message: 'Keep the reported change' });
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
    } else expect(result).toEqual(outcome);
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
    if (!keeps) { expect(result).toEqual(err(stop)); return; }
    expect([gitIn(cwd, ['show', 'HEAD:a.txt']), gitIn(cwd, ['log', '-1', '--format=%s']), gitIn(cwd, ['rev-parse', 'main'])]).toEqual(['fixed', 'Work in progress: kept when its worker stopped', base]);
    expect(result).toEqual(err(`${stop} — its uncommitted work is kept as ${headSha(cwd).slice(0, 8)} on its branch`));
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
  // Audit 102: a file is a secret for what it holds. An option in .npmrc, a test key and a credentials fixture are work; a
  // key Briefy holds stops the keep, named, and is never dropped from it unsaid.
  it('keeps files named like secrets, and stops with the file named where one holds a key Briefy holds', async () => {
    const work = { '.npmrc': 'save-exact=true\n', 'server.key': '-----BEGIN PRIVATE KEY-----\nfixture\n', 'test-credentials.json': '{}\n', '.env': 'PORT=1\n' };
    const { cwd } = await leftWith(work);
    expect((await keep(cwd, '7')).ok).toBe(true);
    expect(gitIn(cwd, ['show', '--name-only', '--format=', 'HEAD']).split('\n').sort()).toEqual(Object.keys(work).sort());
    vi.stubEnv('OPENAI_API_KEY', 'held-key-value-0123456789');
    try {
      const held = await leftWith({ 'a.txt': 'a2\n', '.npmrc': 'key=held-key-value-0123456789\n' });
      const kept = await keep(held.cwd, '7');
      expect([kept, headSha(held.cwd)]).toEqual([err('.npmrc holds a key Briefy holds, so nothing is committed: take the key out and read it from the environment'), held.base]);
      expect(keptLine(kept)).toContain('.npmrc holds a key Briefy holds');
    } finally { vi.unstubAllEnvs(); }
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
