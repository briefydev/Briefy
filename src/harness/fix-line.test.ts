import { parseBriefLine } from '../core/intent.js';
import { afterEach, expect, it, vi } from 'vitest';
import { fixLineOf } from './fix-line.js';
import { filedTask, recordedHarness } from './fixture.js';
import { commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';
import { diffRead } from './branch-diff.js';
import { onHost } from '../workers/jail-fixture.js';
import * as results from './results.js';
import { ok } from '../core/result.js';

const opened: { close: () => void }[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const store of opened.splice(0)) store.close(); });

const incrementalWork = () => {
  const h = recordedHarness();
  opened.push(h.store);
  return { store: h.store, id: filedTask(h, 'save updates', { branch: 'work', base: 'original', state: 'done' }) };
};

it('a fix round is told it is the one round, and each blocker the check Briefy runs after it', () => {
  const check = { file: 'test/save.test.ts', content: "it('keeps updates', () => {});", run: 'npx vitest run test/save.test.ts' };
  const line = fixLineOf({ id: '4', brief: 'persist updates' }, [{ path: 'save.ts', line: 7, severity: 'must-fix', claim: 'updates are lost', check }, { path: 'save.ts', line: 9, severity: 'nit', claim: 'name it better' }]);
  expect(line).toContain('Fix what the review of task #4 found. This is its one fix round.');
  expect(line).toContain(`| - save.ts:7 updates are lost\n|   Briefy runs this check once this round ends, and it must pass: \`${check.run}\` (${check.file}). Briefy writes and runs this file itself after the round; you may put it there to run it, and leave that path as you found it before you commit:\n| ${check.content}`);
  expect(line).not.toContain('name it better');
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

// Told to change only what the findings required, a fix patched the line a finding named and left the cause beside it.
it('sends a fix after the cause of its findings, and nothing they do not need', () => {
  const line = fixLineOf({ id: '7', brief: 'add a total' }, [{ path: 'src/sum.ts', line: 4, severity: 'must-fix', claim: 'the total loses a saved item' }]);
  expect(parseBriefLine(line).constraints).toContain('fix the cause of these findings, wherever in the code it is; change nothing they do not need');
});
