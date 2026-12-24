// Drive 2026-09-22 row 17: every merge subject was the task's whole brief sentence, ~200 characters on one line. The
// owner, 2026-10-29: "the commits, PRs etc should look meaningfull instead of just g123" — main read
// `Merge goal g187: Fix the root cause of…`, `Merge task #2921: One task` and `… — /recheck g187 to judge completion again`.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempRepo } from '../workers/fixture.js';
import { landingMessage, messageFor } from './merge-way.js';
import { git as inRepo } from './results.js';
import { git } from './task-fixture.js';

const LONG = 'Add a search method to the note store that matches titles and bodies case-insensitively and returns them newest first. Keep the public API unchanged.';

describe('landingMessage', () => {
  it('keeps the subject a headline: the first sentence, within 60 columns, its cut marked', () => {
    const [subject = ''] = landingMessage('6', LONG, '').split('\n');
    expect(subject.length).toBeLessThanOrEqual(60);
    expect(subject).toBe('Add a search method to the note store that matches titles…');
  });

  // R20: this repo's hook counts `${#subject}`, in bytes where the shell has no UTF-8 locale — `…` is three of them.
  it('fits 60 bytes too, so a cut subject or one of curly quotes passes a hook that counts bytes', () => {
    const curly = 'Keep the owner’s card where the owner’s goal’s tasks’ landings say so. Then more.';
    for (const id of ['6', 'g431']) {
      for (const brief of [LONG, curly]) expect(Buffer.byteLength(landingMessage(id, brief, '').split('\n')[0] ?? '')).toBeLessThanOrEqual(60);
    }
  });

  it('loses nothing: a cut line leads the body, above the rest of the summary', () => {
    expect(landingMessage('6', 'Fix it.', `${LONG}\nConstraint: none`)).toBe(`Add a search method to the note store that matches titles…\n\n${LONG}\n\nConstraint: none\n\nBriefy-Task: 6`);
  });

  it('leaves a short brief exactly as it was, and an empty summary adds no blank body', () => {
    expect(landingMessage('1', 'Fix the typo in README', '')).toBe('Fix the typo in README\n\nBriefy-Task: 1');
  });

  it('says in the subject what changed, never which work: a task’s own summary line, a goal’s ask, its trace last', () => {
    const summary = 'Verifier checks now wait ahead of progress-watch runs in the shared check queue\nThe queue keeps its order.';
    expect(landingMessage('2921', 'One task. Find and fix the root cause of a phase over its budget.', summary)).toBe(`Verifier checks now wait ahead of progress-watch runs in…\n\n${summary.replace('\n', '\n\n')}\n\nBriefy-Task: 2921`);
    expect(landingMessage('g187', 'Fix the root cause of ghost workers. Quote the owner.', '- Film workers end')).toBe('Fix the root cause of ghost workers\n\n- Film workers end\n\nBriefy-Task: g187');
    // A path after a dash is the worker's own words, never a Briefy command to take out.
    expect(landingMessage('7', 'Fix it.', 'Fix 500 on profile — /users route now returns 200')).toBe('Fix 500 on profile — /users route now returns 200\n\nBriefy-Task: 7');
  });
});

// Cut where a phrase ended and said with no mark, a subject read as the whole change and could say its opposite.
describe('a subject too long says that it was cut', () => {
  it.each([
    ['g1', 'add a search command (find links by text in the title or url) and an export command (write all links as JSON or CSV)', 'add a search command and an export command…'],
    ['8', 'Skip the database migration step in CI unless the schema files changed', 'Skip the database migration step in CI unless the schema…'],
    ['7', "add CLI test for search; review failure was the proof test's bogus call", 'add CLI test for search; review failure was the proof…'],
    ['20', 'add `import <file>` command that merges links from an exported JSON file', 'add `import <file>` command that merges links from an…'],
    ['23', 'netscape bookmark HTML import and export added, with CLI and tests', 'netscape bookmark HTML import and export added, with CLI…'],
    ['5', 'Hold every landing to the hook of the repo it lands in and the queue', 'Hold every landing to the hook of the repo it lands in…'],
    ['16', "converted linkbox to strict TypeScript run by node's type stripping", "converted linkbox to strict TypeScript run by node's type…"],
  ] as const)('%s: %s', (id, line, subject) => {
    const [said = '', whole = ''] = landingMessage(id, line, '').split('\n\n');
    expect([said, whole]).toEqual([subject, line]);
  });
});

/** A git that answers `log` with `out`, and fails where `out` is null; every call it was asked, kept. */
const gitSaying = (out: string | null, asked: string[][] = []) => (args: readonly string[]): Promise<{ readonly ok: true; readonly value: string } | { readonly ok: false }> => {
  asked.push([...args]);
  return Promise.resolve(out === null ? { ok: false } : { ok: true, value: out });
};
const titleOf = (message: string): string => message.split('\n\n')[0] ?? '';

// The third walk: a task with a correction leg landed as `add CLI test for search; review failure was the proof test's bogus
// call` (its last report), and a CLI you drove as its chat answer `The line is added and committed ("add typecheck line
// to…` over its own commit `add typecheck line to README tests section`.
describe('a landing is titled by the work: its first commit, else what it was asked', () => {
  const row = { id: '45', brief: 'Add one line to README.md after the tests line: Run npm run typecheck. Then commit it.', base: 'a21487f', branch: 'feat/one-line-readme' };

  it('takes the subject of its one own commit, on neither its base nor the branch it lands on, as git holds it', async () => {
    const asked: string[][] = [];
    const message = await messageFor(gitSaying('add typecheck line to README tests section\n', asked), row, 'main');
    expect(message).toBe('add typecheck line to README tests section\n\nBriefy-Task: 45');
    expect(asked).toEqual([['log', '--no-merges', '--reverse', '--format=%s', 'feat/one-line-readme', '^a21487f', '^main', '--']]);
  });

  it('takes the first of several, oldest first — never a correction leg after it', async () => {
    const message = await messageFor(gitSaying('add search command matching title or url\nadd CLI test for search; review failure was the proof test\'s bogus call\n'), row, 'goal/g1');
    expect(titleOf(message)).toBe('add search command matching title or url');
  });

  // A whole migration landed on main as `test: pin the HTTP API before the Fastify migration`, the first of its three commits.
  it('is titled by what the task is called where several commits land as one, each listed under it', async () => {
    const title = 'Migrate the HTTP layer from Express to Fastify', several = 'test: pin the HTTP API\nfeat: migrate the HTTP layer\nchore: declare the checks\n';
    expect(await messageFor(gitSaying(several), row, 'main', { title: () => title })).toBe(`${title}\n\n- test: pin the HTTP API\n- feat: migrate the HTTP layer\n- chore: declare the checks\n\nBriefy-Task: 45`);
    // One commit is the whole work: its own subject says it.
    expect(titleOf(await messageFor(gitSaying('feat: migrate the HTTP layer\n'), row, 'main', { title: () => title }))).toBe('feat: migrate the HTTP layer');
  });

  // Goal g306, 2026-12-04: `git log` read each part twice, its commit and the merge of it onto the goal's branch.
  it('titles its merge onto the goal’s branch apart from the commit it brings, its whole line kept where cut', async () => {
    const merged = await messageFor(gitSaying('add typecheck line to README tests section\n'), row, 'goal/g1', { merging: true });
    expect(merged).toBe('Merge: add typecheck line to README tests section\n\nBriefy-Task: 45');
    const long = 'add a summary subcommand that prints one line per city';
    const [said = '', whole = ''] = (await messageFor(gitSaying(`${long}\n`), row, 'goal/g1', { merging: true })).split('\n\n');
    expect(said.startsWith('Merge: ')).toBe(true);
    expect(Buffer.byteLength(said)).toBeLessThanOrEqual(60);
    expect(whole).toBe(long);
  });

  it('says what it was asked where the branch brings none, or cannot be read — never a report', async () => {
    const said = await Promise.all(['', null].map(async (out) => titleOf(await messageFor(gitSaying(out), row, 'main'))));
    expect(said).toEqual(['Add one line to README.md after the tests line: Run npm…', 'Add one line to README.md after the tests line: Run npm…']);
  });
});

const EDIT = 'add `edit <id>` command for title, url and tags';

/** `subject` committed in `repo`, a file of its own; the commit comes back. */
const commit = (repo: string, subject: string): string => {
  const file = `${subject.replace(/\W+/gu, '-')}.txt`;
  writeFileSync(join(repo, file), `${subject}\n`);
  git(repo, ['add', file]);
  git(repo, ['commit', '-q', '-m', subject]);
  return git(repo, ['rev-parse', 'HEAD']).trim();
};

/** A repo where `from`, cut from main, holds each of `work`; main moved on by a commit of its own after, and
 *  `fix/update`, cut from the work's tip, merged main in. Where main was cut, and the work's tip, come back. */
const movedOn = async (from: string, work: readonly string[]): Promise<{ readonly repo: string; readonly root: string; readonly tip: string }> => {
  const repo = await tempRepo();
  const root = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['checkout', '-q', '-b', from]);
  const tip = work.map((subject) => commit(repo, subject)).at(-1) ?? root;
  git(repo, ['checkout', '-q', 'main']);
  commit(repo, 'add --json flag to list, working with --tag in either order');
  git(repo, ['checkout', '-q', '-b', 'fix/update', tip]);
  git(repo, ['merge', '-q', '--no-ff', '-m', 'Merge main into the work', 'main']);
  return { repo, root, tip };
};

/** The title `branch` lands with on `onto` — `beyond` the branch that one lands on, where it is a goal's. */
const landedTitle = async (repo: string, row: { readonly branch: string; readonly base: string }, onto = 'main', beyond?: string): Promise<string> =>
  titleOf(await messageFor((args) => inRepo(repo, args), { ...row, id: '21', brief: 'Bring main into this work. Keep both.' }, onto, { beyond }));

// The sixth walk: an edit command's branch collided with main, and the task Briefy filed to update it from main landed on
// main titled `add --json flag to list, working with --tag in either order` — main's own commit, the one it merged in —
// while its files were the edit command. And a task of two commits, the work and a review-fix leg, landed under its brief.
describe('a landing is titled by its own first commit, never by one it was cut from or merged in', () => {
  it('an update from main, whose only commit since its base is the merge: the work it brings to main', async () => {
    const { repo, tip } = await movedOn('feat/edit', [EDIT]);
    expect(await landedTitle(repo, { branch: 'fix/update', base: tip })).toBe(EDIT);
  });

  it('an update from main that brings several commits: the title it is given, over each of them', async () => {
    const { repo, tip } = await movedOn('feat/edit', [EDIT, 'cover the edit command']);
    const message = await messageFor((args) => inRepo(repo, args), { id: '21', brief: 'Bring main into this work.', branch: 'fix/update', base: tip }, 'main', { title: () => 'Edit links in place' });
    expect(message).toBe(`Edit links in place\n\n- ${EDIT}\n- cover the edit command\n\nBriefy-Task: 21`);
  });

  it('the work and a review-fix leg: the work', async () => {
    const { repo, root } = await movedOn('feat/edit', [EDIT, 'fix the review: keep tags when the url changes']);
    expect(await landedTitle(repo, { branch: 'feat/edit', base: root })).toBe(EDIT);
  });

  // A goal's update fix is cut from the goal's branch and merges in main, where the goal lands: all it brings the goal
  // is main's, and its own work is the merge.
  it('a goal’s update from the branch it lands on: what it was asked, never that branch’s commit', async () => {
    const { repo, tip } = await movedOn('goal/g1', [EDIT]);
    expect(await landedTitle(repo, { branch: 'fix/update', base: tip }, 'goal/g1', 'main')).toBe('Bring main into this work');
  });

  // A follow-up is cut from the work it follows, which then landed on main by squash: its commits are still on the
  // follow-up's branch, and on no branch it lands on.
  it('a follow-up of work that landed by squash: its own commit', async () => {
    const repo = await tempRepo();
    git(repo, ['checkout', '-q', '-b', 'feat/40']);
    const tip = commit(repo, 'add tags to links');
    git(repo, ['checkout', '-q', '-b', 'feat/41']);
    commit(repo, 'show tags in the list output');
    git(repo, ['checkout', '-q', 'main']);
    git(repo, ['merge', '-q', '--squash', 'feat/40']);
    git(repo, ['commit', '-q', '-m', 'add tags to links']);
    expect(await landedTitle(repo, { branch: 'feat/41', base: tip })).toBe('show tags in the list output');
  });
});

// The third walk: goal g1's merge body listed its reviews' verdicts as bullets beside its changes ("- The search command
// is correctly implemented, … only minor … nits remain", "- … no defect is visible in the evidence shown").
describe('a goal’s merge body lists what it landed, a line a task', () => {
  it('each task once, under the subject it last landed with, in the order it first landed; nothing of a review', async () => {
    const asked: string[][] = [];
    // `git log --first-parent --reverse` of the goal's branch: subject, a tab, the trace.
    const log = ['add search command matching title or url\t7', 'add export command writing links as JSON or CSV\t8', 'Merge: add a search command that finds links by text\t7', 'Update from main\t', 'README documents the new search and export commands\t13'].join('\n');
    const goal = { id: 'g1', brief: 'add a search command (find links by text in the title or url) and an export command (write all links as JSON or CSV)', base: null, branch: 'goal/g1' };
    const message = await messageFor(gitSaying(`${log}\n`, asked), goal, 'main');
    expect(message).toBe(`add a search command and an export command…\n\n${goal.brief}\n\n- add a search command that finds links by text\n- add export command writing links as JSON or CSV\n- README documents the new search and export commands\n\nBriefy-Task: g1`);
    expect(asked[0]?.slice(0, 3)).toEqual(['log', '--first-parent', '--reverse']);
    expect(asked[0]?.at(-1)).toBe('main..goal/g1');
  });
});
