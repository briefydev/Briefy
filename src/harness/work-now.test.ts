import { fakeDone } from './completion-fixture.js';
// Task row 112, 2026-10-09: the owner's #157, an agent room, built five new files and committed none, and its diff
// pane said `no changes yet · watching` — the pane read the branch, which a room moves only at its `/done`. While a task
// is still being made, every reader you look through reads its checkout as it stands, as `/done` would commit it.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import { NO_RULES } from '../workers/fixture.js';
import { RULES_FILES } from '../workers/rules-files.js';
import { createWorktree } from '../workers/worktree.js';
import { diffOf, hunksAnswer, rejectHunk } from './branch-diff.js';
import { filedTask, git, notedCheckout, readyTask, type Ready } from './task-fixture.js';

/** The ready task as a room still at work: its branch has `WORK.md`, its checkout more that nothing committed. */
const atWork = async (): Promise<Ready & { readonly before: string }> => {
  const r = await readyTask();
  r.store.updateTask(r.id, { state: 'running', room: 'room-1' });
  writeFileSync(join(r.path, 'WORK.md'), 'the worker wrote this\nand then this, uncommitted\n');
  writeFileSync(join(r.path, 'app.js'), 'export const app = 1;\n');
  return { ...r, before: state(r.path) };
};

/** Everything the reading must leave alone: HEAD, the branch, the index, what git says is uncommitted. */
const state = (dir: string): string => [git(dir, ['rev-parse', 'HEAD']), git(dir, ['diff', '--cached', '--name-only']), git(dir, ['status', '--porcelain'])].join('|');

const listed = async (r: Ready): Promise<readonly string[]> => {
  const a = await hunksAnswer(r.store, r.repo, { taskId: r.id });
  if (!a.ok) throw new Error(a.error);
  return (a.value.files ?? []).map((f) => f.file);
};

describe('the work of a task still being made (task row 112)', () => {
  it('is shown as its checkout stands — new files and uncommitted lines — and nothing of yours is touched', async () => {
    const r = await atWork();
    expect(await listed(r)).toEqual(['WORK.md', 'app.js']);
    const opened = await hunksAnswer(r.store, r.repo, { taskId: r.id, file: 'WORK.md' });
    expect(opened.ok && opened.value.hunks.flatMap((h) => h.lines)).toContain('+and then this, uncommitted');
    expect(state(r.path)).toBe(r.before);
  });

  it('never shows what Briefy put there: a rules file, a linked node_modules, one installed where no .gitignore names it', async () => {
    const r = await atWork();
    writeFileSync(join(r.path, RULES_FILES[1]), 'briefy rules\n');
    symlinkSync(r.repo, join(r.path, 'node_modules'));
    expect(await listed(r)).toEqual(['WORK.md', 'app.js']);
    unlinkSync(join(r.path, 'node_modules'));
    mkdirSync(join(r.path, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(r.path, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
    expect(await listed(r)).toEqual(['WORK.md', 'app.js']);
  });

  it('is its branch once finished: what a merge lands, uncommitted leftovers not', async () => {
    const r = await atWork();
    expect(fakeDone(r.store, r.id).ok).toBe(true);
    expect(await listed(r)).toEqual(['WORK.md']);
  });

  it('is what /diff reads too, and says so', async () => {
    const r = await atWork();
    const text = await diffOf(r.store, r.repo, r.id, 'shown');
    expect(text.ok && text.value.split('\n')[0]).toMatch(/as its checkout stands/u);
    expect(text.ok && text.value).toContain('+export const app = 1;');
    expect(text.ok && text.value).not.toContain('are not shown');
  });

  it("shows an edit to the repo's own AGENTS.md, never Briefy's block beside it", async () => {
    const { repo, w, block } = await notedCheckout();
    const { store, id } = filedTask('edit the notes');
    store.updateTask(id, { state: 'running', room: 'room-1', branch: w.branch, worktree: w.path, base: w.base, repo });
    const file = join(w.path, 'AGENTS.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('line two', 'line 2'));
    const a = await hunksAnswer(store, repo, { taskId: id, all: true });
    const lines = a.ok ? a.value.hunks.flatMap((h) => h.lines) : [];
    expect(lines).toEqual(expect.arrayContaining(['-line two', '+line 2']));
    expect(lines.join('\n')).not.toContain(block.split('\n')[0] ?? '<never>');
  });

  it('takes a hunk back in the checkout and commits nothing, the rest of the work left as it was', async () => {
    const r = await atWork();
    const a = await hunksAnswer(r.store, r.repo, { taskId: r.id, all: true });
    const hunk = a.ok ? a.value.hunks.find((h) => h.file === 'WORK.md') : undefined;
    if (hunk === undefined) throw new Error('no hunk');
    const head = git(r.path, ['rev-parse', 'HEAD']);
    const took = await rejectHunk({ store: r.store, bus: createBus() }, r.repo, r.id, { file: hunk.file, lines: hunk.lines });
    expect(took.ok && took.value).toMatch(/^took back WORK\.md:1 in the checkout — left uncommitted/u);
    expect([git(r.path, ['rev-parse', 'HEAD']), existsSync(join(r.path, 'WORK.md')), readFileSync(join(r.path, 'app.js'), 'utf8')]).toEqual([head, false, 'export const app = 1;\n']);
  });
});

describe('a checkout cut but never written in', () => {
  it('shows nothing, and says nothing is wrong', async () => {
    const r = await readyTask();
    const fresh = await createWorktree(r.repo, 'feat/empty', NO_RULES, { fresh: true });
    if (!fresh.ok) throw fresh.error;
    r.store.updateTask(r.id, { state: 'running', branch: fresh.value.branch, worktree: fresh.value.path, base: fresh.value.base });
    expect(await listed(r)).toEqual([]);
  });
});
