// How a finished branch lands (`merge-way.ts`), on a real repo: what the landing runs, not only what it lands. A
// rebase replays in the task's own checkout (never in the developer's), and that checkout's `.git` is the worker's to
// rewrite (§1.51).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import type { MergeWay } from '../core/prefer.js';
import type { Result } from '../core/result.js';
import { decoyGit } from '../workers/fixture.js';
import { declarationText } from './checks.js';
import { BRIEFY_COAUTHOR } from '../workers/coauthor.js';
import { advanceBranch } from '../workers/head.js';
import { droppedLine, fallbackOf, landingMessage, landWork, worded, type Landable, type Landed } from './merge-way.js';
import { git as inRepo, mergeTask, reclaim } from './results.js';
import { roomGit } from './room-done.js';
import { board, commitMore, editNotes, git, keptNotes, landsByRebase, notedCheckout, readyTask } from './task-fixture.js';
import { reportJson } from './fixture.js';
import { fakeDone } from './completion-fixture.js';

/** The developer moves on — a commit of theirs the replay must land on — and then the task is merged: it says merged, and
 *  its file is in their tree. */
const mergedAfterMine = async (r: Awaited<ReturnType<typeof readyTask>>): Promise<void> => {
  writeFileSync(join(r.repo, 'MINE.md'), 'the developer moved on\n');
  git(r.repo, ['add', 'MINE.md']);
  git(r.repo, ['commit', '-q', '-m', 'mine']);
  const done = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
  expect(done.ok, done.ok ? '' : done.error).toBe(true);
  expect([board(r.store, r.id)?.state, existsSync(join(r.repo, 'WORK.md'))]).toEqual(['merged', true]);
};

describe('a rebase landing replays in the task’s checkout', () => {
  it('through Briefy’s own git dir: a .git the worker pointed at a repo of its own runs nothing, and nothing lands', async () => {
    const { repo, store, path, id } = await readyTask({
      before: (r) => {
        writeFileSync(join(r, '.briefy.json'), '{"checks":[],"merge":"rebase"}\n');
        git(r, ['commit', '-qam', 'this repo lands by rebase']);
      },
    });
    const branch = board(store, id)?.branch ?? '';
    const tip = git(repo, ['rev-parse', branch]).trim();
    const { decoy, bend, fired } = await decoyGit();
    // The worker's repo knows every commit of the real one — one line of alternates — and names the task's branch.
    writeFileSync(join(decoy, '.git', 'objects', 'info', 'alternates'), `${join(repo, '.git', 'objects')}\n`);
    mkdirSync(dirname(join(decoy, '.git', 'refs', 'heads', branch)), { recursive: true });
    writeFileSync(join(decoy, '.git', 'refs', 'heads', branch), `${tip}\n`);
    bend(path);
    const merged = await mergeTask({ store, bus: createBus() }, repo, id);
    expect(fired()).toBe(false);
    expect(merged.ok).toBe(false);
  });

  // A repo that asks for `rebase` replays the branch in the task's own checkout — a tree the worker wrote. Under
  // Husky 9's `core.hooksPath=.husky/_` that folder is ignored, so a worker can fill it unseen, and the replay ran its
  // pre-rebase, post-checkout and post-rewrite as the owner, unjailed (measured).
  it('replays in the task’s checkout with none of that tree’s hooks run', async () => {
    const ran = join(tmpdir(), `rebase-hook-ran-${String(process.pid)}`);
    const r = await readyTask({ before: landsByRebase((repo) => git(repo, ['config', 'core.hooksPath', '.husky/_'])) });
    const hooks = join(r.path, '.husky', '_');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, '.gitignore'), '*\n');
    for (const hook of ['pre-rebase', 'post-checkout', 'post-rewrite']) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\ntouch '${ran}-${hook}'\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    await mergedAfterMine(r);
    expect(['pre-rebase', 'post-checkout', 'post-rewrite'].filter((hook) => existsSync(`${ran}-${hook}`))).toEqual([]);
  });

  // A finished task of its own gives its checkout back a week on (task row 83); its branch still lands as the repo asks.
  it('replays a task whose checkout was given back in a throwaway of its branch, and leaves none behind', async () => {
    const r = await readyTask({ before: landsByRebase() });
    expect(await reclaim(r.store, r.repo, { id: r.id, kind: 'task', worktree: r.path, branch: board(r.store, r.id)?.branch ?? null })).toBe('gone');
    // A temp folder of this test's own: another test file of the same run cuts throwaways in the shared one meanwhile.
    const own = mkdtempSync(join(tmpdir(), 'briefy-merge-way-'));
    const shared = process.env['TMPDIR'];
    process.env['TMPDIR'] = own;
    const throwaways = (): readonly string[] => readdirSync(own).filter((name) => name.startsWith('briefy-checkout-'));
    try {
      await mergedAfterMine(r);
      // Replayed, not merged: your branch is a line, the work on top of your own commit.
      expect(git(r.repo, ['log', '-2', '--format=%s']).split('\n')[1]).toBe('mine');
      expect(throwaways()).toEqual([]);
    } finally {
      if (shared === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = shared;
      rmSync(own, { recursive: true, force: true });
    }
  });
});

/** A repo that lands by rebase and keeps its own AGENTS.md, a task's checkout of it with Briefy's block in it, the task's
 *  edit there and its branch moved to it, then yours on your branch — and the landing, with the daemon's own git in the
 *  checkout as the results loop hands it (`roomGit` is that git). */
const replayed = async (task: readonly [string, string], yours: readonly [string, string]): Promise<{ readonly repo: string; readonly path: string; readonly block: string; readonly tip: string; readonly landed: Result<Landed, string> }> => {
  const { repo, w, block } = await notedCheckout({ '.briefy.json': '{"checks":[],"merge":"rebase"}\n' });
  await editNotes(w.path, ...task);
  await advanceBranch(w);
  await editNotes(repo, ...yours);
  const tip = git(w.path, ['rev-parse', 'HEAD']);
  return { repo, path: w.path, block, tip, landed: await landWork({ repo: inRepo, checkout: roomGit }, repo, { branch: w.branch, worktree: w.path, kind: 'task', label: '#1' }, { message: 'Merge #1: the notes' }) };
};

// Row 53: a task's checkout keeps Briefy's block in the repo's own AGENTS.md, which git is told to leave alone, and the
// replay onto a commit that changed that file was refused — "Your local changes to the following files would be
// overwritten by checkout: AGENTS.md" (git 2.50 and 2.55, 2026-10-03).
describe('a rebase landing where the repo keeps its own AGENTS.md', () => {
  it('replays onto your edit of it: your branch takes both edits and none of Briefy’s block, and the checkout keeps the block', async () => {
    const r = await replayed(['line three', 'line three, as the task asked'], ['line one', 'line one, as you changed it']);
    expect(r.block).toMatch(/^<!-- briefy:managed start -->/u);
    expect(r.landed.ok ? '' : r.landed.error).toBe('');
    expect(git(r.repo, ['show', 'HEAD:AGENTS.md'])).toBe('line one, as you changed it\nline two\nline three, as the task asked\n');
    expect(await keptNotes(r.path)).toBe(r.block);
  });

  it('stops on a conflict in AGENTS.md itself: the replay is aborted, the task’s commit stands, and the block is back', async () => {
    const r = await replayed(['line one', 'line one, as the task asked'], ['line one', 'line one, as you changed it']);
    expect(r.landed.ok ? '' : r.landed.error).toContain('could not apply');
    expect(git(r.path, ['rev-parse', 'HEAD'])).toBe(r.tip);
    expect(await keptNotes(r.path)).toBe(r.block);
  });
});

/** A commit-msg hook in a folder of its own that the repo's `core.hooksPath` names. */
const withHook = (repo: string, script: string): void => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-hooks-'));
  writeFileSync(join(dir, 'commit-msg'), script);
  chmodSync(join(dir, 'commit-msg'), 0o755);
  git(repo, ['config', 'core.hooksPath', dir]);
};
const refusing = (word: string): string => `#!/bin/sh\nif grep -qi '${word}' "$1"; then printf 'blocked: names ${word}\\n' >&2; exit 1; fi\n`;
/** This repo's own hook: privacy, identity and a descriptive subject within 60 columns. */
const OWN_HOOK = readFileSync(new URL('../../.githooks/commit-msg', import.meta.url), 'utf8');
const lastMessage = (repo: string): string => git(repo, ['log', '-1', '--format=%B']).trim();
const rowOf = (r: Awaited<ReturnType<typeof readyTask>>, kind: Landable['kind']): Landable => ({ branch: board(r.store, r.id)?.branch ?? '', worktree: r.path, kind, label: '#7' });
const gits = { repo: inRepo, checkout: roomGit };
const recordingGit = (messages: string[]): typeof inRepo => (cwd, args) => {
  if (args[0] === 'hook') messages.push(readFileSync(args.at(-1) ?? '', 'utf8').trimEnd());
  return inRepo(cwd, args);
};

/** A task whose branch's commits cite "R6, R9. M11.", landed as `kind` with `message` under this repo's own hook, by
 *  the repo's own git or the one given. */
const citedUnderOwnHook = async (kind: Landable['kind'], message: string, repoGit = inRepo, preferred: MergeWay | null = null): Promise<{ readonly repo: string; readonly landed: Landed }> => {
  const r = await readyTask();
  commitMore(r.path, 'R6, R9. M11.');
  withHook(r.repo, OWN_HOOK);
  const landed = await landWork({ ...gits, repo: repoGit }, r.repo, rowOf(r, kind), { message, preferred });
  if (!landed.ok) throw new Error(landed.error);
  return { repo: r.repo, landed: landed.value };
};

// Task #214: /merge was refused "blocked (R18)" by the repo's commit-msg hook for one word a brief quoted, while every
// task commit had passed it.
describe('a landing message the repo’s commit-msg hook refuses', () => {
  const vendor = /grep -qiE '([a-z]+)\|/u.exec(OWN_HOOK)?.[1] ?? '';
  it('lands once more in short — the subject, the task numbers and its trace — and says which lines fell out and why', async () => {
    const r = await readyTask();
    withHook(r.repo, refusing('acmecode'));
    const quoted = 'It quotes the acmecode SDK path that #203 named.';
    const landed = await landWork(gits, r.repo, rowOf(r, 'task'), { message: landingMessage('7', 'Fix the parser.', `Fixed the parser\n${quoted}`) });
    if (!landed.ok) throw new Error(landed.error);
    expect([landed.value.dropped, landed.value.why]).toEqual([[quoted], 'blocked: names acmecode']);
    expect(lastMessage(r.repo)).toBe('Fixed the parser\n\nTask #203.\n\nBriefy-Task: 7');
    expect(droppedLine(landed.value)).toBe(`the repo's commit-msg hook refused the landing message (blocked: names acmecode), so it landed in short — dropped: "${quoted}"`);
    expect(existsSync(join(r.repo, 'WORK.md'))).toBe(true);
  });

  // The final race, 2026-12-03: a hook that asks the body for a rule ID refused five landings, each of work whose own
  // commits it reads one by one. A landing carried its commit's title and none of its body.
  it('lands with the whole message of the commit it is titled by, where the hook asks the body for more than a title', async () => {
    const ticketed = '#!/bin/sh\ngrep -qE "^Refs: [A-Z]+-[0-9]+$" "$1" || { printf "blocked: names no ticket\\n" >&2; exit 1; }\n';
    const r = await readyTask();
    commitMore(r.path, '#41 is its ticket', 'Refs: SHOP-41');
    withHook(r.repo, ticketed);
    const landed = await landWork(gits, r.repo, rowOf(r, 'task'), { message: `${landingMessage('7', 'Add more.', 'more')}\n${BRIEFY_COAUTHOR}` });
    if (!landed.ok) throw new Error(landed.error);
    // Its `#` line set in, as every landing's is: a hook skips a `#` line that `-m` keeps.
    expect(lastMessage(r.repo)).toBe(`more\n\n #41 is its ticket\n\nRefs: SHOP-41\nBriefy-Task: 7\n${BRIEFY_COAUTHOR}`);
    expect([landed.value.why, landed.value.dropped, droppedLine(landed.value)]).toEqual(['blocked: names no ticket', [], "the repo's commit-msg hook refused the landing message (blocked: names no ticket), so it landed with the whole message of the work's own commit"]);
    // A landing titled by no commit of the work's has no such message to take: refused, in the hook's words.
    const other = await readyTask();
    commitMore(other.path, 'Refs: SHOP-42');
    withHook(other.repo, ticketed);
    const refused = await landWork(gits, other.repo, rowOf(other, 'task'), { message: landingMessage('7', 'Add more.', 'Added the rest') });
    const REFUSED = "the repo's commit-msg hook refused the landing message (blocked: names no ticket), and its short form too (blocked: names no ticket)";
    expect(refused.ok ? '' : refused.error).toContain(REFUSED);
    // Two commits of one title: which one's body would land is not code's to guess, so neither does (the third read).
    git(other.path, ['commit', '-q', '--allow-empty', '-m', 'more', '-m', 'Refs: SHOP-43']);
    const twice = await landWork(gits, other.repo, rowOf(other, 'task'), { message: landingMessage('7', 'Add more.', 'more') });
    expect(twice.ok ? '' : twice.error).toContain(REFUSED);
  });

  it.each([
    // A subject names no id (goal g241): the last resort says what the landing does, and its trace which work it was.
    ['7', "Land the task's work", 'task'],
    ['g157', "Land the goal's work", 'goal'],
  ] as const)('lands with only what it does, in words, after the hook refuses the short subject: %s', async (id, numbered, kind) => {
    const subject = kind === 'goal' ? `Fix ${vendor}` : `Fixed ${vendor}`;
    const message = `${landingMessage(id, `Fix ${vendor}. Keep #7 and #203 in view.`, kind === 'goal' ? `#7 done: Fixed ${vendor}` : `Fixed ${vendor}`)}\n${BRIEFY_COAUTHOR}`;
    const asked: string[] = [];
    const { repo, landed } = await citedUnderOwnHook(kind, message, recordingGit(asked));
    expect(lastMessage(repo)).toBe(`${numbered}\n\nR6, R9. M11.\n\nBriefy-Task: ${id}\n${BRIEFY_COAUTHOR}`);
    expect(landed.dropped).toEqual(kind === 'goal' ? [subject, `- Fixed ${vendor}`] : [subject]);
    expect(asked.map((m) => m.split('\n')[0])).toEqual([subject, subject, subject, subject, numbered]);
    expect(existsSync(join(repo, 'WORK.md'))).toBe(true);
  });

  // A goal lands as one commit (developer drive, 2026-12-10: nine on main for a goal of four tasks); a merge commit where
  // the repo or your rule asks for one.
  it.each([
    [null, 1],
    ['merge', 2],
  ] as const)('under this repo’s own hook: a goal (way %s) lands with the subject cut to 50, its trace, and the IDs its commits cite', async (preferred, parents) => {
    const message = landingMessage('g1', 'Hold every landing to the hook of the repo it lands in. Name nothing else.', '#212 done: Quote the 🤖 footer · #213 done: Keep the rest');
    expect(message).toBe('Hold every landing to the hook of the repo it lands in\n\n- Quote the 🤖 footer\n- Keep the rest\n\nBriefy-Task: g1');
    // Refused for its words (R18), the message whole with its IDs is refused too, and it lands in short.
    const { repo, landed } = await citedUnderOwnHook('goal', message, inRepo, preferred);
    expect(landed.why).toBe('blocked (R18): commit message mentions the vendor tool');
    expect(lastMessage(repo)).toBe('Hold every landing to the hook of the repo\n\nR6, R9. M11.\n\nBriefy-Task: g1');
    expect(git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ')).toHaveLength(1 + parents);
  });

  // Goals g197, g199 and g205 (2026-10-29): a goal's summary starts "#2651 done: …", the hook reads a `#` line as git's
  // editor comment and skipped it, `-m` kept it, and its hold line named the reviewer's vendor tool: refused at the push.
  it('under this repo’s own hook: a summary line that starts with # is judged too, and a vendor name in it never lands', async () => {
    const summary = `#7: not taken — reviewed by ${vendor}-code:${vendor}-model, which also wrote part of this`;
    const { repo, landed } = await citedUnderOwnHook('goal', landingMessage('g1', 'Hold every landing to the hook.', summary));
    expect(lastMessage(repo)).not.toMatch(new RegExp(vendor, 'iu'));
    expect(landed.why).toBe('blocked (R18): commit message mentions the vendor tool');
  });

  it('under this repo’s own hook: an ordinary message lands whole without appending historical IDs', async () => {
    const said = landingMessage('7', 'Hold every landing to the hook of the repo it lands in.', 'Held every landing to the hook\nKept the whole line and the summary.');
    const { repo, landed } = await citedUnderOwnHook('task', `${said}\n${BRIEFY_COAUTHOR}`);
    expect([landed.why, landed.dropped, droppedLine(landed)]).toEqual(['', [], '']);
    expect(lastMessage(repo)).toBe(`${said}\n${BRIEFY_COAUTHOR}`);
    const accepted = lastMessage(repo);
    const asked: string[] = [];
    expect(await worded(recordingGit(asked), repo, { message: accepted, from: 'HEAD', branch: 'HEAD' })).toEqual({ ok: true, value: { message: accepted, dropped: [], why: '' } });
    expect(asked).toEqual([accepted]);
  });

  it('the short form is the subject cut to 50, the task numbers, and the IDs the branch’s commits cite: every other line is dropped', () => {
    const subject = 'Merge task #7: Fix the parser and the lexer that it reads from';
    const message = `${subject}\n\nQuote #203 and R1.\n\ndid it`;
    expect(fallbackOf(message, 'work\n\nR6, R9. M11.\nmore\n\nR9, UNLOCK.')).toEqual({ message: 'Merge task #7: Fix the parser and the lexer\n\nTasks #7, #203.\n\nR6, R9. M11, UNLOCK.', dropped: [subject, 'Quote #203 and R1.', 'did it'] });
    expect(fallbackOf(message, 'work').message).toBe('Merge task #7: Fix the parser and the lexer\n\nTasks #7, #203.');
  });

  // A branch that loosens the declaration lands with yours put back (`keep`): a squash then commits after `putBack`, and a
  // merge commit, where one is asked for, stops at `--no-commit` — both refused by the hook, undone with `reset --merge`,
  // and made once more.
  it.each([
    ['task', null],
    ['goal', null],
    ['goal', 'merge'],
  ] as const)('a %s (way %s) that loosens .briefy.json lands in short with your declaration kept', async (kind, preferred) => {
    const yours = declarationText([{ name: 'guard', run: 'true' }]);
    const r = await readyTask({ before: (repo) => {
      writeFileSync(join(repo, '.briefy.json'), yours);
      git(repo, ['add', '.briefy.json']);
      git(repo, ['commit', '-q', '-m', 'guard']);
    } });
    writeFileSync(join(r.path, '.briefy.json'), declarationText([]));
    git(r.path, ['commit', '-q', '-am', 'drop the guard']);
    withHook(r.repo, refusing('acmecode'));
    const id = kind === 'goal' ? 'g7' : '7';
    const landed = await landWork(gits, r.repo, rowOf(r, kind), { message: landingMessage(id, 'Fix it.', 'Fixed it\nQuoted acmecode.'), preferred });
    if (!landed.ok) throw new Error(landed.error);
    expect([landed.value.why, landed.value.theirs === '', lastMessage(r.repo)]).toEqual(['blocked: names acmecode', false, `${kind === 'goal' ? 'Fix it' : 'Fixed it'}\n\nBriefy-Task: ${id}`]);
    expect([git(r.repo, ['show', 'HEAD:.briefy.json']), existsSync(join(r.repo, 'WORK.md')), git(r.repo, ['status', '--porcelain'])]).toEqual([yours, true, '']);
    expect(git(r.repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ')).toHaveLength(preferred === 'merge' ? 3 : 2);
  });

  it('a hook that could not be asked is no refusal: nothing lands in short, and the first failure is said with why', async () => {
    const r = await readyTask();
    withHook(r.repo, refusing('acmecode'));
    const head = git(r.repo, ['rev-parse', 'HEAD']);
    const unasked = { ...gits, repo: (cwd: string, args: readonly string[]) => (args[0] === 'hook' ? Promise.reject(new Error('no git hook')) : inRepo(cwd, args)) };
    const landed = await landWork(unasked, r.repo, rowOf(r, 'task'), { message: landingMessage('7', 'Fix it.', 'Fixed it\nQuoted acmecode.') });
    expect(landed.ok ? '' : landed.error).toMatch(/blocked: names acmecode[\s\S]*\(the commit-msg hook could not be asked: no git hook\)$/u);
    expect(git(r.repo, ['rev-parse', 'HEAD'])).toBe(head);
  });

  it('/merge says on its own line which lines fell out and the hook’s words why', async () => {
    const r = await readyTask();
    const quoted = 'Fix the parser that the lexer reads from, where it quotes the acmecode SDK path';
    // Two commits on its branch, the work's then a leg's: the landing says the work's, cut whole, the line whole under it —
    // never the leg's, its report, nor the row's summary.
    git(r.path, ['commit', '-q', '--amend', '-m', quoted]);
    commitMore(r.path);
    const completed = fakeDone(r.store, r.id, { brief: `${quoted}. Keep it short.`, summary: 'landed directly in 9b278316', report: reportJson(['WORK.md'], 'Fixed the parser; the review was wrong') });
    if (!completed.ok) throw completed.error;
    withHook(r.repo, refusing('acmecode'));
    const done = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
    expect(done.ok ? done.value : done.error).toContain(`the repo's commit-msg hook refused the landing message (blocked: names acmecode), so it landed in short — dropped: "${quoted}"`);
    expect(lastMessage(r.repo)).toMatch(new RegExp(`^Fix the parser that the lexer reads from\\n\\nBriefy-Task: ${r.id}$`, 'u'));
  });

  it('refused in short and number-only forms too, it says both refusals and lands nothing', async () => {
    const r = await readyTask();
    withHook(r.repo, refusing('task'));
    const head = git(r.repo, ['rev-parse', 'HEAD']);
    const asked: string[] = [];
    const landed = await landWork({ ...gits, repo: recordingGit(asked) }, r.repo, rowOf(r, 'task'), { message: landingMessage('7', 'Fix the parser.', 'Fixed the parser') });
    expect(landed.ok ? '' : landed.error).toBe("the repo's commit-msg hook refused the landing message (blocked: names task), and its short form too (blocked: names task)");
    expect(asked.map((m) => m.split('\n')[0])).toEqual(['Fixed the parser', 'Fixed the parser', "Land the task's work"]);
    expect(git(r.repo, ['rev-parse', 'HEAD'])).toBe(head);
  });
});

// Goal g241 (2026-10-30): a goal's subject was the first sentence of its line, word for word, and main took "Starting from
// branch carry/g165 (this goal's work so…", "Starting from branch carry/g224 (this goal's work so…" and "Root fix,
// starting from branch carry/e162-history (one…" — against the owner's 2026-10-29 ruling. The three lines that landed so,
// and three waiting to land the same way, each as their goal's first sentence was asked.
describe('a landing subject names no id, branch or id placeholder', () => {
  const LINES = [
    ['g229', "Starting from branch carry/g165 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Start from fix/find-fix-cause-task (task #1853's work), fix all eight standing review findings in one round, and land through review and the merge queue. Recover the evidence."],
    ['g227', "Starting from branch carry/g224 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Make every common action one key or one click, with no typed command, by adding board shortcuts and a global new-task key and extending the existing ^K palette. The owner asked."],
    ['g232', 'Root fix, starting from branch carry/e162-history (one commit b1b14c4 that adds src/evals/e162/history-fixtures/: the old package.json, vitest.config.ts and src/test-home.ts at the parent of 5667522, and vitest.config.ts at the parent of 7f10608): build on that commit, keep it. Why: this repo restarted.'],
    ['g228', "Starting from branch carry/g152 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Implement step 8 of the no-API-key plan: with the repo's switch on, Briefy's chat runs on the user's installed, unmodified AI CLI using its own login, Briefy's existing chat tools over MCP and Briefy's chat rules as instructions, without needing a Briefy-owned model login."],
    ['g235', 'Root fix: a goal\'s "Review gN against its Done when" check runs on the cheapest model of the reviewer\'s route, not the model the owner set for reviews. pinReviewer sorts them.'],
    ['g240', "Root fix, narrow (replaces g233, which the owner stopped as too big on 2026-10-30): a worker's evidence files never reach main. Evidence means new files."],
  ] as const;
  const subjectOf = (message: string): string => message.split('\n')[0] ?? '';
  // Each pattern the repo's commit-msg hook refuses a subject for, as `.githooks/commit-msg` spells it.
  const HANDLES = [/(?<![\p{L}\p{N}_/.#-])g(?:\d+|N)(?![\p{L}\p{N}_])/u, /#(?:\d+|N)(?![\p{L}\p{N}_])/u, /\btask \d+\b/u, /(?<![\p{L}\p{N}_/.-])(?:carry|feat|fix|queue)\//u];

  it.each(LINES)('%s lands under a subject in words that fits the hook', (id, line) => {
    const subject = subjectOf(landingMessage(id, line, ''));
    expect(subject).not.toBe('');
    expect(HANDLES.filter((handle) => handle.test(subject))).toEqual([]);
    expect(Buffer.byteLength(subject)).toBeLessThanOrEqual(60);
    expect(landingMessage(id, line, '')).toContain(`Briefy-Task: ${id}`);
  });

  it('says the work in words the way its first sentence does, the whole sentence still in the body', () => {
    const [id, line] = LINES[5];
    const message = landingMessage(id, line, '');
    expect(subjectOf(message)).toBe("Root fix, narrow: a worker's evidence files never reach main");
    expect(message).toContain('(replaces g233, which the owner stopped as too big on 2026-10-30)');
    expect(subjectOf(landingMessage(LINES[0][0], LINES[0][1], ''))).toMatch(/^Fix all eight standing review findings in one round/u);
    expect(subjectOf(landingMessage(LINES[4][0], LINES[4][1], ''))).toMatch(/^Root fix: a goal's "Review the planned work against its/u);
  });
});
