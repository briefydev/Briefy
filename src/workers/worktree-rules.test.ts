// A checkout of a repo that keeps its own AGENTS.md (row 52): the worker reads the repo's text with Briefy's rules
// beside it, and nothing of Briefy's reaches the task's branch — whatever the worker's own git does. Measured on the
// old code, 2026-10-03: the compiled rules were written over the repo's file, and a worker's `git add -A && git commit`
// put them on the branch in its place, with the verifier's "changed paths" hiding it.
import { existsSync, lstatSync } from 'node:fs';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unsavedIn } from '../harness/repo-holdings.js';
import { commitAll, gitSync as git, NO_RULES, tempRepo } from './fixture.js';
import { createWorktree, rebaseWorktree, removeWorktree, renameBranch, uncommittedWork, type Worktree } from './worktree.js';

const NOTES = '# the repo’s own notes\n\nrun the linter before you commit\n';
const RULES = { ...NO_RULES, rules: '- a rule Briefy compiled' };
const LATER = { ...NO_RULES, rules: '- a rule filed since' };

/** A repo that keeps `AGENTS.md` as `NOTES`, and a goal branch whose own copy says otherwise. */
const keeping = async (): Promise<string> => {
  const repo = await tempRepo();
  await writeFile(join(repo, 'AGENTS.md'), NOTES);
  commitAll(repo, 'the repo’s own agent notes');
  git(repo, ['checkout', '-q', '-b', 'goal']);
  await writeFile(join(repo, 'AGENTS.md'), '# the goal’s notes\n');
  commitAll(repo, 'the goal rewrites its notes');
  git(repo, ['checkout', '-q', 'main']);
  return repo;
};

const cut = async (repo: string, branch: string, rules = RULES): Promise<Worktree> => {
  const w = await createWorktree(repo, branch, rules, { detach: true });
  if (!w.ok) throw w.error;
  return w.value;
};

const agents = (w: Worktree): Promise<string> => readFile(join(w.path, 'AGENTS.md'), 'utf8');

/** A file of the task's work, committed the way a worker commits — `git add -A`, then a commit — and all the branch
 *  carries after it: nothing of Briefy's. */
const commitWork = async (w: Worktree): Promise<void> => {
  await writeFile(join(w.path, 'work.txt'), 'the task\n');
  git(w.path, ['add', '-A']);
  git(w.path, ['commit', '-qm', 'the work']);
  expect(git(w.path, ['diff', '--name-only', `${w.base}..HEAD`])).toBe('work.txt');
};

/** A repo of these files, checked out with Briefy's rules in it: nothing of Briefy's is left uncommitted, and the
 *  worker's own commit is all the branch carries. */
const committedIn = async (files: Readonly<Record<string, string>>, branch: string): Promise<Worktree> => {
  const repo = await tempRepo();
  for (const [name, text] of Object.entries(files)) await writeFile(join(repo, name), text);
  commitAll(repo, 'the repo’s own files');
  const w = await cut(repo, branch);
  expect(await agents(w)).toContain('- a rule Briefy compiled');
  expect(await uncommittedWork(w.path)).toEqual({ ok: true, value: '' });
  await commitWork(w);
  return w;
};

/** A slot moved onto the goal's branch under the rules as they are now: nothing of Briefy's left uncommitted there. */
const movedOntoGoal = async (repo: string, slot: string, branch: string): Promise<Worktree> => {
  const moved = await rebaseWorktree(await cut(repo, slot), branch, LATER, { from: 'goal', fresh: true, detach: true });
  if (!moved.ok) throw moved.error;
  expect(await uncommittedWork(moved.value.path)).toEqual({ ok: true, value: '' });
  return moved.value;
};

describe('a checkout of a repo that keeps its own AGENTS.md', () => {
  it('gives the worker the repo’s text with Briefy’s rules beside it', async () => {
    const w = await cut(await keeping(), 'feat/reads-both');
    const text = await agents(w);
    expect(text.startsWith(NOTES.trimEnd())).toBe(true);
    expect(text).toContain('- a rule Briefy compiled');
  });

  it('keeps every line of Briefy’s out of a worker’s own `git add -A && git commit`', async () => {
    const w = await cut(await keeping(), 'feat/own-commit');
    await commitWork(w);
    expect(git(w.path, ['show', '--name-only', '--format=', 'HEAD'])).toBe('work.txt');
    expect(git(w.path, ['show', 'HEAD:AGENTS.md'])).toBe(NOTES.trimEnd());
    // `git commit -a` and a commit naming the file take nothing of it either.
    git(w.path, ['commit', '-qam', 'all', '--allow-empty']);
    git(w.path, ['commit', '-qm', 'named', '--allow-empty', '--', 'AGENTS.md']);
    expect(git(w.path, ['diff', '--name-only', `${w.base}..HEAD`])).toBe('work.txt');
  });

  it('names an edit the task asked for in the repo’s text as uncommitted, and the next commit takes it without the block', async () => {
    const w = await cut(await keeping(), 'feat/asked-for-an-edit');
    await writeFile(join(w.path, 'AGENTS.md'), (await agents(w)).replace('run the linter before you commit\n', 'run the linter before you commit\nrun the tests too\n'));
    const work = await uncommittedWork(w.path);
    expect(work.ok && work.value).toBe('M  AGENTS.md\n');
    git(w.path, ['commit', '-qm', 'the notes say to run the tests']);
    expect(git(w.path, ['show', 'HEAD:AGENTS.md'])).toBe(`${NOTES}run the tests too`);
    expect(await uncommittedWork(w.path)).toEqual({ ok: true, value: '' });
    expect(await agents(w)).toContain('- a rule Briefy compiled');
  });

  it('keeps the branch’s own text under the rules as they are now, on a claimed slot and on one moved to another branch', async () => {
    const repo = await keeping();
    const claimed = await renameBranch(await cut(repo, 'briefy/slot-claimed'), 'feat/claimed', LATER, { fresh: true, detach: true });
    if (!claimed.ok) throw claimed.error;
    expect((await agents(claimed.value)).startsWith(NOTES.trimEnd())).toBe(true);
    expect(await agents(claimed.value)).toContain('- a rule filed since');
    expect(await agents(claimed.value)).not.toContain('- a rule Briefy compiled');
    const moved = await movedOntoGoal(repo, 'briefy/slot-moved', 'feat/moved');
    expect((await agents(moved)).startsWith('# the goal’s notes')).toBe(true);
    expect(await agents(moved)).toContain('- a rule filed since');
  });

  it('takes up an earlier run’s branch with that branch’s text', async () => {
    const repo = await keeping();
    git(repo, ['branch', 'feat/earlier', 'goal']);
    const adopted = await renameBranch(await cut(repo, 'briefy/slot-adopt'), 'feat/earlier', LATER, { fresh: false, detach: true });
    if (!adopted.ok) throw adopted.error;
    expect((await agents(adopted.value)).startsWith('# the goal’s notes')).toBe(true);
    expect(await agents(adopted.value)).toContain('- a rule filed since');
  });

  // A repo that keeps one file and links the other names to it — `CLAUDE.md -> AGENTS.md` — got no checkout at all:
  // Briefy refuses to write through a link, and the refusal failed the cut (measured 2026-10-03, ELOOP).
  it('is cut where the repo links one rules file to another, and the link stays the repo’s', async () => {
    const repo = await keeping();
    await symlink('AGENTS.md', join(repo, 'CLAUDE.md'));
    commitAll(repo, 'one file of notes, linked under the other name');
    const w = await cut(repo, 'feat/linked');
    expect(lstatSync(join(w.path, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(await readFile(join(w.path, 'CLAUDE.md'), 'utf8')).toContain('- a rule Briefy compiled');
    await commitWork(w);
    // A slot claimed where it stands keeps the link; one moved onto a branch that keeps no such link gets Briefy's file.
    const claimed = await renameBranch(await cut(repo, 'briefy/slot-linked'), 'feat/linked-claimed', LATER, { fresh: true, detach: true });
    if (!claimed.ok) throw claimed.error;
    expect(lstatSync(join(claimed.value.path, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    const moved = await movedOntoGoal(repo, 'briefy/slot-unlinked', 'feat/linked-moved');
    expect(lstatSync(join(moved.path, 'CLAUDE.md')).isSymbolicLink()).toBe(false);
  });

  // Line endings git converts on checkout (`eol=crlf`, `core.autocrlf`): the repo's text was staged as the checkout
  // held it, every line ending changed, and no finished task's checkout was ever given back (R20 review, row 52).
  it('stays clean where git converts its line endings, and is given back', async () => {
    const w = await committedIn({ '.gitattributes': '*.md text eol=crlf\n', 'AGENTS.md': NOTES }, 'feat/crlf');
    expect(await agents(w)).toContain('own notes\r\n');
    expect((await removeWorktree(w, { uncommitted: 'keep' })).ok).toBe(true);
  });

  // A start line of the repo's own with no end — an `/export` section whose end line was deleted — was read as the
  // start of Briefy's block, and the next commit cut the repo's text after it from the file (R20 review, row 52).
  it('keeps every line of a repo file that holds a start line of its own', async () => {
    const notes = '# notes\n\n<!-- briefy:managed start -->\n\nkeep this paragraph\n';
    const w = await committedIn({ 'AGENTS.md': notes }, 'feat/lone-start');
    expect(git(w.path, ['show', 'HEAD:AGENTS.md'])).toBe(notes.trimEnd());
  });

  // Giving a repo's holdings back promises its `.git` untouched, and asking which checkout holds work must not write
  // there: an edit to the repo's text is named, never staged nor stored (R20 review, row 52).
  it('is named as holding work, asked read only, while an edit to the repo’s text is unstaged', async () => {
    const repo = await keeping();
    const w = await cut(repo, 'feat/asked-only');
    await writeFile(join(w.path, 'AGENTS.md'), (await agents(w)).replace('# the repo’s own notes', '# the repo’s own notes, edited'));
    const [index, objects] = [git(w.path, ['ls-files', '-s', '--', 'AGENTS.md']), git(repo, ['count-objects'])];
    expect(await unsavedIn(w.path, [{ label: '#1', path: w.path, branch: w.branch }])).toEqual(['#1']);
    expect([git(w.path, ['ls-files', '-s', '--', 'AGENTS.md']), git(repo, ['count-objects'])]).toEqual([index, objects]);
  });

  it('is given back without force once its work is committed, and kept while an edit to the repo’s text is not', async () => {
    const repo = await keeping();
    const clean = await cut(repo, 'feat/given-back');
    expect((await removeWorktree(clean, { uncommitted: 'keep' })).ok).toBe(true);
    expect(existsSync(clean.path)).toBe(false);
    const held = await cut(repo, 'feat/held');
    await writeFile(join(held.path, 'AGENTS.md'), (await agents(held)).replace('# the repo’s own notes', '# the repo’s own notes, edited'));
    expect((await removeWorktree(held, { uncommitted: 'keep' })).ok).toBe(false);
    expect(existsSync(held.path)).toBe(true);
  });
});
