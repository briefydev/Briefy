import { afterEach, expect, it, vi } from 'vitest';
import { fixChainRefusal, fixLineOf, workOf } from './fix-line.js';
import { filedTask, recordedHarness, reportDone } from './fixture.js';
import { taskIn, taskRows } from '../memory/store.js';
import { commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';
import { diffRead } from './branch-diff.js';
import { onHost } from '../workers/jail-fixture.js';
import * as results from './results.js';
import { ok } from '../core/result.js';
import { FIX_UNCHANGED, recheckFix, type RecheckAsk } from './recheck.js';
import { keptForReview } from './kept-shown.js';
import type { Called } from './review-call.js';

const opened: { close: () => void }[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const store of opened.splice(0)) store.close(); });

const incrementalWork = () => {
  const h = recordedHarness();
  opened.push(h.store);
  return { store: h.store, id: filedTask(h, 'save updates', { branch: 'work', base: 'original', state: 'done' }) };
};

it('an authorized extra fix preserves the newest-fix completion guard', () => {
  const h = recordedHarness();
  opened.push(h.store);
  const root = filedTask(h, 'persist updates');
  let previous = root;
  for (const state of ['done', 'done', 'paused']) {
    previous = filedTask(h, fixLineOf({ id: root, brief: 'persist updates' }, [{ path: 'save.ts', line: 7, severity: 'must-fix', claim: 'updates are lost' }]), { reviewOf: previous, state, branch: `fix-${previous}` });
  }
  const row = taskIn(h.store, previous);
  if (row === undefined) throw new Error('missing fix');
  expect(fixChainRefusal(taskRows(h.store).filter((r) => r.id !== root), row, { additional: true })).toContain('(paused)');
  reportDone(h, previous);
  const done = taskIn(h.store, previous);
  if (done === undefined) throw new Error('missing finished fix');
  expect(done.state).toBe('done');
  const chain = taskRows(h.store).filter((r) => r.id !== root);
  expect(fixChainRefusal(chain, done)).toContain('no fourth round');
  expect(fixChainRefusal(chain, done, { additional: true })).toBeNull();
  // A newest fix that landed with its task (2026-11-26) closes the chain, and says so: nothing of it is left to finish.
  expect(h.store.updateTask(previous, { state: 'merged', fromStates: ['done'] }).ok).toBe(true);
  const landed = taskIn(h.store, previous);
  if (landed === undefined) throw new Error('missing landed fix');
  expect(fixChainRefusal(taskRows(h.store).filter((r) => r.id !== root), landed, { additional: true })).toBe(`newest fix #${previous} has already landed; another round is new work on landed code — file it as a task of its own`);
});

it('pins every incremental read to the preceding reviewed tip', async () => {
  const { store, id } = incrementalWork();
  const read = vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
    if (args[0] === 'rev-parse') return Promise.resolve(ok(`${args[1] ?? ''}\ncurrent`));
    if (args.includes('--numstat')) return Promise.resolve(ok('1\t0\tshutdown.ts\0\n2\t0\tshutdown.ts\0'));
    return Promise.resolve(ok('diff --git a/shutdown.ts b/shutdown.ts\n--- a/shutdown.ts\n+++ b/shutdown.ts\n@@ -0,0 +1 @@\n+flush();\n'));
  });
  const next = await diffRead(store, '/repo', id, { read: 'review', since: 'reviewed' });
  if (!next.ok) throw new Error(next.error);
  expect(next.value.base).toBe('reviewed');
  expect(next.value.head).toBe('current');
  expect(next.value.files).toEqual([{ file: 'shutdown.ts', added: 3, removed: 0 }]);
  expect(read).toHaveBeenCalledWith('/repo', expect.arrayContaining(['log', '--first-parent', '--remerge-diff', 'reviewed..current', '-p']));
  expect(read.mock.calls.filter((c) => c[1][0] === 'log').every((c) => c[1].includes('reviewed..current'))).toBe(true);
  expect(read.mock.calls.filter((c) => c[1][0] === 'diff')).toEqual([]);
});

it('a cut log cannot claim a whole file when a later patch to that file was omitted', async () => {
  const { store, id } = incrementalWork();
  const header = 'diff --git a/save.ts b/save.ts\n@@ -0,0 +1 @@\n';
  vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
    if (args[0] === 'rev-parse') return Promise.resolve(ok('reviewed\ncurrent'));
    if (args.includes('--numstat')) return Promise.resolve(ok('1\t0\tsave.ts\0\n1\t0\tsave.ts\0'));
    return Promise.resolve(ok(`${header}+first();\n${header}+${'x'.repeat(results.DIFF_MAX_CHARS)}\n`));
  });
  const read = await diffRead(store, '/repo', id, { read: 'review', since: 'reviewed' });
  if (!read.ok) throw new Error(read.error);
  expect(read.value.files).toEqual([{ file: 'save.ts', added: 2, removed: 0 }]);
  expect(read.value.shown).toBe(0);
  expect(read.value.text).toContain('(diff cut: 0 of 1 file shown)');
});

/** A filed task and its finished fix, with git answering a reviewed tip, a feedback tip and the fix's delta between them,
 *  and a reviewer that says the findings it is given still stand. */
const feedbackWork = (h: ReturnType<typeof recordedHarness>, done: { readonly task: string; readonly fix: string; readonly found: Called['findings'] }) => {
  const root = filedTask(h, done.task, { branch: 'work', state: 'done' });
  const fix = filedTask(h, done.fix, { branch: 'fix', reviewOf: root, state: 'done' });
  const of = taskIn(h.store, root), row = taskIn(h.store, fix);
  if (of === undefined || row === undefined) throw new Error('missing feedback work');
  const output: Record<string, string> = { 'rev-parse work': 'reviewed-tip', 'rev-parse fix': 'feedback-tip', 'diff reviewed-tip..feedback-tip': 'feedback delta' };
  vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(ok(output[args.join(' ')] ?? 'storage.ts')));
  return { fix, of, row, output, ask: vi.fn<RecheckAsk>().mockResolvedValue(ok({ findings: [...done.found], by: 'independent reviewer' })) };
};

it('a filed feedback recheck supplies the reviewed tip, requirements and critical old-line exceptions', async () => {
  const h = recordedHarness();
  opened.push(h.store);
  const found = [{ path: 'storage.ts', line: 9, severity: 'must-fix' as const, claim: 'shutdown drops unsaved data' }];
  const { fix, of, row, output, ask } = feedbackWork(h, { task: 'persist updates\nDone when: shutdown preserves all unsaved updates', fix: 'flush the buffer', found });
  const checked = await recheckFix('/repo', { of, fix: row, had: found }, ask);
  expect(ask).toHaveBeenCalledTimes(1);
  const input = ask.mock.calls[0]?.[0];
  if (input === undefined) throw new Error('no recheck request');
  expect(input.inputState).toMatchObject({ targetHead: 'reviewed-tip', head: 'feedback-tip' });
  expect(input.diff).toBe('feedback delta');
  expect(input.line).toContain('Previous reviewed tip: reviewed-tip');
  expect(input.line).toContain('shutdown preserves all unsaved updates');
  expect(input.line).toContain('shutdown drops unsaved data');
  expect(input.line).toContain('never waives data loss, security holes or broken Done-when requirements');
  expect(input.line).not.toContain('notes with nit severity');
  expect(checked.why).toBe('');
  expect(checked.head).toBe('feedback-tip');
  // With nothing to show, nobody is asked: the must-fix stands, and no longer as one this fix took.
  output['diff reviewed-tip..feedback-tip'] = '';
  expect(await recheckFix('/repo', { of, fix: row, had: [fix, 'another'].flatMap((by) => found.map((f) => ({ ...f, fix: by }))) }, ask)).toEqual({ found: [...found, { ...found[0], fix: 'another' }], by: '', why: FIX_UNCHANGED, head: '' });
  expect(ask).toHaveBeenCalledTimes(1);
});

// The walk of 2026-11-29: a fix filed as its own task was re-checked in one call shown its diff and not its film, so a
// must-fix "the film is 15 s, the owner asked 30 s" could be called settled while the fix's own render kept 15 s again.
it('a re-check of a fix that made a film is shown that film after what its review had found', async () => {
  const h = recordedHarness();
  opened.push(h.store);
  const found = [{ path: 'short.html', line: 3, severity: 'must-fix' as const, claim: 'the film is 15 s, the owner asked 30 s' }];
  const { fix, of, row, ask } = feedbackWork(h, { task: 'cut a 30-second Short', fix: 'make the Short 30 seconds', found });
  const film = { path: 'out/short.mp4', sha256: '5e'.repeat(32), bytes: 4096, facts: { seconds: 15, width: 1080, height: 1920, sound: true } };
  h.store.appendEvent({ type: 'task.verified', taskId: fix, passed: true, checks: [{ name: 'render', ok: true, evidence: 'rendered', rule: '', kept: [film] }], seq: 1, at: 1 });
  await recheckFix('/repo', { of, fix: row, had: found, made: keptForReview(h.store, fix) }, ask);
  await recheckFix('/repo', { of, fix: row, had: found }, ask);
  const [shown, plain] = ask.mock.calls.map((call) => call[0].line);
  const at = ['the film is 15 s, the owner asked 30 s', `out/short.mp4 (4 KB, 15.0 s 1080×1920 sound, sha256 ${film.sha256})`, 'First, before the diff, compare this file', 'The branch now holds'].map((part) => shown?.indexOf(part) ?? -1);
  expect({ asked: ask.mock.calls.length, inOrder: at.every((n, i) => n >= 0 && n > (at[i - 1] ?? -1)), plainHasNoFilm: plain?.includes('Briefy built the result') === false })
    .toEqual({ asked: 2, inOrder: true, plainHasNoFilm: true });
});

onHost('incremental reviews exclude imported main changes while retaining the feedback delta', async () => {
  const repo = await fixtureRepo({ 'save.ts': 'export const saved = 0;\n' }, 'original');
  const base = headSha(repo);
  gitSync(repo, ['checkout', '-q', '-b', 'work']);
  await commitFiles(repo, { 'save.ts': 'export const saved = 1;\n' }, 'first change');
  const reviewed = headSha(repo);
  gitSync(repo, ['checkout', '-q', 'main']);
  await commitFiles(repo, { 'main-only.ts': 'export const importedFromMain = true;\n' }, 'advance main');
  gitSync(repo, ['checkout', '-q', 'work']);
  gitSync(repo, ['merge', '--no-edit', 'main']);
  await commitFiles(repo, { 'shutdown.ts': 'export const flush = true;\n' }, 'feedback change');
  const h = recordedHarness();
  opened.push(h.store);
  const id = filedTask(h, 'save updates', { branch: 'work', landsOn: 'main', base, state: 'done' });
  const first = await diffRead(h.store, repo, id, 'review');
  const next = await diffRead(h.store, repo, id, { read: 'review', since: reviewed });
  if (!first.ok || !next.ok) throw new Error('the committed changes must be readable');
  expect(first.value.files.map((f) => f.file)).toEqual(['save.ts', 'shutdown.ts']);
  expect(next.value.base).toBe(reviewed);
  expect(next.value.head).toBe(headSha(repo));
  expect(next.value.files.map((f) => f.file)).toEqual(['shutdown.ts']);
  expect(next.value.text).toContain('+export const flush = true;');
  expect(next.value.text).not.toContain('+export const saved = 1;');
  expect(next.value.text).not.toContain('main-only.ts');
});

it('finds a merged task at the commit it landed as, and an unmerged one on its branch', () => {
  expect(workOf({ branch: 'feat/x', landed: '8da7fcae3e881f623f48a835f862cb442cb0a88c' })).toBe('8da7fcae3e881f623f48a835f862cb442cb0a88c');
  expect(workOf({ branch: 'feat/x', landed: null })).toBe('feat/x');
  expect(workOf({ branch: 'feat/x', landed: '' })).toBe('feat/x');
  expect(workOf(null)).toBeNull();
  expect(workOf(undefined)).toBeNull();
});
