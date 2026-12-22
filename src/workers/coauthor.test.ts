import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { branchOf, uniqueBranch } from '../core/branch.js';
import { BRIEFY_COAUTHOR, carriedOf, coauthorLine } from './coauthor.js';
import { commitFiles, gitIn, tempDir, tempRepo } from './fixture.js';
import { insideJail } from './jail-fixture.js';

const BOT = 'briefy[bot] <123456+briefy[bot]@users.noreply.github.com>';
const BOT_LINE = `Co-authored-by: ${BOT}`;
const DEFAULT_LINES = [
  'Co-authored-by: Briefy <briefy@briefy.sh>',
  'Co-authored-by: Briefy <350147645+briefy-app[bot]@users.noreply.github.com>',
] as const;

describe('the co-author line for an identity', () => {
  it('carries Briefy’s own and a GitHub App’s bot address alike', () => {
    // The App's address replaces the unowned address so GitHub can show Briefy's logo; explicit legacy identities stay valid.
    expect(coauthorLine('Briefy <350147645+briefy-app[bot]@users.noreply.github.com>')).toEqual({ ok: true, value: BRIEFY_COAUTHOR });
    expect(coauthorLine('Briefy <briefy@briefy.sh>')).toEqual({ ok: true, value: DEFAULT_LINES[0] });
    expect(coauthorLine(BOT)).toEqual({ ok: true, value: BOT_LINE });
  });

  it.each(['', 'Briefy', '<briefy@briefy.sh>', 'Briefy <briefy.sh>', ' Briefy <briefy@briefy.sh>', 'Briefy <a@b>\nSigned-off-by: x <x@y>'])('refuses %j, saying why', (identity) => {
    expect(coauthorLine(identity)).toEqual({ ok: false, error: `.briefy.json identity ${JSON.stringify(identity)} is not one a co-author line can carry — write it as Name <address>` });
  });
});

describe('what a squash keeps of three commits’ trailers', () => {
  it('every distinct co-author once however each spells it, the task trace once, and no other trailer', () => {
    const log = [
      ['Briefy-Task: 7', 'Briefy-Brief: abc.def', 'Co-authored-by: Codex <noreply@openai.com>', BRIEFY_COAUTHOR],
      ['Briefy-Task: 7', 'Co-Authored-By: Codex <NoReply@openai.com>', 'Co-Authored-By: Ada Lovelace <ada@example.com>'],
      ['Briefy-Task: 7', 'co-authored-by: Ada Lovelace <ada@example.com>', 'Signed-off-by: Ada Lovelace <ada@example.com>'],
    ].map((c) => c.join('\n')).join('\n\n');
    expect(carriedOf(log)).toEqual(['Briefy-Task: 7', 'Co-authored-by: Codex <noreply@openai.com>', BRIEFY_COAUTHOR, 'Co-Authored-By: Ada Lovelace <ada@example.com>']);
    expect(carriedOf('')).toEqual([]);
  });
});

/** This repo's own commit-msg hook, run on `message` in a fresh repo whose committed `.briefy.json` names `identity`
 *  (none where `undefined`) and whose staged one names `staged`: its exit code and what it said. */
const hooked = async (message: string, identity?: string, staged?: string): Promise<{ readonly code: number | null; readonly said: string }> => {
  const repo = await tempRepo();
  naming(repo, identity, { commit: true });
  naming(repo, staged, { commit: false });
  writeFileSync(join(repo, 'MSG'), message);
  return ran(spawnSync('sh', [join(process.cwd(), '.githooks', 'commit-msg'), join(repo, 'MSG')], { cwd: repo, encoding: 'utf8' }));
};

/** `.briefy.json` naming `identity` (nothing where `undefined`), staged, and committed where `commit`. */
const naming = (repo: string, identity: string | undefined, o: { readonly commit: boolean }): void => {
  if (identity === undefined) return;
  writeFileSync(join(repo, '.briefy.json'), `${JSON.stringify({ checks: [], identity })}\n`);
  gitIn(repo, ['add', '.briefy.json']);
  if (o.commit) gitIn(repo, ['commit', '-q', '-m', 'declare']);
};

/** A hook's exit code and what it said. */
const ran = (run: ReturnType<typeof spawnSync>): { readonly code: number | null; readonly said: string } => ({ code: run.status, said: String(run.stderr) });

/** Run this repo's pre-push hook for an existing remote branch at `base`. */
const pushHook = (repo: string, tip: string, base: string): { readonly code: number | null; readonly said: string } =>
  ran(spawnSync('sh', [join(process.cwd(), '.githooks', 'pre-push'), 'origin', 'url'], { cwd: repo, encoding: 'utf8', input: `refs/heads/feat/x ${tip} refs/heads/feat/x ${base}\n` }));

/** This repo's own pre-push hook, pushing branch `feat/x` of a fresh repo whose HEAD (`main`) names `identity` and whose
 *  pushed branch names `pushed` — a commit of its own before one carrying `message`. */
const pushed = async (message: string, o: { readonly identity?: string; readonly pushed?: string } = {}): Promise<{ readonly code: number | null; readonly said: string }> => {
  const repo = await tempRepo();
  naming(repo, o.identity, { commit: true });
  const base = gitIn(repo, ['rev-parse', 'HEAD']);
  gitIn(repo, ['checkout', '-qb', 'feat/x']);
  naming(repo, o.pushed, { commit: true });
  writeFileSync(join(repo, 'work.txt'), 'work\n');
  gitIn(repo, ['add', 'work.txt']);
  gitIn(repo, ['commit', '-q', '-m', message]);
  const tip = gitIn(repo, ['rev-parse', 'HEAD']);
  gitIn(repo, ['checkout', '-q', 'main']);
  return pushHook(repo, tip, base);
};

/** A message every other rule of the hook passes: a short subject, a body citing a rule and a milestone. */
const cited = (...trailers: readonly string[]): string => `Fix the parser\n\nCites R19 for M11.\n\n${trailers.join('\n')}\n`;

/** The lines R19 refuses beside Briefy's own, at commit and at push alike. */
const OTHER_LINES = [
  ['another co-author', 'Co-authored-by: Ada Lovelace <ada@example.com>'],
  ['a sign-off', 'Signed-off-by: Ada Lovelace <ada@example.com>'],
  ['Briefy’s line spelled otherwise', BRIEFY_COAUTHOR.toUpperCase()],
] as const;

describe.skipIf(insideJail())('this repo’s commit-msg hook on co-author lines (R19)', () => {
  it('accepts legacy and App trailers together when existing work carries both', async () => {
    expect(await hooked(cited(...DEFAULT_LINES))).toEqual({ code: 0, said: '' });
    expect(await pushed(cited(...DEFAULT_LINES))).toEqual({ code: 0, said: '' });
  });

  it.each(DEFAULT_LINES)('lets %s through where .briefy.json names no usable identity', async (line) => {
    for (const identity of [undefined, '', 'Briefy']) {
      expect(await hooked(cited(line), identity)).toEqual({ code: 0, said: '' });
    }
  });

  it.each(DEFAULT_LINES)('lets the configured identity’s line through, and refuses %s in its place', async (line) => {
    expect(await hooked(cited(BOT_LINE), BOT)).toEqual({ code: 0, said: '' });
    const run = await hooked(cited(line), BOT);
    expect([run.code, run.said.startsWith('blocked (R19)')]).toEqual([1, true]);
  });

  it.each(DEFAULT_LINES)('reads the identity HEAD names for %s, never one the commit it judges stages', async (line) => {
    const run = await hooked(cited(BOT_LINE), undefined, BOT);
    expect([run.code, run.said.startsWith('blocked (R19)')]).toEqual([1, true]);
    expect(await hooked(cited(line), undefined, BOT)).toEqual({ code: 0, said: '' });
  });

  it.each(OTHER_LINES)('refuses %s, beside Briefy’s line or alone', async (_, line) => {
    for (const message of [cited(line), cited(BRIEFY_COAUTHOR, line)]) {
      const run = await hooked(message);
      expect([run.code, run.said.startsWith('blocked (R19)')]).toEqual([1, true]);
    }
  });

  it('accepts an ordinary message without historical rule or milestone codes', async () => {
    expect(await hooked(`Fix the parser\n\nPreserve the input when parsing fails.\n\n${BRIEFY_COAUTHOR}\n`)).toEqual({ code: 0, said: '' });
  });

  it('still holds Briefy’s line to the subject length limit', async () => {
    const run = await hooked(`${'Too long '.repeat(8)}\n\n${BRIEFY_COAUTHOR}\n`);
    expect([run.code, run.said.startsWith('blocked (R20)')]).toEqual([1, true]);
  });
});

// Goal g241 (2026-10-30): main took "Starting from branch carry/g165 (this goal's work so…" as a subject, against the
// owner's 2026-10-29 ruling ("the commits, PRs etc should look meaningfull instead of just g123"), and nothing refused it.
describe.skipIf(insideJail())('this repo’s commit-msg hook on a subject that names its work by a handle (R20)', () => {
  const subjected = (subject: string): Promise<{ readonly code: number | null; readonly said: string }> => hooked(`${subject}\n\nCites R20 for M11.\n\nBriefy-Task: g165\n`);

  it.each([
    "Starting from branch carry/g165 (this goal's work so…",
    'Review gN against its Done when',
    'Fix the parser for #12',
    'Land task 7 on its goal',
    'Merge goal g187 into main',
    'Keep #N out of the board',
    'Bring feat/user-never-sees-word-3 up to date',
  ])('refuses %s', async (subject) => {
    const run = await subjected(subject);
    expect([run.code, run.said.startsWith('blocked (R20): the subject names a goal or task id')]).toEqual([1, true]);
  });

  it('passes a subject in words, its trailer keeping the id', async () => {
    expect(await subjected('Ceiling hand-over retries capacity and pauses on exhaustion')).toEqual({ code: 0, said: '' });
    expect(await subjected('Update img12 and v2/g1 paths in the C# parser')).toEqual({ code: 0, said: '' });
  });
});

// S123: once commit-msg let Briefy's own line through, `git push origin main` was refused on the commits it had passed
// (24a382dc, 3a0111e4, 2da230e6, 90cda108) by pre-push's blanket check on the trailer's word.
describe.skipIf(insideJail())('this repo’s pre-push hook on pushed messages (R18, R19)', () => {
  it.each(DEFAULT_LINES)('lets through %s exactly as commit-msg does, the identity HEAD names', async (line) => {
    for (const identity of [undefined, '', 'Briefy']) {
      expect(await pushed(cited(line), identity === undefined ? {} : { identity })).toEqual({ code: 0, said: '' });
    }
    expect(await pushed(cited(BOT_LINE), { identity: BOT })).toEqual({ code: 0, said: '' });
    const run = await pushed(cited(line), { identity: BOT });
    expect([run.code, run.said]).toEqual([1, expect.stringMatching(/^blocked \(R18\/R19\)[\s\S]*blocked \(R19\)/u)]);
  });

  it.each(DEFAULT_LINES)('reads the identity for %s from HEAD, never from the commits being pushed', async (line) => {
    const run = await pushed(cited(BOT_LINE), { pushed: BOT });
    expect([run.code, run.said]).toEqual([1, expect.stringMatching(/^blocked \(R18\/R19\)[\s\S]*blocked \(R19\)/u)]);
    expect(await pushed(cited(line), { pushed: BOT })).toEqual({ code: 0, said: '' });
  });

  it.each([
    ...OTHER_LINES.map(([what, line]) => [what, line, 'R19']),
    ['a vendor’s line', 'Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>', 'R18'],
    ['a vendor’s footer', '🤖 Generated with a vendor’s tool', 'R18'],
    // The review of task #328: commit-msg read a message as git's editor leaves it, its `#` lines gone, but a commit made
    // with `-m` keeps them.
    ['a vendor’s name on a # line', '# Written by Claude', 'R18'],
  ])('refuses %s, beside Briefy’s line or alone', async (_, line, rule) => {
    for (const message of [cited(line), cited(BRIEFY_COAUTHOR, line)]) {
      const run = await pushed(message);
      expect([run.code, run.said]).toEqual([1, expect.stringContaining(`Fix the parser blocked (${rule})`)]);
    }
  });

  it('checks an existing branch’s own commits and files after merging remote main', async () => {
    const repo = await tempRepo();
    const base = gitIn(repo, ['rev-parse', 'HEAD']);
    gitIn(repo, ['update-ref', 'refs/remotes/origin/feat/x', base]);
    await commitFiles(repo, { '.notes/upstream.txt': 'upstream\n' }, 'Claude plan chat off by default');
    const main = gitIn(repo, ['rev-parse', 'HEAD']);
    gitIn(repo, ['update-ref', 'refs/remotes/origin/main', main]);
    gitIn(repo, ['checkout', '-q', '--detach', base]);
    await commitFiles(repo, { 'work.txt': 'work\n' }, cited(BRIEFY_COAUTHOR));
    gitIn(repo, ['merge', '--no-ff', '-q', '-m', cited(BRIEFY_COAUTHOR), main]);
    const push = (): { readonly code: number | null; readonly said: string } => pushHook(repo, gitIn(repo, ['rev-parse', 'HEAD']), base);
    expect(push()).toEqual({ code: 0, said: '' });
    // Even a private file deleted before the push belongs to this branch's changed files.
    await commitFiles(repo, { '.notes/local.txt': 'local\n' }, cited(BRIEFY_COAUTHOR));
    gitIn(repo, ['rm', '-q', '.notes/local.txt']);
    gitIn(repo, ['commit', '-q', '-m', cited(BRIEFY_COAUTHOR)]);
    expect(push()).toEqual({ code: 1, said: 'blocked (R18): private paths in pushed commits\n.notes/local.txt\n' });
    gitIn(repo, ['commit', '-q', '--allow-empty', '-m', 'Claude in branch-owned work']);
    const refused = push();
    expect(refused.code).toBe(1);
    expect(refused.said).toContain('Claude in branch-owned work blocked (R18): commit message mentions the vendor tool');
    expect(refused.said).not.toContain('Claude plan chat off by default');
  });

  // 2026-10-28: a push that created a remote branch walked every commit back to the root — 1,817 matching on main, a
  // commit-msg run each, about 25 minutes a push — and 32 at once stalled the queue's own push of queue/g164. Its
  // private-paths check diffed the working tree, so a branch pushed from its own checkout was not checked at all.
  it('holds a branch the push creates to the commits origin lacks: their messages and their files alone', async () => {
    const [repo, origin, hooks] = await Promise.all([tempRepo(), tempDir(), tempDir()]);
    gitIn(origin, ['init', '-q', '--bare']);
    gitIn(repo, ['remote', 'add', 'origin', origin]);
    for (const n of ['1', '2', '3']) gitIn(repo, ['commit', '-q', '--allow-empty', '-m', `Old work ${n}\n\n${BRIEFY_COAUTHOR}`]);
    gitIn(repo, ['push', '-q', '--no-verify', 'origin', 'main']);
    gitIn(repo, ['checkout', '-qb', 'feat/parser-fix']);
    mkdirSync(join(repo, '.notes'));
    writeFileSync(join(repo, '.notes', 'plan.txt'), 'plan\n');
    gitIn(repo, ['add', '.notes']);
    gitIn(repo, ['commit', '-q', '-m', cited(BRIEFY_COAUTHOR)]);
    // The cases above hold commit-msg itself; here a stand-in beside the hook writes down each message it is run on.
    const runs = join(hooks, 'runs');
    copyFileSync(join(process.cwd(), '.githooks', 'pre-push'), join(hooks, 'pre-push'));
    writeFileSync(join(hooks, 'commit-msg'), `#!/bin/sh\nhead -n 1 "$1" >> '${runs}'\n`);
    const tip = gitIn(repo, ['rev-parse', 'HEAD']);
    const run = ran(spawnSync('sh', [join(hooks, 'pre-push'), 'origin', origin], { cwd: repo, encoding: 'utf8', input: `refs/heads/feat/parser-fix ${tip} refs/heads/feat/parser-fix ${'0'.repeat(40)}\n` }));
    expect({ ...run, runs: readFileSync(runs, 'utf8') }).toEqual({ code: 1, said: 'blocked (R18): private paths in pushed commits\n.notes/plan.txt\n', runs: 'Fix the parser\n' });
  });
});

/** This repo's pre-push hook making the new remote branch `name` from a fresh repo's one commit. */
const newBranch = async (name: string): Promise<{ readonly code: number | null; readonly said: string }> => {
  const repo = await tempRepo();
  const tip = gitIn(repo, ['rev-parse', 'HEAD']);
  const zero = '0'.repeat(40);
  return ran(spawnSync('sh', [join(process.cwd(), '.githooks', 'pre-push'), 'origin', 'url'], { cwd: repo, encoding: 'utf8', input: `refs/heads/main ${tip} refs/heads/${name} ${zero}\n` }));
};

describe.skipIf(insideJail())('this repo’s pre-push hook on a new branch’s name', () => {
  it.each(['fix/review-sees-red', 'refactor/one-path', 'test/order', 'fix/parser', 'fix/e9-eval', 'feat/add-x-2', 'cut/one-review-path', 'docs/install-on-linux', 'feat/a-b-c-d-e-f-2', 'release/0.4.0', 'main', 'queue/task-7', 'briefy/slot-1'])('lets %s through', async (name) => {
    expect(await newBranch(name)).toEqual({ code: 0, said: '' });
  });

  it.each(['open-findings', 'integrate/audit-15', 'worktree-agent-aa73dec2', 'fix/Review-sees-red', 'fix/under_score', 'fix/-lead', 'fix/a-b-c-d-e-f-g-h', 'wip/try-this-out', 'feat/', 'release/next'])('refuses %s, saying how to name it', async (name) => {
    expect(await newBranch(name)).toEqual({ code: 1, said: `blocked: branch ${name}: name it type/what-it-does (feat, fix, refactor, docs, test, chore or cut, then 1 to 6 lowercase words joined by hyphens), or release/<version>\n` });
  });

  it('lets through every name Briefy cuts for its own task branches, a clash’s -2 included', async () => {
    const cut = [
      branchOf({ mode: 'implement', line: 'fix: login redirect' }),
      branchOf({ mode: 'implement', line: 'refactor(pool): one path' }),
      branchOf({ mode: 'implement', line: 'test: order' }),
      branchOf({ mode: 'implement', line: 'Build the 404 page with status tabs' }),
      branchOf({ mode: 'review', line: 'Look at why e9 fails' }),
      uniqueBranch(branchOf({ mode: 'implement', line: 'Add dark mode' }), ['feat/add-dark-mode']),
    ];
    expect(cut).toEqual(['fix/login-redirect', 'refactor/pool-one-path', 'test/order', 'feat/build-404-page', 'chore/look-why-e9-fails', 'feat/add-dark-mode-2']);
    for (const name of cut) expect(await newBranch(name)).toEqual({ code: 0, said: '' });
  });

  it('still takes a push to a branch that already exists under an older name', async () => {
    const repo = await tempRepo();
    const tip = gitIn(repo, ['rev-parse', 'HEAD']);
    const run = ran(spawnSync('sh', [join(process.cwd(), '.githooks', 'pre-push'), 'origin', 'url'], { cwd: repo, encoding: 'utf8', input: `refs/heads/main ${tip} refs/heads/sec-fixes ${tip}\n` }));
    expect(run).toEqual({ code: 0, said: '' });
  });
});
