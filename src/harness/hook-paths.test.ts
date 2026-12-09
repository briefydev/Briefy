// Which paths of a branch reach the hooks the developer's checkout runs — read on a real repo, against the branch's
// fork point, because that is the change a merge would carry in.
import { describe, expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { commitAll, gitIn, tempRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { checkEvidence, hookPathsIn, type EvidenceDiff } from './hook-paths.js';
import { git } from './results.js';
import { err } from '../core/result.js';
import { TASK_BRIEF_FILE } from '../workers/rules-files.js';

const write = (repo: string, files: Readonly<Record<string, string>>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
};

/** A repo whose branch `work` changed `files` on top of `base`; the checkout is back on main. */
const branched = async (base: Readonly<Record<string, string>>, files: Readonly<Record<string, string>>): Promise<string> => {
  const repo = await tempRepo();
  write(repo, base);
  commitAll(repo, 'base');
  gitIn(repo, ['checkout', '-q', '-b', 'work']);
  write(repo, files);
  commitAll(repo, 'work');
  gitIn(repo, ['checkout', '-q', 'main']);
  return repo;
};

const pkg = (scripts: Readonly<Record<string, string>>, extra: object = {}): string => JSON.stringify({ name: 'x', scripts, ...extra });

describe('hookPathsIn', () => {
  it('names the hook folders, the hook managers’ files and the hooks folder this checkout configured', async () => {
    const repo = await branched({ 'README.md': 'x' }, { '.husky/pre-commit': 'x', '.githooks/pre-push': 'x', 'tools/hooks/post-merge': 'x', 'lefthook.yml': 'x', '.pre-commit-config.yaml': 'x', '.simple-git-hooks.json': '{}', 'src/a.ts': 'x', 'docs/.husky.md': 'x' });
    gitIn(repo, ['config', 'core.hooksPath', 'tools/hooks']);
    expect([...(await hookPathsIn(git, repo, 'work'))].sort()).toEqual(['.githooks/pre-push', '.husky/pre-commit', '.pre-commit-config.yaml', '.simple-git-hooks.json', 'lefthook.yml', 'tools/hooks/post-merge']);
  });

  it('names the package.json fields that install or declare hooks, and not the rest of the file', async () => {
    const repo = await branched({ 'package.json': pkg({ test: 'vitest', prepare: 'husky' }) }, { 'package.json': pkg({ test: 'vitest run', prepare: 'husky && touch x' }, { husky: { hooks: { 'pre-commit': 'x' } } }) });
    expect(await hookPathsIn(git, repo, 'work')).toEqual(["package.json's scripts.prepare", "package.json's husky"]);
  });

  it('names nothing for a change that leaves the hooks alone, and nothing your own branch moved since the fork', async () => {
    const repo = await branched({ 'package.json': pkg({ test: 'vitest' }) }, { 'package.json': pkg({ test: 'vitest run' }), 'src/a.ts': 'x' });
    write(repo, { '.husky/pre-commit': 'mine' });
    commitAll(repo, 'the developer’s own hook');
    expect(await hookPathsIn(git, repo, 'work')).toEqual([]);
  });
});

const evidenceFixture = async (mode: 'staged' | 'committed', files: Readonly<Record<string, string>>): Promise<{ repo: string; diff: EvidenceDiff }> => {
  const repo = await tempRepo();
  write(repo, { 'AGENTS.md': 'Keep this rule.\nKeep that rule.\n', 'src/existing.png': 'old\n' });
  commitAll(repo, 'base');
  const base = gitIn(repo, ['rev-parse', 'HEAD']);
  write(repo, files);
  gitIn(repo, ['add', '-A']);
  if (mode === 'staged') return { repo, diff: { staged: true } };
  commitAll(repo, 'candidate');
  return { repo, diff: { base, candidate: gitIn(repo, ['rev-parse', 'HEAD']) } };
};

const cli = resolve('.githooks/pre-commit');
const command = (repo: string, args: readonly string[]): ReturnType<typeof spawnSync> =>
  spawnSync('sh', [cli, ...args], { cwd: repo, encoding: 'utf8' });
const diffArgs = (diff: EvidenceDiff): readonly string[] => 'staged' in diff ? ['--staged'] : ['--base', diff.base, '--candidate', diff.candidate];

describe.each(['staged', 'committed'] as const)('evidence policy: %s Git fixtures', (mode) => {
  it.each([
    ['docs/g245-sidebar-frames.html', '<h1>g245 sidebar acceptance frames</h1>'],
    ['docs/g245-planning.md', '# g245 planning checkpoint\nStatus: blocked on the goal definition.\n\n## Work list\n- [ ] Read the goal text.'],
    ['src/workers/instruction-scope.md', '# Instruction scope\nGoal instructions apply to the tasks belonging to that goal.'],
    ['src/providers/native-landing-follow-up.md', '# Native runtime and landing blockers: host follow-up\nBrief: e5bac6fb.bb1f36723fbffacd\n\n## Completed in this worktree\n- [x] Diagnose the offline failure.\n\n## Follow-up brief\nReconcile the queue.'],
    ['docs/progress.md', '# Investigation handoff\nStatus: implementation pending.\n\n## Work remaining\n- [ ] Finish the runtime change.'],
    ['docs/worker-handoff.md', 'The next worker must finish the implementation.'],
    ['docs/deferred-work.md', '# Planning record\nStatus: blocked.\n\n## Work remaining\n- [ ] Finish.'],
  ])('refuses worker operational records: %s, even when cited in the brief', async (path, content) => {
    const { repo, diff } = await evidenceFixture(mode, { [path]: content });
    const brief = `Fix the worker contract. Refuse commits adding operational records, including ${path}.`;
    const result = await checkEvidence(git, repo, { diff, brief });
    expect(result).toEqual({
      ok: false,
      error: `Blocked operational record: ${JSON.stringify(path)} — keep worker research, handoffs and deferrals in the task report or a follow-up task.`,
    });
    expect(await checkEvidence(git, repo, { diff, brief: `Files: ${path}\n${brief}` })).toEqual(result);
  });

  it('accepts requested product documentation and assets, and removes an obsolete operational record', async () => {
    const files = {
      'docs/g245-sidebar-frames.html': '<h1>Sidebar product reference</h1>',
      'docs/session-handoff.md': '# Session handoff\nUsers can resume a session from the task menu.',
      'docs/planning.md': '# Planning\nA goal plan lists its implementation tasks.',
      'public/workflow.png': 'product image',
      'src/product-guide.md': '# Runtime guide\nThe runtime opens a fresh worker session.',
      'src/workers/instruction-scope.md': '# Instruction scope\nGoal instructions apply to the tasks belonging to that goal.',
    };
    const { repo, diff } = await evidenceFixture(mode, files);
    const brief = Object.keys(files).map((path) => `Create the product documentation or asset at \`${path}\`.`).join('\n');
    expect(await checkEvidence(git, repo, { diff, brief })).toEqual({ ok: true, value: 'Evidence policy passed.' });
    if (mode === 'staged') commitAll(repo, 'product docs');
    write(repo, { 'docs/handoff.md': '# Worker handoff\nStatus: work pending.\n\n## Work remaining\n- [ ] Finish.' });
    commitAll(repo, 'old record');
    const base = gitIn(repo, ['rev-parse', 'HEAD']);
    gitIn(repo, ['rm', 'docs/handoff.md']);
    if (mode === 'committed') commitAll(repo, 'remove old record');
    expect(await checkEvidence(git, repo, { diff: mode === 'staged' ? { staged: true } : { base, candidate: 'HEAD' }, brief: '' })).toEqual({ ok: true, value: 'Evidence policy passed.' });
  });

  it('reads operational record content from the candidate, never from unstaged edits', async () => {
    const path = 'docs/progress.md';
    const { repo, diff } = await evidenceFixture(mode, { [path]: '# Worker handoff\nStatus: blocked.\n\n## Work remaining\n- [ ] Finish.' });
    write(repo, { [path]: '# Product guide\nHow to use the app.' });
    const result = await checkEvidence(git, repo, { diff, brief: `Create product documentation at ${path}.` });
    expect(result.ok ? result.value : result.error).toContain(`Blocked operational record: "${path}"`);
  });

  it('refuses an unreadable new documentation blob rather than silently skipping its record check', async () => {
    const { repo, diff } = await evidenceFixture(mode, { 'docs/guide.md': 'product guide' });
    const result = await checkEvidence((cwd, args) => args[0] === 'show' ? Promise.resolve(err('blob unavailable')) : git(cwd, args), repo, { diff, brief: '' });
    expect(result).toEqual({ ok: false, error: 'Operational record check could not read "docs/guide.md": blob unavailable' });
  });

  it.each(['src/x/frames.html', 'worker.log', 'tasks/result.md'])('refuses a new %s and accepts its exact path from the task brief', async (path) => {
    const { repo, diff } = await evidenceFixture(mode, { [path]: 'fixture\n' });
    const refused = await checkEvidence(git, repo, { diff, brief: null });
    expect(refused).toEqual({ ok: false, error: `Blocked evidence: "${path}" — the task's own brief must name this exact path. Evidence belongs in the task's report or a follow-up task.` });
    expect(await checkEvidence(git, repo, { diff, brief: `Accept: write \`${path}\`.` })).toEqual({ ok: true, value: 'Evidence policy passed.' });
    expect(await checkEvidence(git, repo, { diff, brief: `Write the result to ${path}.\nThen stop.` })).toEqual({ ok: true, value: 'Evidence policy passed.' });
    for (const brief of [`Write **${path}**.`, `(see ${path}.)`, `"Write ${path}."`]) expect(await checkEvidence(git, repo, { diff, brief })).toEqual({ ok: true, value: 'Evidence policy passed.' });
  });

  it('keeps the complete evidence list narrow and permits changes to existing evidence', async () => {
    const blocked = ['src/a.png', 'src/a.jpg', 'src/a.jpeg', 'src/a.gif', 'src/a.webp', 'docs/picker-research.md', 'src/x/research-findings.md', 'notes/results.txt', '.briefy-worker.log'];
    const ordinary = ['src/new.ts', 'src/new.test.ts', 'docs/page.html', 'public/a.png', 'docs/ordinary.md', 'src/research/component.md', 'tasks-other/file.ts', 'notes-other/file.ts', 'src/existing.png'];
    const { repo, diff } = await evidenceFixture(mode, Object.fromEntries([...blocked, ...ordinary].map((path) => [path, 'changed\n'])));
    const result = await checkEvidence(git, repo, { diff, brief: '' });
    expect(result.ok ? result.value : result.error.split('\n').map((line): unknown => JSON.parse(line.split(' — ')[0]?.slice('Blocked evidence: '.length) ?? 'null'))).toEqual([...blocked].sort());
    expect(await checkEvidence(git, repo, { diff, brief: blocked.map((path) => `\`${path}\``).join('\n') })).toEqual({ ok: true, value: 'Evidence policy passed.' });
  });

  it('rejects prefixes, suffixes, directory names and globs as exact-path exceptions', async () => {
    const path = 'src/x/frames.html';
    const { repo, diff } = await evidenceFixture(mode, { [path]: 'fixture' });
    for (const brief of [`other/${path}`, `${path}.bak`, `${path}/child`, `./${path}`, 'src/x/', 'src/**/*.html']) {
      const result = await checkEvidence(git, repo, { diff, brief });
      expect(result.ok ? result.value : result.error).toContain(`Blocked evidence: "${path}"`);
    }
  });

  onHost('preserves spaces, tabs, newlines, quotes and Unicode in paths through the checker and shell command', async () => {
    const paths = ['src/x/space frame.html', 'docs/tab\tresearch.md', 'tasks/two\nlines.txt', 'src/x/雪"frame.png'];
    const { repo, diff } = await evidenceFixture(mode, Object.fromEntries(paths.map((path) => [path, 'fixture'])));
    const result = command(repo, diffArgs(diff));
    expect(result.status).toBe(1);
    for (const path of paths) expect(String(result.stderr)).toContain(JSON.stringify(path));
    const briefFile = join(repo, 'own-brief.txt');
    writeFileSync(briefFile, paths.map((path) => `\`${path}\``).join('\n'));
    const allowed = command(repo, [...diffArgs(diff), '--brief', briefFile]);
    expect([allowed.status, String(allowed.stdout), String(allowed.stderr)]).toEqual([0, '', '']);
  });

  // Locked at Briefy's merge alone (the committed candidate), whose brief no worker can touch; a commit may be the
  // owner's own rewording (2026-11-07).
  it('refuses deleted AGENTS.md lines at the merge even when the brief names AGENTS.md, and lets a commit reword them', async () => {
    const { repo, diff } = await evidenceFixture(mode, { 'AGENTS.md': 'Keep this rule.\n' });
    expect(await checkEvidence(git, repo, { diff, brief: 'Edit AGENTS.md' })).toEqual(mode === 'staged' ? { ok: true, value: 'Evidence policy passed.' } : { ok: false, error: 'Blocked AGENTS.md: deleting a line is not allowed.' });
  });

  it('allows added AGENTS.md lines and reports an empty diff as passed', async () => {
    const { repo, diff } = await evidenceFixture(mode, { 'AGENTS.md': 'Keep this rule.\nKeep that rule.\nOne more rule.\n' });
    expect(await checkEvidence(git, repo, { diff, brief: null })).toEqual({ ok: true, value: 'Evidence policy passed.' });
    expect(await checkEvidence(git, repo, { diff: { base: 'HEAD', candidate: 'HEAD' }, brief: null })).toEqual({ ok: true, value: 'Evidence policy passed.' });
  });

  it('treats a rename into an evidence path as a new evidence file', async () => {
    const { repo } = await evidenceFixture('committed', { 'ordinary.txt': 'fixture' });
    const base = gitIn(repo, ['rev-parse', 'HEAD']);
    gitIn(repo, ['mv', 'ordinary.txt', 'renamed.log']);
    if (mode === 'committed') commitAll(repo, 'rename');
    const diff: EvidenceDiff = mode === 'staged' ? { staged: true } : { base, candidate: 'HEAD' };
    const result = await checkEvidence(git, repo, { diff, brief: null });
    expect(result.ok ? result.value : result.error).toContain('Blocked evidence: "renamed.log"');
  });
});

describe('evidence command and commit hook', () => {
  onHost.each(['src/x/frames.html', 'worker.log', 'tasks/result.md', 'src/new.ts', 'src/new.test.ts'])('checks an actual commit of %s with and without its own brief', async (path) => {
    const { repo } = await evidenceFixture('staged', { [path]: 'fixture' });
    gitIn(repo, ['config', 'core.hooksPath', resolve('.githooks')]);
    const commit = (): ReturnType<typeof spawnSync> => spawnSync('git', ['commit', '-m', 'Add fixture', '-m', 'R18 M11'], { cwd: repo, encoding: 'utf8' });
    const first = commit();
    if (path.endsWith('.ts')) {
      expect(first.status).toBe(0);
      expect(gitIn(repo, ['show', `HEAD:${path}`])).toBe('fixture');
    } else {
      expect([first.status, String(first.stderr)]).toEqual([1, expect.stringContaining(`Blocked evidence: "${path}"`)]);
      expect(String(first.stderr)).toContain("Evidence belongs in the task's report or a follow-up task.");
      writeFileSync(join(gitIn(repo, ['rev-parse', '--absolute-git-dir']), TASK_BRIEF_FILE), `Write \`${path}\``);
      expect(commit().status).toBe(0);
      expect(gitIn(repo, ['show', `HEAD:${path}`])).toBe('fixture');
    }
  });

  onHost('reads the brief of the task now in the checkout from its own Git dir, never a stale one', async () => {
    const { repo } = await evidenceFixture('staged', { 'worker.log': 'fixture' });
    gitIn(repo, ['config', 'core.hooksPath', resolve('.githooks')]);
    const kept = join(gitIn(repo, ['rev-parse', '--absolute-git-dir']), TASK_BRIEF_FILE);
    const commit = (): ReturnType<typeof spawnSync> => spawnSync('git', ['commit', '-m', 'Add fixture', '-m', 'R18 M11'], { cwd: repo, encoding: 'utf8' });
    writeFileSync(kept, 'An earlier task: write `other.log`.');
    const stale = commit();
    expect([stale.status, String(stale.stderr)]).toEqual([1, expect.stringContaining('Blocked evidence: "worker.log"')]);
    writeFileSync(kept, 'Write `worker.log`.');
    expect(commit().status).toBe(0);
    expect(gitIn(repo, ['show', 'HEAD:worker.log'])).toBe('fixture');
  });

  onHost('uses the index rather than unstaged edits or untracked evidence', async () => {
    const { repo } = await evidenceFixture('staged', { 'src/new.ts': 'fixture' });
    write(repo, { 'untracked.log': 'not staged' });
    expect(command(repo, ['--staged']).status).toBe(0);
    gitIn(repo, ['add', 'untracked.log']);
    rmSync(join(repo, 'untracked.log'));
    const result = command(repo, ['--staged']);
    expect([result.status, String(result.stderr)]).toEqual([1, 'Blocked evidence: "untracked.log" — the task\'s own brief must name this exact path. Evidence belongs in the task\'s report or a follow-up task.\n']);
  });

  onHost('rejects unusable modes, revisions, brief files and Git reads with visible errors', async () => {
    const { repo, diff } = await evidenceFixture('staged', { 'worker.log': 'fixture' });
    for (const args of [['--staged', '--base', 'HEAD'], ['--base', 'HEAD'], ['--candidate', 'HEAD'], ['--unknown'], ['--base', '--help', '--candidate', 'HEAD'], ['--staged', '--brief', 'missing.txt']]) {
      const result = command(repo, args);
      expect(result.status).toBe(1);
      expect(String(result.stderr)).toMatch(/usage:|Evidence check failed:|could not resolve/u);
    }
    expect(await checkEvidence(() => Promise.resolve(err('unreadable index')), repo, { diff, brief: null })).toEqual({ ok: false, error: 'Evidence check could not read added paths: unreadable index' });
  });
});
