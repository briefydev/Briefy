// How a finished branch lands (`merge-way.ts`), on a real repo: what the landing runs, not only what it lands. A
// rebase replays in the task's own checkout (never in the developer's), and that checkout's `.git` is the worker's to
// rewrite (§1.51).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { mapErr, type Result } from '../core/result.js';
import { decoyGit } from '../workers/fixture.js';
import { declarationText } from './checks.js';
import { BRIEFY_COAUTHOR } from '../workers/coauthor.js';
import { advanceBranch } from '../workers/head.js';
import { droppedLine, fallbackOf, landingMessage, landWork, worded, type Gits, type Landable, type Landed } from './merge-way.js';
import * as throwaway from './throwaway.js';
import { git as inRepo, mergeTask, reclaim } from './results.js';
import { daemonGit } from '../workers/daemon-git.js';
import { board, commitMore, editNotes, git, keptNotes, landsByRebase, notedCheckout, readyTask } from './task-fixture.js';
import { reportJson } from './fixture.js';
import { fakeDone } from './completion-fixture.js';

const checkoutGit: Gits['checkout'] = async (cwd, args) => mapErr(await daemonGit(cwd, args), (error) => error.message);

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
  // Husky 9's `core.hooksPath=.husky/_` that folder is ignored, so a worker can fill it unseen, and the replay must not
  // run its pre-rebase, post-checkout and post-rewrite as the user, unjailed.
  // A rebase left standing there, by a cut replay or by hand, is not one this landing began: it starts nothing over it,
  // so its abort never throws away a resolution made there.
  it('ends no rebase left standing in the task’s checkout: git’s refusal and that rebase said, and the rebase as it was', async () => {
    const r = await readyTask({ before: landsByRebase() }), branch = board(r.store, r.id)?.branch ?? '';
    writeFileSync(join(r.repo, 'WORK.md'), 'yours\n');
    git(r.repo, ['add', 'WORK.md']);
    git(r.repo, ['commit', '-q', '-m', 'yours']);
    const head = git(r.repo, ['rev-parse', 'HEAD']).trim();
    expect(() => git(r.path, ['rebase', head])).toThrow();
    const standing = resolve(r.path, git(r.path, ['rev-parse', '--git-path', 'rebase-merge']).trim()), ran: string[] = [];
    const out = await landWork({ repo: inRepo, checkout: async (cwd, args) => { ran.push(args.join(' ')); return checkoutGit(cwd, args); } }, r.repo, { branch, worktree: r.path, kind: 'task', label: '#1' }, { message: 'Add a file' });
    expect(out.ok ? '' : out.error).toContain(` — a rebase is in progress in ${r.path}: \`git rebase --continue\` keeps what was resolved and goes on, and \`git rebase --abort\` throws that away and puts back what stood before it began; it stood before this step, so it was not aborted`);
    expect([ran.includes('rebase --abort'), existsSync(standing), git(r.repo, ['rev-parse', 'HEAD']).trim()]).toEqual([false, true, head]);
  });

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
    expect(await reclaim(r.store, r.repo, { id: r.id, kind: 'task', worktree: r.path, branch: board(r.store, r.id)?.branch ?? null }, { bus: createBus() })).toBe('gone');
    // Another test file of the same run cuts throwaways beside these: the ones cut here are read off the cuts themselves.
    const made: string[] = [], real = throwaway.checkoutAt;
    const cuts = vi.spyOn(throwaway, 'checkoutAt').mockImplementation(async (...args) => {
      const out = await real(...args);
      if (out.ok) made.push(dirname(out.value.dir));
      return out;
    });
    try {
      await mergedAfterMine(r);
      // Replayed, not merged: your branch is a line, the work on top of your own commit.
      expect(git(r.repo, ['log', '-2', '--format=%s']).split('\n')[1]).toBe('mine');
      expect([made.length > 0, made.filter((dir) => existsSync(dir))]).toEqual([true, []]);
    } finally {
      cuts.mockRestore();
    }
  });
});

describe('a rebase landing and the give-back of the task’s checkout', () => {
  /** Enough reads of the checkout for a give-back that waits for nothing to have come to `recycle`. */
  const READS = 20;
  /** A finished task you moved on from, its landing and its give-back, and the order they worked in its checkout in. */
  const both = async () => {
    const r = await readyTask({ before: landsByRebase() }), branch = board(r.store, r.id)?.branch ?? '', order: string[] = [];
    commitMore(r.repo);
    const reads = async (): Promise<void> => { for (let i = 0; i < READS; i += 1) await checkoutGit(r.path, ['status', '--porcelain']); };
    return {
      r, branch, order, reads,
      back: (held: Promise<undefined> = Promise.resolve(undefined)) => reclaim(r.store, r.repo, { id: r.id, kind: 'task', worktree: r.path, branch }, { recycle: async () => { order.push('give-back'); await held; return false; }, bus: createBus() }),
      land: (during: () => Promise<void>, forwarding: () => Promise<void> = () => Promise.resolve()) => landWork({ repo: async (cwd, args) => {
        if (args.includes('--ff-only')) { await forwarding(); order.push('fast-forward'); }
        return inRepo(cwd, args);
      }, checkout: async (cwd, args) => {
        const ran = await checkoutGit(cwd, args);
        if (args[0] === 'rebase' && cwd === r.path) { await during(); order.push('replay'); }
        return ran;
      } }, r.repo, { branch, worktree: r.path, kind: 'task', label: '#1' }, { message: 'Add a file' }),
    };
  };
  /** The work is in your branch and on its own, and its checkout is gone. */
  const landed = ({ r, branch }: Awaited<ReturnType<typeof both>>): void => {
    expect([existsSync(join(r.repo, 'WORK.md')), git(r.repo, ['rev-parse', branch]), existsSync(r.path)]).toEqual([true, git(r.repo, ['rev-parse', 'HEAD']), false]);
  };

  it('gives the checkout back only once the replay in it is over', async () => {
    const b = await both(), given: ReturnType<typeof reclaim>[] = [];
    const out = await b.land(async () => { given.push(b.back()); await b.reads(); });
    expect(out.ok ? '' : out.error).toBe('');
    expect(await Promise.all(given)).toEqual(['gone']);
    expect(b.order.filter((step) => step !== 'fast-forward')).toEqual(['replay', 'give-back']);
    landed(b);
  });

  it('replays in a throwaway where the give-back came first', async () => {
    const b = await both(), held = Promise.withResolvers<undefined>(), given = b.back(held.promise);
    const landing = b.land(() => Promise.resolve());
    await b.reads();
    held.resolve(undefined);
    const [out, back] = await Promise.all([landing, given]);
    expect([out.ok ? '' : out.error, back, b.order]).toEqual(['', 'gone', ['give-back', 'fast-forward']]);
    landed(b);
  });

  it('gives the checkout back while your branch is still moving up to the replay', async () => {
    const b = await both(), given: Awaited<ReturnType<typeof reclaim>>[] = [];
    const out = await b.land(() => Promise.resolve(), async () => { given.push(await b.back()); });
    expect([out.ok ? '' : out.error, given, b.order]).toEqual(['', ['gone'], ['replay', 'give-back', 'fast-forward']]);
    landed(b);
  });

  it('lands the replay alone where a commit reaches the task’s branch after it', async () => {
    const b = await both();
    const out = await b.land(() => Promise.resolve(), () => {
      git(b.r.repo, ['update-ref', `refs/heads/${b.branch}`, git(b.r.repo, ['commit-tree', `${b.branch}^{tree}`, '-p', b.branch, '-m', 'later']).trim()]);
      return Promise.resolve();
    });
    expect(out.ok ? '' : out.error).toBe('');
    expect(git(b.r.repo, ['rev-parse', 'HEAD'])).toBe(git(b.r.repo, ['rev-parse', `${b.branch}^`]));
  });
});

/** A repo that lands by rebase and keeps its own AGENTS.md, a task's checkout of it with Briefy's block in it, the task's
 *  edit there and its branch moved to it, then yours on your branch — and the landing, with the daemon's own git in the
 *  checkout as the results loop hands it. */
const replayed = async (task: readonly [string, string], yours: readonly [string, string]): Promise<{ readonly repo: string; readonly path: string; readonly block: string; readonly tip: string; readonly landed: Result<Landed, string> }> => {
  const { repo, w, block } = await notedCheckout({ '.briefy.json': '{"checks":[],"merge":"rebase"}\n' });
  await editNotes(w.path, ...task);
  await advanceBranch(w);
  await editNotes(repo, ...yours);
  const tip = git(w.path, ['rev-parse', 'HEAD']);
  return { repo, path: w.path, block, tip, landed: await landWork({ repo: inRepo, checkout: checkoutGit }, repo, { branch: w.branch, worktree: w.path, kind: 'task', label: '#1' }, { message: 'Merge #1: the notes' }) };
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
const gits = { repo: inRepo, checkout: checkoutGit };
const recordingGit = (messages: string[]): typeof inRepo => (cwd, args) => {
  if (args[0] === 'hook') messages.push(readFileSync(args.at(-1) ?? '', 'utf8').trimEnd());
  return inRepo(cwd, args);
};

/** A task whose branch's commits cite "R6, R9. M11.", landed as `kind` with `message` under this repo's own hook, by
 *  the repo's own git or the one given. */
const citedUnderOwnHook = async (kind: Landable['kind'], message: string, repoGit = inRepo): Promise<{ readonly repo: string; readonly landed: Landed }> => {
  const r = await readyTask();
  commitMore(r.path, 'R6, R9. M11.');
  withHook(r.repo, OWN_HOOK);
  const landed = await landWork({ ...gits, repo: repoGit }, r.repo, rowOf(r, kind), { message });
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
    const message = `${landingMessage(id, `Fix ${vendor}. Keep #7 and #203 in view.`, kind === 'goal' ? `- Fixed ${vendor}` : `Fixed ${vendor}`)}\n${BRIEFY_COAUTHOR}`;
    const asked: string[] = [];
    const { repo, landed } = await citedUnderOwnHook(kind, message, recordingGit(asked));
    expect(lastMessage(repo)).toBe(`${numbered}\n\nR6, R9. M11.\n\nBriefy-Task: ${id}\n${BRIEFY_COAUTHOR}`);
    expect(landed.dropped).toEqual(kind === 'goal' ? [subject, `- Fixed ${vendor}`] : [subject]);
    expect(asked.map((m) => m.split('\n')[0])).toEqual([subject, subject, subject, subject, numbered]);
    expect(existsSync(join(repo, 'WORK.md'))).toBe(true);
  });

  it('under this repo’s own hook: a goal’s merge commit lands with the subject cut to 50, its trace, and the IDs its commits cite', async () => {
    const message = landingMessage('g1', 'Hold every landing to the hook of the repo it lands in. Name nothing else.', '- Quote the 🤖 footer\n- Keep the rest');
    expect(message).toBe('Hold every landing to the hook of the repo it lands in\n\n- Quote the 🤖 footer\n- Keep the rest\n\nBriefy-Task: g1');
    // Refused for its words (R18), the message whole with its IDs is refused too, and it lands in short.
    const { repo, landed } = await citedUnderOwnHook('goal', message);
    expect(landed.why).toBe('blocked (R18): commit message mentions the vendor tool');
    expect(lastMessage(repo)).toBe('Hold every landing to the hook of the repo it…\n\nR6, R9. M11.\n\nBriefy-Task: g1');
    expect(git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ')).toHaveLength(3);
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
    expect(fallbackOf(message, 'work\n\nR6, R9. M11.\nmore\n\nR9, UNLOCK.')).toEqual({ message: 'Merge task #7: Fix the parser and the lexer…\n\nTasks #7, #203.\n\nR6, R9. M11, UNLOCK.', dropped: [subject, 'Quote #203 and R1.', 'did it'] });
    // A subject already cut, its whole line under it: the line that fell out is said once, whole.
    const whole = 'Fix the parser that the lexer reads from, where it quotes the SDK path';
    for (const merging of [false, true]) expect(fallbackOf(landingMessage('7', 'x', whole, merging), '').dropped).toEqual([whole]);
    expect(fallbackOf(message, 'work').message).toBe('Merge task #7: Fix the parser and the lexer…\n\nTasks #7, #203.');
  });

  // A branch that loosens the declaration lands with yours put back (`keep`): a squash then commits after `putBack`, and a
  // goal's `--no-ff` stops at `--no-commit` — both refused by the hook, undone with `reset --merge`, and made once more.
  it.each(['task', 'goal'] as const)('a %s that loosens .briefy.json lands in short with your declaration kept', async (kind) => {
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
    const landed = await landWork(gits, r.repo, rowOf(r, kind), { message: landingMessage(id, 'Fix it.', 'Fixed it\nQuoted acmecode.') });
    if (!landed.ok) throw new Error(landed.error);
    expect([landed.value.why, landed.value.theirs === '', lastMessage(r.repo)]).toEqual(['blocked: names acmecode', false, `${kind === 'goal' ? 'Fix it' : 'Fixed it'}\n\nBriefy-Task: ${id}`]);
    expect([git(r.repo, ['show', 'HEAD:.briefy.json']), existsSync(join(r.repo, 'WORK.md')), git(r.repo, ['status', '--porcelain'])]).toEqual([yours, true, '']);
    expect(git(r.repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ')).toHaveLength(kind === 'goal' ? 3 : 2);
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
    // Two commits on its branch, the work's then a leg's: the landing says the work's, cut, the line whole under it —
    // never the leg's, its report, nor the row's summary.
    git(r.path, ['commit', '-q', '--amend', '-m', quoted]);
    commitMore(r.path);
    const completed = fakeDone(r.store, r.id, { brief: `${quoted}. Keep it short.`, summary: 'landed directly in 9b278316', report: reportJson(['WORK.md'], 'Fixed the parser; the review was wrong') });
    if (!completed.ok) throw completed.error;
    withHook(r.repo, refusing('acmecode'));
    const done = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
    expect(done.ok ? done.value : done.error).toContain(`the repo's commit-msg hook refused the landing message (blocked: names acmecode), so it landed in short — dropped: "${quoted}"`);
    expect(lastMessage(r.repo)).toMatch(new RegExp(`^Fix the parser that the lexer reads from, where…\\n\\nBriefy-Task: ${r.id}$`, 'u'));
  });

  it('/merge of several commits is named for the task and lists them, by its first commit where the hook holds a subject to its form', async () => {
    const landedAs = async (hook?: string): Promise<{ readonly message: string; readonly said: string }> => {
      const r = await readyTask();
      git(r.path, ['commit', '-q', '--amend', '-m', 'test: pin the HTTP API']);
      commitMore(r.path);
      const completed = fakeDone(r.store, r.id, { brief: 'Migrate the HTTP layer to Fastify. Keep the API.', report: reportJson(['WORK.md'], 'Declared the checks') });
      if (!completed.ok) throw completed.error;
      if (hook !== undefined) withHook(r.repo, hook);
      const done = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
      return { message: lastMessage(r.repo).replace(`Briefy-Task: ${r.id}`, 'Briefy-Task: 7'), said: done.ok ? done.value : done.error };
    };
    const listed = '- test: pin the HTTP API\n- more\n\nBriefy-Task: 7';
    expect((await landedAs()).message).toBe(`Migrate the HTTP layer to Fastify\n\n${listed}`);
    const held = await landedAs(`#!/bin/sh\nhead -n 1 "$1" | grep -qE '^(feat|fix|test): ' || { echo 'blocked: no type' >&2; exit 1; }\n`);
    expect(held.message).toBe(`test: pin the HTTP API\n\n${listed}`);
    expect(held.said).toContain('dropped: "Migrate the HTTP layer to Fastify"');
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

// A landing's subject keeps the words of its line as written — an id or a branch in it too — shortened to the hook's 60
// columns, the whole line leading the body where it was cut. Nothing rewrites it into other words: a repo whose hook
// refuses such a subject lands under the short forms tested above.
describe('a landing subject keeps the words as written', () => {
  const LINES = [
    ['g229', "Starting from branch carry/g165 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Start from fix/find-fix-cause-task (task #1853's work), fix all eight standing review findings in one round, and land through review and the merge queue. Recover the evidence."],
    ['g227', "Starting from branch carry/g224 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Make every common action one key or one click, with no typed command, by adding board shortcuts and a global new-task key and extending the existing ^K palette. The owner asked."],
    ['g232', 'Root fix, starting from branch carry/e162-history (one commit b1b14c4 that adds src/evals/e162/history-fixtures/: the old package.json, vitest.config.ts and src/test-home.ts at the parent of 5667522, and vitest.config.ts at the parent of 7f10608): build on that commit, keep it. Why: this repo restarted.'],
    ['g228', "Starting from branch carry/g152 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Implement step 8 of the no-API-key plan: with the repo's switch on, Briefy's chat runs on the user's installed, unmodified AI CLI using its own login, Briefy's existing chat tools over MCP and Briefy's chat rules as instructions, without needing a Briefy-owned model login."],
    ['g235', 'Root fix: a goal\'s "Review gN against its Done when" check runs on the cheapest model of the reviewer\'s route, not the model the owner set for reviews. pinReviewer sorts them.'],
    ['g240', "Root fix, narrow (replaces g233, which the owner stopped as too big on 2026-10-30): a worker's evidence files never reach main. Evidence means new files."],
  ] as const;
  const subjectOf = (message: string): string => message.split('\n')[0] ?? '';

  it.each(LINES)('%s lands under its own first sentence, shortened to the hook\'s width', (id, line) => {
    const subject = subjectOf(landingMessage(id, line, ''));
    expect(subject).not.toBe('');
    expect(Buffer.byteLength(subject)).toBeLessThanOrEqual(60);
    expect(landingMessage(id, line, '')).toContain(`Briefy-Task: ${id}`);
  });

  it('says the work in the words its first sentence uses, ids and branches too, the whole sentence still in the body', () => {
    const [id, line] = LINES[5];
    const message = landingMessage(id, line, '');
    expect(subjectOf(message)).toBe("Root fix, narrow: a worker's evidence files never reach…");
    expect(message).toContain('(replaces g233, which the owner stopped as too big on 2026-10-30)');
    expect(subjectOf(landingMessage(LINES[0][0], LINES[0][1], ''))).toBe('Starting from branch carry/g165, finish this goal: Start…');
    expect(subjectOf(landingMessage(LINES[4][0], LINES[4][1], ''))).toBe('Root fix: a goal\'s "Review gN against its Done when"…');
  });
});
