import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { BRANCH_CHARS, branchOf, goalBranchOf, refRootOf, slugOf, typeOf, uniqueBranch } from './branch.js';

describe('a branch a person recognises', () => {
  it('is <type>/<slug>, the type from the mode and the verb', () => {
    expect(branchOf({ mode: 'implement', line: 'add dark mode' })).toBe('feat/dark-mode');
    expect(branchOf({ mode: 'implement', line: 'fix the login redirect' })).toBe('fix/login-redirect');
    expect(branchOf({ mode: 'implement', line: 'refactor the parser' })).toBe('refactor/parser');
    expect(branchOf({ mode: 'implement', line: 'update the README' })).toBe('docs/update-readme');
    // The four modes that commit nothing are chores whatever the line says — including one whose words would
    // otherwise read as a fix.
    expect(branchOf({ mode: 'investigate', line: 'why is the login broken' })).toBe('chore/why-login-broken');
    expect(typeOf('review', 'fix the bug')).toBe('chore');
  });

  it('reads the kind from the line’s head, never a word at its tail (T66 row 4)', () => {
    // The drive's #2: a helper, a CLI and a README line is a feature that also writes docs, not a docs change.
    expect(typeOf('implement', 'add a truncate(str, n) helper to src/strings.js, a CLI that calls it, and a README line')).toBe('feat');
    expect(typeOf('implement', 'add docs for the truncate helper')).toBe('docs');
    expect(typeOf('implement', 'the login page crashes on submit')).toBe('fix');
    expect(typeOf('implement', 'add a slug helper and fix the typo in its test')).toBe('feat');
  });

  it('names a goal’s task as a person would, from its head clause (the owner, 2026-09-26: "looks bot created")', () => {
    expect(branchOf({ mode: 'implement', line: 'Build Orders page with status tabs and a table of mock orders' })).toBe('feat/orders-page');
    expect(branchOf({ mode: 'implement', line: 'Build Settings page: an editable profile form (name, email, avatar)' })).toBe('feat/settings-page');
    expect(branchOf({ mode: 'implement', line: 'Add retry for failed uploads' })).toBe('feat/retry-failed-uploads');
    expect(branchOf({ mode: 'implement', line: 'fix PR #12: merge conflicts with main' })).toBe('fix/pr-12');
    // A verb alone is not dropped into an empty name.
    expect(branchOf({ mode: 'implement', line: 'add' })).toBe('feat/add');
  });

  // S27: a fix's line opens on Briefy's own words, so every fix was `fix/what-review-task(-N)`. The kind still comes
  // from the line; the name from the subject of the work it fixes, by the same rules.
  it('names the work from its subject where the line is Briefy’s framing, not the work’s', () => {
    const line = 'Fix what the review of task #7 found. Blockers:\n- src/clock.ts:12 the turn clock skips the checkpoint';
    expect(branchOf({ mode: 'implement', line, subject: 'turn clock checkpoint' })).toBe('fix/turn-clock-checkpoint');
    expect(branchOf({ mode: 'implement', line, subject: 'Fix the turn clock checkpoint' })).toBe('fix/turn-clock-checkpoint');
    expect(branchOf({ mode: 'implement', line })).toBe('fix/what-review-task');
  });

  // The owner, 2026-10-29: "a user may not like to see goal everywhere" — every goal's branch read `goal/…`.
  it('names a goal’s branch as any work is, never goal/, and a task of the same words its own — git cannot hold a ref beside its directory', async () => {
    expect([goalBranchOf('the checkout flow'), goalBranchOf('Fix the login redirect')]).toEqual(['feat/checkout-flow', 'fix/login-redirect']);
    expect(uniqueBranch(branchOf({ mode: 'implement', line: 'the checkout flow' }), [goalBranchOf('the checkout flow')])).toBe('feat/checkout-flow-2');

    // Why tasks never nest under their goal's branch: a ref cannot also be the directory another ref lives in, so
    // `feat/<goal-slug>` beside `feat/<goal-slug>/<task-slug>` is a shape git refuses outright.
    const dir = await mkdtemp(join(tmpdir(), 'df-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    execFileSync('git', ['-C', dir, 'branch', 'feat/checkout-flow']);
    expect(() => execFileSync('git', ['-C', dir, 'branch', 'feat/checkout-flow/add-the-button'], { stdio: 'pipe' })).toThrow();
    // The shape this file actually cuts holds, on the same repo: a task beside its goal, never under it.
    expect(() => execFileSync('git', ['-C', dir, 'branch', 'feat/checkout-flow-2'], { stdio: 'pipe' })).not.toThrow();
    await rm(dir, { recursive: true, force: true });
  });

  it('drops the grammar, keeps whole words, and stops at the cap', () => {
    expect(slugOf('please can you add the button to the page')).toBe('add-button-page');
    // Four-letter words `contentWords` would have thrown away are exactly what makes a branch readable.
    expect(slugOf('add dark mode')).toBe('add-dark-mode');
    const long = slugOf('implement the whole entire authentication subsystem including refresh tokens');
    expect(long.length).toBeLessThanOrEqual(BRANCH_CHARS);
    expect(long.endsWith('-')).toBe(false);
    // Never cut mid-word: every piece of the slug is a word of the line.
    const words = new Set('implement the whole entire authentication subsystem including refresh tokens'.split(' '));
    expect(long.split('-').every((w) => words.has(w))).toBe(true);
    // A line with nothing nameable in it still names something git accepts.
    expect(slugOf('the and of')).not.toBe('');
    expect(slugOf('ajoute une tâche — écrans')).toBe('ajoute-une-tache');
    expect(slugOf('one two three four five six')).toBe('one-two-three-four');
  });

  it('gives way on a collision, and on the one git calls a collision too', () => {
    expect(uniqueBranch('feat/add-dark-mode', [])).toBe('feat/add-dark-mode');
    expect(uniqueBranch('feat/add-dark-mode', ['main', 'feat/add-dark-mode'])).toBe('feat/add-dark-mode-2');
    expect(uniqueBranch('feat/add-dark-mode', ['feat/add-dark-mode', 'feat/add-dark-mode-2'])).toBe('feat/add-dark-mode-3');
    // Not equal, and still a name git refuses: one would have to be a directory the other is a file in.
    expect(uniqueBranch('feat/login', ['feat/login/button'])).toBe('feat/login-2');
    expect(uniqueBranch('feat/login/button', ['feat/login'])).toBe('feat/login-2/button');
  });

  it('reads the root of a branch name, and nothing from a name without one', () => {
    expect(refRootOf('feat/add-dark-mode')).toBe('feat');
    expect(refRootOf('feat/checkout-flow/add-the-button')).toBe('feat');
    expect(refRootOf('briefy/slot-1-ab-1')).toBe('briefy');
    // A name with no slash has no root: `refs/heads` itself is never handed to a worker.
    expect(refRootOf('main')).toBe('');
  });
});
