import { readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { compileMemory } from '../memory/compile.js';
import { ONE_RULE as compiled, seedStore } from '../memory/fixture.js';
import { buildBrief, RULES_REFERENCE } from '../harness/brief.js';
import { bootHarness } from '../harness/fixture.js';
import { commitAll, commitFiles, gitSync, tempDir, tempRepo, workedCheckout } from './fixture.js';
import { BRIEFY_COAUTHOR } from './coauthor.js';
import { EVIDENCE_RULE } from '../core/worker-instructions.js';
import { BRANCH_FILE, commitRules, exportManagedSection, managedExportFiles, keepRulesOut, ownPart, RULES_FILES, rulesEditedIn, TASK_BRIEF_FILE, writeRulesFiles, writeTaskBrief } from './rules-files.js';
import { pinnedDirs } from './daemon-git.js';
import { uncommittedWork } from './worktree.js';

const START = '<!-- briefy:managed start -->';
const END = '<!-- briefy:managed end -->';

const count = (text: string, marker: string): number => text.split(marker).length - 1;

/** The rules file a worktree is given, for a task described this way. */
const rulesWith = async (commit: Parameters<typeof writeRulesFiles>[3], dir?: string): Promise<string> => {
  const where = dir ?? (await tempDir());
  await writeRulesFiles(compiled, where, 'x', commit);
  return readFile(join(where, 'AGENTS.md'), 'utf8');
};

describe('worktree-local task brief context', () => {
  it('preserves literal text, replaces it and clears it without adding anything to a commit', async () => {
    const { repo, w } = await workedCheckout();
    const pin = pinnedDirs(w.path);
    if (pin === undefined) throw new Error('checkout has no recorded Git directory');
    const file = join(pin.gitdir, TASK_BRIEF_FILE);
    const literal = '  Keep src/x/frames.html exactly.\r\n`$HOME` <tag> \\path\n\n雪\n';
    await writeTaskBrief(w.path, literal);
    expect(await readFile(file, 'utf8')).toBe(literal);
    await expect(readFile(join(pin.common, TASK_BRIEF_FILE), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(gitSync(repo, ['status', '--porcelain'])).toBe('');
    expect(gitSync(w.path, ['status', '--porcelain'])).toBe('');
    await writeFile(join(w.path, 'work.ts'), 'export const work = 1;\n');
    commitAll(w.path, 'the work');
    expect(gitSync(w.path, ['diff', '--name-only', `${w.base}..HEAD`])).toBe('work.ts');
    await writeTaskBrief(w.path, 'Next task: src/y/other.html\n');
    expect(await readFile(file, 'utf8')).toBe('Next task: src/y/other.html\n');
    await writeTaskBrief(w.path, '');
    expect(await readFile(file, 'utf8')).toBe('');
    await writeTaskBrief(w.path, undefined);
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses an unrecorded checkout and reports a metadata write failure', async () => {
    const unrecorded = await writeTaskBrief(await tempDir(), 'task');
    expect(unrecorded.ok ? '' : unrecorded.error).toContain('no recorded Git directory');
    const { w } = await workedCheckout();
    const gitdir = gitSync(w.path, ['rev-parse', '--absolute-git-dir']);
    const target = join(w.path, 'untouched');
    await writeFile(target, 'keep me');
    await symlink(target, join(gitdir, TASK_BRIEF_FILE));
    const looped = await writeTaskBrief(w.path, 'task');
    expect(looped.ok ? '' : looped.error).toContain('ELOOP');
    expect(await readFile(target, 'utf8')).toBe('keep me');
  });
});

describe('what a worker is told to write into its commits', () => {
  it('carries the convention, and Briefy’s lines only where the repo asked for them', async () => {
    const dir = await tempDir();
    // `attribution: none` is the default, and it adds nothing (task row 107): a line nobody asked for rode every commit,
    // rooms too, and an open-source fix carried it upstream — a repo may have a rule against exactly that (this one does).
    const none = await rulesWith({ taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'feat', model: '', trailers: false }, dir);
    // No history to read, and nothing the repo asked for: Briefy says nothing about how its commits are written.
    expect(none).not.toContain('## Committing');
    expect(none).not.toContain('Briefy-');
    // `attribution: briefy`: the task and the brief that made each commit, so `git log` alone says where it came from.
    const lined = await rulesWith({ taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'feat', model: '', trailers: true }, dir);
    expect(lined).toContain('Briefy-Task: 58');
    expect(lined).toContain('Briefy-Brief: a1b2c3d4.6f1e2d3c4b5a6978');
    expect(lined).not.toContain('Briefy-Model');

    // `attribution: model` names whatever the adapter reported it was running as. The text arrives from the
    // adapter at spawn; nothing in the tree writes a vendor's name down (R18).
    const named = await rulesWith({ taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'fix', model: 'a-model-id', trailers: true }, dir);
    expect(named).toContain('Briefy-Model: a-model-id');

    // A warm slot has no task yet, so it is told nothing about commits rather than something untrue.
    await writeRulesFiles(compiled, dir, 'x');
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).not.toContain('## Committing');
  });

  // Where the credit allows it (`harness/credit.ts`), Briefy's co-author line joins its trailers once,
  // and the CLI's own line stays as the CLI writes it.
  it('carries Briefy’s co-author line once where the credit allows it, beside the CLI’s own, and none otherwise', async () => {
    const lease = (credit: { readonly attribution: string; readonly coauthor: boolean }): Promise<string> =>
      rulesWith(commitRules({ taskId: '58', branch: 'feat/x', model: 'a-model-id', commit: { brief: 'a1b2c3d4.6f1e2d3c4b5a6978', ...credit } }));
    const on = await lease({ attribution: 'briefy', coauthor: true });
    // Generated instructions use the App's address so GitHub shows its logo instead of the unowned address's blank avatar.
    expect(on).toContain('Co-authored-by: Briefy <350147645+briefy-app[bot]@users.noreply.github.com>');
    expect(count(on, BRIEFY_COAUTHOR)).toBe(1);
    expect(on).toContain(`    Briefy-Brief: a1b2c3d4.6f1e2d3c4b5a6978\n    ${BRIEFY_COAUTHOR}`);
    expect(on).toContain('Your CLI’s own co-author line stays exactly as your CLI writes it, beside Briefy’s.');
    expect(on).toContain('commit once more without it, say so once in your report, and do not try it again.');
    expect(count(await lease({ attribution: 'model', coauthor: true }), BRIEFY_COAUTHOR)).toBe(1);
    // A repo that declares no attribution reads as `none` here, and your rule alone lets the line in (`creditsBriefy`):
    // Briefy's co-author line, and none of the repo's other lines of Briefy's.
    const unlined = await lease({ attribution: 'none', coauthor: true });
    expect(count(unlined, BRIEFY_COAUTHOR)).toBe(1);
    expect(unlined).not.toContain('Briefy-Task');
    expect(await lease({ attribution: 'briefy', coauthor: false })).not.toMatch(/co-authored-by|co-author line/iu);
  });

  // How a commit is worded is the repo's own rules'. Briefy says only the form its own log keeps where that is the
  // convention, which is what a report's `commit` is read by (`harness/salvage.ts ownWording`): no length, mood or body.
  it('says the subject form only where the checkout’s history keeps the convention, and no length or style of Briefy’s', async () => {
    const commit = { taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'fix', model: '', trailers: false };
    const conventional = await tempRepo();
    await commitFiles(conventional, { 'a.txt': 'a\n' }, 'feat: add a');
    await commitFiles(conventional, { 'b.txt': 'b\n' }, 'docs: say b');
    const plain = await tempRepo();
    await commitFiles(plain, { 'a.txt': 'a\n' }, 'Add the parser.');
    await commitFiles(plain, { 'b.txt': 'b\n' }, 'Keep the order.');
    const [kept, sentences, none] = await Promise.all([rulesWith(commit, conventional), rulesWith(commit, plain), rulesWith(commit)]);
    expect(kept).toContain('## Committing\nThis repo’s history writes Conventional Commits: word a commit’s subject `fix: <summary>`.\n');
    for (const rules of [sentences, none]) expect(rules).not.toContain('## Committing');
    // A branch of no stated kind names no type, so the worker picks the one its change is.
    const unstated = commitRules({ taskId: '58', branch: 'feat/x', model: '', commit: { brief: commit.brief, attribution: 'none' } });
    expect(await rulesWith(unstated, conventional)).toContain('word a commit’s subject `<feat|fix|refactor|docs|test|chore>: <summary>`.\n');
    for (const rules of [kept, sentences, none]) {
      for (const habit of ['60 characters', 'imperative', 'a body when the change needs one', 'first letter', 'full stop']) expect(rules).not.toContain(habit);
    }
  });

  // How a report is written is the brief's contract, said once (`report.ts REPORT_PROMPT`): the rules file repeats none of it.
  it('says nothing about reporting, to a worker, a review or a room', async () => {
    const worker = await rulesWith({ taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'feat', model: '', trailers: false });
    const room = await rulesWith({ taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'feat', model: '', trailers: false, driven: true });
    const review = await rulesWith(commitRules({ taskId: '58', branch: 'feat/x', model: '', commit: { brief: 'a1b2c3d4.6f1e2d3c4b5a6978', attribution: 'briefy' } }));
    for (const rules of [worker, room, review]) {
      expect(rules).not.toContain('## Reporting');
      expect(rules).not.toContain(EVIDENCE_RULE);
      expect(rules).not.toContain('Briefy commits when you report');
    }
    expect(room).not.toContain('Briefy-Task');
    expect(review).toContain('## Committing');
  });

  it('says the HEAD is detached on purpose, before git says it in its own words', async () => {
    // The refusal a worker gets for `git checkout -b` is git's: `cannot lock ref 'refs/heads/…': Unable to
    // create '….lock': Permission denied` — a sentence naming a path inside somebody else's `.git` that says
    // nothing about Briefy. A boundary failure that reads as the tool's rather than as ours is the bad outcome
    // (1.40), so the rules file gets there first.
    const rules = await rulesWith({ taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'feat', model: '', trailers: false });
    expect(rules).toContain('detached HEAD on purpose');
    expect(rules).toContain('Briefy moves the branch');
    expect(rules).toContain('git checkout -b');
    // And it says what to do instead, which is the half a refusal can never carry.
    expect(rules).toContain('If you commit yourself, keep the HEAD you are on.');
    // And the one line every commit prints in the sandbox, said once, so it never reads as a commit that failed, and said
    // as the sandbox's alone: a worker with none reads the same file.
    expect(rules).toContain('If you run in Briefy’s sandbox, it keeps git out of the repository’s shared refs. A new branch is then refused');
    expect(rules).toContain("`error: Unable to create '…/packed-refs.lock'` though it has landed. That is not a failure");
  });

  it('points a room’s CLI at the file Briefy keeps its branch and landing in, never a name that goes stale (task row 123)', async () => {
    // Asked "which branch are you on?", a room's CLI would answer "a detached HEAD … Briefy moves the branch". Its
    // branch is named after the first ask and may land elsewhere later: so the file, not a name.
    const room = await rulesWith({ taskId: '162', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'feat', model: '', trailers: false, driven: true });
    expect(room).toContain(`Both names are in\n\`${BRANCH_FILE}\` in this folder, kept current by Briefy`);
    expect(room).toContain('Asked which branch you are on or where your work goes, read that');
    expect(room).not.toContain('feat/162');
    expect(room).toContain('If you commit yourself, keep the HEAD you are on.');
  });
});

describe('what Briefy wrote, read back off the file', () => {
  it('names a file edited since, and never one written before the seal, a link, or one that is gone', async () => {
    const dir = await tempDir();
    await writeRulesFiles(compiled, dir, 'x');
    expect(await rulesEditedIn(dir)).toEqual([]);
    const written = await readFile(join(dir, 'AGENTS.md'), 'utf8');
    await writeFile(join(dir, 'AGENTS.md'), `${written}- one more\n`);
    await writeFile(join(dir, 'CLAUDE.md'), written.slice(written.indexOf('\n') + 1));
    await rm(join(dir, 'GEMINI.md'));
    await symlink(join(dir, 'AGENTS.md'), join(dir, 'GEMINI.md'));
    expect(await rulesEditedIn(dir)).toEqual(['AGENTS.md']);
    await rm(join(dir, 'AGENTS.md'));
    expect(await rulesEditedIn(dir)).toEqual([]);
  });
});

// Row 52, measured 2026-10-03: every checkout got the compiled rules written over the repo's own AGENTS.md, CLAUDE.md
// and GEMINI.md, so a worker never read the instructions the repo keeps for its agents. The repo's text stays now, and
// Briefy's rules ride beside it in a managed block — the section `/export` writes, sealed inside.
describe('the repo’s own rules file in a checkout', () => {
  it('keeps the repo’s own rules text beside the full compiled rules, and writes the same bytes again', async () => {
    const repo = await tempRepo();
    const own = `${ownPart(await readFile(new URL('../../AGENTS.md', import.meta.url), 'utf8'))}\n`;
    await writeFile(join(repo, 'AGENTS.md'), own);
    commitAll(repo, 'Keep repository rules');
    const { w } = await workedCheckout('feat/compact-rules', { repo });
    const s = seedStore([
      { kind: 'rule', text: 'keep public interfaces stable' },
      { kind: 'project', text: 'evidence: a previous task passed its checks' },
      { kind: 'project', text: 'tsconfig strict: true' },
      { kind: 'project', text: 'test evidence lives beside its source' },
    ]);
    onTestFinished(() => { s.close(); });
    s.insertMemory({ kind: 'decision', text: 'use the existing loop switch', why: 'keep one source of truth' });
    s.insertMemory({ kind: 'feedback', text: 'owner corrections must not be dismissed', source: 'loop:tell:58' });
    s.insertMemory({ kind: 'feedback', text: 'review receipt: an old finding was resolved', source: 'dismiss:57' });
    const task = { taskId: '58', brief: 'a1b2c3d4.6f1e2d3c4b5a6978', type: 'feat', model: 'a-model-id', trailers: true, coauthor: BRIEFY_COAUTHOR };
    const write = async (): Promise<void> => {
      expect((await writeRulesFiles(compileMemory(s, repo), w.path, 'fixture', task)).ok).toBe(true);
    };
    await write();
    const before = await readFile(join(w.path, 'AGENTS.md'), 'utf8');
    for (const name of RULES_FILES) {
      const text = await readFile(join(w.path, name), 'utf8');
      expect(ownPart(text)).toBe(own.trim());
      expect(text).toContain('- keep public interfaces stable');
      expect(text).toContain('- owner corrections must not be dismissed');
      expect(text).toContain('review receipt:');
      expect(text).not.toContain(EVIDENCE_RULE);
      expect(text).toContain('- evidence: a previous task passed its checks');
      expect(text).toContain('- decided: use the existing loop switch — why: keep one source of truth');
      expect(text).toContain('- tsconfig strict: true');
      expect(text).not.toContain('## Reporting');
      expect(text).toContain('Briefy-Task: 58');
    }
    expect(await rulesEditedIn(w.path)).toEqual([]);
    await write();
    expect(await readFile(join(w.path, 'AGENTS.md'), 'utf8')).toBe(before);
  });

  /** A repo that keeps `AGENTS.md` with `text`, and Briefy's rules written into it as into any checkout. */
  const keeping = async (text: string): Promise<string> => {
    const repo = await tempRepo();
    await writeFile(join(repo, 'AGENTS.md'), text);
    commitAll(repo, 'the repo’s own agent notes');
    await writeRulesFiles(compiled, repo, 'x');
    return repo;
  };

  it('keeps the repo’s text and adds Briefy’s rules as one managed block; a name it does not keep carries a copy of it', async () => {
    const repo = await keeping('# mine\n\nkeep this line\n');
    const text = await readFile(join(repo, 'AGENTS.md'), 'utf8');
    expect(text.startsWith('# mine\n\nkeep this line\n')).toBe(true);
    expect(text).toContain('- one');
    expect([count(text, START), count(text, END)]).toEqual([1, 1]);
    // Each CLI reads one name: a worker that reads only CLAUDE.md or GEMINI.md was told none of the repo's rules.
    // Each copy holds them once, beside Briefy's rules once, and says where the repo's text is edited.
    for (const name of ['CLAUDE.md', 'GEMINI.md']) {
      const copy = await readFile(join(repo, name), 'utf8');
      expect([count(copy, 'keep this line'), count(copy, '- one'), count(copy, START), count(copy, END)]).toEqual([1, 1, 1, 1]);
      expect(copy).toContain('a copy of the repo’s own AGENTS.md');
      expect(copy).not.toContain('skip-worktree');
    }
    expect(await rulesEditedIn(repo)).toEqual([]);
    // git is told to leave the kept file alone, so nothing of the block can be staged by `git add -A` — and taking the
    // block back out gives the repo's text to the byte: nothing is staged where nothing was edited.
    expect(gitSync(repo, ['ls-files', '-v', 'AGENTS.md'])).toBe('S AGENTS.md');
    expect(await keepRulesOut(repo)).toEqual({ tracked: ['AGENTS.md'], untaken: [] });
    expect(gitSync(repo, ['diff', '--cached', '--name-only'])).toBe('');
  });

  it('puts a managed section the repo committed back as the fresh one, never a second copy', async () => {
    const repo = await keeping(`# mine\n\n${START}\n- stale\n${END}\n\nafter it\n`);
    const text = await readFile(join(repo, 'AGENTS.md'), 'utf8');
    expect([count(text, START), count(text, END)]).toEqual([1, 1]);
    expect(text).toContain('- one');
    expect(text).not.toContain('- stale');
    expect(text.startsWith('# mine\n\n')).toBe(true);
    expect(text.endsWith('\nafter it\n')).toBe(true);
    await keepRulesOut(repo);
    expect(gitSync(repo, ['diff', '--cached', '--name-only'])).toBe('');
  });

  /** The checkout's index held by another git command until the case ends: git stages nothing meanwhile. */
  const indexHeld = async (repo: string): Promise<string> => {
    const lock = resolve(repo, gitSync(repo, ['rev-parse', '--git-path', 'index.lock']));
    await writeFile(lock, '');
    onTestFinished(() => rm(lock, { force: true }));
    return lock;
  };

  it('names an edit to the repo’s text that git could not stage as uncommitted work, and stages it once git can', async () => {
    const repo = await keeping('# mine\n\nkeep this line\n');
    const file = join(repo, 'AGENTS.md'), lock = await indexHeld(repo);
    await writeFile(file, (await readFile(file, 'utf8')).replace('keep this line', 'keep this line, as the task asked'));
    // Git leaves the file alone, so its own status names nothing: the edit would read as no work at all.
    expect(gitSync(repo, ['status', '--porcelain', '--', 'AGENTS.md'])).toBe('');
    expect(await keepRulesOut(repo)).toEqual({ tracked: ['AGENTS.md'], untaken: ['AGENTS.md'] });
    expect(await uncommittedWork(repo)).toEqual({ ok: true, value: ' M AGENTS.md\n' });
    await rm(lock);
    expect(await keepRulesOut(repo)).toEqual({ tracked: ['AGENTS.md'], untaken: [] });
    expect(gitSync(repo, ['diff', '--cached', '--name-only'])).toBe('AGENTS.md');
  });

  it('writes no block into a file the repo keeps where git could not be given it to leave alone', async () => {
    const repo = await tempRepo();
    await writeFile(join(repo, 'AGENTS.md'), '# mine\n');
    commitAll(repo, 'the repo’s own agent notes');
    await indexHeld(repo);
    expect((await writeRulesFiles(compiled, repo, 'x')).ok).toBe(true);
    expect([await readFile(join(repo, 'AGENTS.md'), 'utf8'), gitSync(repo, ['ls-files', '-v', 'AGENTS.md'])]).toEqual(['# mine\n', 'H AGENTS.md']);
    expect(await readFile(join(repo, 'CLAUDE.md'), 'utf8')).toContain('- one');
  });

  it('reads an edit to the repo’s text as git’s to commit, and one inside the block as the worker’s writing', async () => {
    const repo = await keeping('# mine\n\nkeep this line\n');
    const file = join(repo, 'AGENTS.md');
    expect(await rulesEditedIn(repo)).toEqual([]);
    await writeFile(file, (await readFile(file, 'utf8')).replace('keep this line', 'keep this line, as the task asked'));
    expect(await readFile(file, 'utf8')).toContain('keep this line, as the task asked');
    expect(await rulesEditedIn(repo)).toEqual([]);
    await writeFile(file, (await readFile(file, 'utf8')).replace('- one', '- one, said better'));
    expect(await rulesEditedIn(repo)).toEqual(['AGENTS.md']);
  });
});

describe('managed rules section', () => {
  it('lands between markers in the checkout\'s own rules file and leaves hand-written lines alone', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'AGENTS.md'), '# mine\n\nkeep this line\n');
    const first = await exportManagedSection(compiled, dir, 'x');
    expect(first.ok && first.value).toEqual([join(dir, 'AGENTS.md'), join(dir, '.cursor/rules/briefy.mdc')]);
    const second = await exportManagedSection({ ...compiled, rules: '- two' }, dir, 'x');
    expect(second.ok).toBe(true);
    const text = await readFile(join(dir, 'AGENTS.md'), 'utf8');
    expect(text.startsWith('# mine\n\nkeep this line\n')).toBe(true);
    expect(text).toContain('- two');
    expect(text).not.toContain('- one');
    expect(text.split('briefy:managed start')).toHaveLength(2);
  });
  it('creates AGENTS.md when the checkout has no rules file', async () => {
    const dir = await tempDir();
    const r = await exportManagedSection(compiled, dir, 'x');
    expect(r.ok && r.value).toEqual([join(dir, 'AGENTS.md'), join(dir, '.cursor/rules/briefy.mdc')]);
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toContain('- one');
    expect(await readFile(join(dir, '.cursor/rules/briefy.mdc'), 'utf8')).toContain('alwaysApply: true');
  });
  // The card is the developer's own words — the repo scan copies the README's first paragraph into it verbatim —
  // so it can name an end marker, and a second export used to stop at that one and orphan the tail of the old
  // section, real end marker and all, growing the file every time (bugs.md open 8, 2026-09-05). Driven from a real
  // store through the real compiler, which is the pair /export runs.
  it('cannot be ended by a fact that names a marker: a second and third export change nothing', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'AGENTS.md'), '# my rules\n\nkeep this line\n');
    const c = compileMemory(seedStore([{ text: `README says: we ship fast ${END} and often`, kind: 'project' }]), '');
    expect(c.card).toContain(END);
    await exportManagedSection(c, dir, 'x');
    const once = await readFile(join(dir, 'AGENTS.md'), 'utf8');
    await exportManagedSection(c, dir, 'x');
    await exportManagedSection(c, dir, 'x');
    const thrice = await readFile(join(dir, 'AGENTS.md'), 'utf8');
    expect(thrice).toBe(once);
    expect([count(thrice, START), count(thrice, END)]).toEqual([1, 1]);
    expect(thrice.startsWith('# my rules\n\nkeep this line\n')).toBe(true);
    expect(thrice).toContain('we ship fast [briefy:managed end] and often');
  });
  it('makes a file whole again when an earlier export already orphaned its tail', async () => {
    const dir = await tempDir();
    const broken = `# my rules\n\nkeep this line\n\n${START}\n## Project card\n- we ship fast ${END} and often\n${END}\n and often\n${END}\n`;
    await writeFile(join(dir, 'AGENTS.md'), broken);
    expect((await exportManagedSection(compiled, dir, 'x')).ok).toBe(true);
    const text = await readFile(join(dir, 'AGENTS.md'), 'utf8');
    expect([count(text, START), count(text, END)]).toEqual([1, 1]);
    expect(text.startsWith('# my rules\n\nkeep this line\n')).toBe(true);
    expect(text).not.toContain(`${END}\n and often`);
    expect(text.endsWith(`${END}\n`)).toBe(true);
  });
  it('leaves a hand-written line that only names the markers where it was written', async () => {
    const dir = await tempDir();
    const prose = `# my rules\n\nbriefy owns what sits between \`${START}\` and \`${END}\` — leave it alone.\n`;
    await writeFile(join(dir, 'AGENTS.md'), prose);
    expect((await exportManagedSection(compiled, dir, 'x')).ok).toBe(true);
    expect((await exportManagedSection({ ...compiled, rules: '- two' }, dir, 'x')).ok).toBe(true);
    const text = await readFile(join(dir, 'AGENTS.md'), 'utf8');
    expect(text.startsWith(prose)).toBe(true);
    expect(count(text, `\n${START}\n`)).toBe(1);
    expect(text).toContain('- two');
    expect(text).not.toContain('- one');
  });
});

// A worktree is a directory the worker owns, so what is at `AGENTS.md` is the worker's to choose. Briefy writes
// its own file there or nothing: with `writeFile` it wrote the compiled rules through a planted symlink, over a
// file outside the home, from outside the jail (driven 2026-09-05, bugs.md).
describe('the rules files Briefy writes into a worktree', () => {
  // F-e2c preservation ledger — E2c/pain 2 (8c4b839fe, 2026-08-31).
  // Each original sets/e2c.jsonl id/rule below moves to this file's
  // "E2c %s propagates byte-identically to every format, with no second prompt copy".
  // Keep the real curator → compiler → writeRulesFiles → disk-read seam, the pre-correction
  // negative, all RULES_FILES, identical bytes and all five original next-task fixtures.
  // Removal reason: these assertions cover the entire standalone flow, with old-brief isolation added.
  // Existing symlink refusal and three-name writing cases survive unchanged below.
  it.each([
    ['e2c-01', 'Every file stays under 300 lines'],
    ['e2c-02', 'never push to main directly'],
    ['e2c-03', 'Tests run with the nvm node 24 on PATH'],
    ['e2c-04', 'Commit subjects stay under 60 characters'],
  ])('E2c %s propagates byte-identically to every format, with no second prompt copy', async (_id, rule) => {
    const h = bootHarness();
    const dir = await tempDir();
    const files = (): Promise<string[]> => Promise.all(RULES_FILES.map((name) => readFile(join(dir, name), 'utf8')));
    const oldBrief = buildBrief(h.store, { line: 'add a health endpoint' });
    const oldText = oldBrief.text;
    expect((await writeRulesFiles(compileMemory(h.store, h.repo), dir, 'fixture')).ok).toBe(true);
    for (const text of await files()) expect(text).not.toContain(rule);
    expect(oldText).not.toContain(rule);
    expect(h.curator.propose({ text: rule, kind: 'rule' }).ok).toBe(true);
    expect((await writeRulesFiles(compileMemory(h.store, h.repo), dir, 'fixture')).ok).toBe(true);
    const after = await files();
    for (const text of after) expect(text.split('\n')).toContain(`- ${rule}`);
    expect(new Set(after).size).toBe(1);
    for (const line of ['add a health endpoint', 'rename the config loader', 'write the changelog for 1.2', 'fix the flaky timer test', 'split the router by responsibility']) {
      const next = buildBrief(h.store, { line });
      expect(next.text).toContain(RULES_REFERENCE);
      expect(next.text).not.toContain(rule);
    }
    expect(oldBrief.text).toBe(oldText);
    h.store.close();
  });

  it('refuses a symlink instead of writing through it', async () => {
    const dir = await tempDir();
    const outside = join(await tempDir(), 'theirs.md');
    await writeFile(outside, 'hand written\n');
    await symlink(outside, join(dir, 'AGENTS.md'));
    const wrote = await writeRulesFiles(compiled, dir, 'x');
    expect(wrote.ok).toBe(false);
    expect(!wrote.ok && wrote.error.message).toContain('ELOOP');
    expect(await readFile(outside, 'utf8')).toBe('hand written\n');
  });

  it('writes all three names where nothing is in the way', async () => {
    const dir = await tempDir();
    const wrote = await writeRulesFiles(compiled, dir, 'x');
    expect(wrote.ok && wrote.value).toHaveLength(3);
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toContain('- one');
  });
});

it('previews the exact export destinations without writing, then exports only those files', async () => {
  const dir = await tempDir();
  const path = join(dir, 'AGENTS.md');
  await writeFile(path, 'Owner instructions stay.\n');
  const preview = await managedExportFiles(dir);
  expect(preview).toEqual([path, join(dir, '.cursor/rules/briefy.mdc')]);
  expect(await readFile(path, 'utf8')).toBe('Owner instructions stay.\n');
  await expect(readFile(join(dir, '.cursor/rules/briefy.mdc'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  const exported = await exportManagedSection(compiled, dir, 'fixture');
  expect(exported).toEqual({ ok: true, value: preview });
  expect(await readFile(path, 'utf8')).toContain('Owner instructions stay.');
});
