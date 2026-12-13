// T68 row 2: a spec's `files`, `follow` and `out_of_scope` name paths that exist at the task's base, or the path
// is dropped and the spec says so. The drive's #3 said `Out of scope: src/slugify.js` in a repo with no such file.
import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKER_RULE } from '../core/goal.js';
import { fixtureRepo, headSha } from '../workers/fixture.js';
import { parseSpec, renderSpec, type Spec } from './spec.js';
import { bare, constraintGate, fileRules, forbiddenFile, pathsAt, realPaths, scopeAt } from './spec-paths.js';
import { stageExternalGoalReferences } from './goal-external-files.js';
import * as daemonGit from '../workers/daemon-git.js';

const SPEC: Spec = {
  size: 'small', files: ['src/slug.js', 'src/reverse.js', 'src/made-up.js'], follow: 'src/nowhere.js', outOfScope: ['src/slugify.js', 'test/slug.test.js', 'the router'],
  acceptance: [], omissions: [], interfaces: [], assumptions: [], answers: [], notes: [], dropped: [], testsFirst: false,
};

it('excludes local two-dot filenames from goal inputs while retaining parent-relative external files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'goal-local-dots-'));
  try {
    const repo = join(root, 'repo');
    await mkdir(repo);
    const local = join(repo, '..board.png'), external = join(root, 'outside.png');
    await Promise.all([writeFile(local, 'repo image'), writeFile(external, 'external image')]);
    const escaped = '../outside.png';
    const words = `Compare ${local} with ${escaped}`;
    const result = await stageExternalGoalReferences(words, { repo, home: root, goalFiles: join(root, 'saved') });
    const [copy] = result.found.flatMap((reference) => reference.stored);
    expect(await readFile(copy ?? '', 'utf8')).toBe('external image');
    expect(result).toMatchObject({
      found: [{ text: escaped, start: words.indexOf(escaped), end: words.length, matches: [external] }],
      missing: [],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** The owner's file rules, read for each named file as the verifier reads them for a change (`constraints-kept.ts`).
 *  The plan gate that also read them for a worker's own Files line went with that line (2026-12-08). */
const ruled = (spec: Partial<Spec> & Pick<Spec, 'files'>, o: { readonly known: ReadonlySet<string> | null; readonly line: string }): string => {
  const rules = fileRules(o.line);
  for (const named of spec.files) {
    const blocked = forbiddenFile(bare(named), rules, o.known ?? new Set());
    if (blocked !== undefined) return `${bare(named)} is disallowed by Constraint: ${blocked}`;
  }
  return '';
};

describe('a spec names only paths that exist', () => {
  it('lists every file and every folder above it, a folder with and without its slash', async () => {
    const repo = await fixtureRepo({ 'top.md': '\n', 'src/a.ts': '\n', 'src/deep/er/b.ts': '\n', 'src/deep/er/c.ts': '\n', 'src/deep/d.ts': '\n' }, 'base');
    const known = await pathsAt(repo, 'HEAD');
    expect([...(known ?? [])].sort()).toEqual(['.briefy.json', 'src', 'src/', 'src/a.ts', 'src/deep', 'src/deep/', 'src/deep/d.ts', 'src/deep/er', 'src/deep/er/', 'src/deep/er/b.ts', 'src/deep/er/c.ts', 'top.md']);
  });

  it('keeps the E162 tests-that-use scope without a create verb, and reads a forbidden path as forbidden', async () => {
    const known = new Set(['src', 'src/', 'test/revive.test.ts', 'test/uncited.ts', 'docs/pattern.md']);
    const spec = { ...SPEC, files: ['src/revive.ts'], follow: '', outOfScope: [] };
    const race = 'Implement revive\nThe change is checked by tests that use:\n- src/revive.ts: `export const revive = …`';
    const keep = (line: string) => ruled(spec, { known, line });
    expect(keep(race)).toBe('');
    expect(keep(`${race}\nNever mutate the input`)).toBe('');
    expect(realPaths(spec, { known, line: race }).files).toEqual(['src/revive.ts']);
    expect(realPaths(spec, { known, line: 'Tests use src/revive.ts.test.ts' }).files).toEqual([]);
    // A quoted log still names the path in the brief; deciding whether its prose asks to create it caused E162.
    expect(keep('Implement revive\n> "src/revive.ts does not exist at the task base"')).toBe('');
    expect(keep(`${race}\nConstraint: Never touch src/revive.ts`)).toContain('src/revive.ts is disallowed by Constraint');
    const read = vi.fn((file: string) => Promise.resolve(file === 'test/revive.test.ts' ? `${race}\nFollow docs/pattern.md` : 'src/invented.ts'));
    const tree = vi.spyOn(daemonGit, 'treeAt').mockResolvedValue({ read });
    try {
      const line = 'Implement revive as checked in `./test/revive.test.ts:12` and test/revive.test.ts';
      const scope = await scopeAt({ cwd: '/task', base: 'fork', line }, known);
      expect(ruled(spec, scope)).toBe('');
      expect(realPaths(spec, scope).files).toEqual(['src/revive.ts']);
      expect(ruled(spec, { ...scope, line: `${line}\nConstraint: Only touch test/**` })).toContain('src/revive.ts is disallowed by Constraint');
      expect(tree.mock.calls).toEqual([['/task', 'fork']]);
      expect(read.mock.calls).toEqual([['test/revive.test.ts']]);
      await scopeAt({ cwd: '/task', base: 'fork', line: 'Implement revive' }, known);
      expect(tree).toHaveBeenCalledTimes(1);
    } finally { tree.mockRestore(); }
  });

  it.each([
    ['src/slug.js', 'edit src/slug.js', '', ''],
    ['src/new.js', 'Create src/new.js', '', ''],
    ['src/new.js', 'Create src/a.js and src/new.js', '', ''],
    ['src/new.js', 'Create `./src/a.js`, `./src/new.js`', '', ''],
    ['LICENSE', 'Create LICENSE', '', ''],
    ['src/new.js', 'Do not create src/new.js', '', 'disallowed'],
    ['src/new.js', 'Add a helper in src/new.js', '', ''],
    ['src/new.js', 'Add tests for src/new.js', '', ''],
    ['src/new.js', 'Inspect src/new.js', '', ''],
    ['src/new.js', 'edit src/slug.js', 'Done when: src/new.js is mentioned', ''],
    ['src/new.js', 'edit src/slug.js', 'Constraint: create src/new.js', ''],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: only touch test/**', 'disallowed'],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: Only test/**', 'disallowed'],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: do not touch src', 'disallowed'],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: only touch src, never touch test', ''],
    ['test/slug.test.js', 'edit tests', 'Constraint: only touch src, never touch test', 'disallowed'],
    ['test/slug.test.js', 'edit tests', `Constraint: ${WORKER_RULE}Then run only test/slug.test.js`, ''],
    ['test/slug.test.js', 'edit tests', `Constraint: ${WORKER_RULE}Then run only test/slug.test.js; never run test/slug.test.js alone`, ''],
    ['test/slug.test.js', 'edit tests', 'Constraint: never edit test/slug.test.js', 'test/slug.test.js is disallowed by Constraint: never edit test/slug.test.js'],
    ['test/slug.test.js', 'edit tests', `Constraint: ${WORKER_RULE}Then run only test/slug.test.js\nConstraint: never edit test/slug.test.js`, 'test/slug.test.js is disallowed by Constraint: never edit test/slug.test.js'],
    ['test/slug.test.js', 'edit tests', `Constraint: ${WORKER_RULE}Then run only test/slug.test.js\nConstraint: never edit src/slug.js`, ''],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: do not edit files outside src', ''],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: only edit src except src/slug.js', 'disallowed'],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: do not edit src except src/slug.js', ''],
    ['test/slug.test.js', 'edit tests', 'Constraint: only touch src and never touch test', 'disallowed'],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: only touch src and never touch src/slug.js', 'disallowed'],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: Only edit outside src', 'disallowed'],
    ['test/slug.test.js', 'edit tests', 'Constraint: Only edit outside src', ''],
    ['src/slug.js', 'edit src/slug.js', 'Constraint: Only src; leave src/slug.js unchanged', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: test/**', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: src/**', ''],
    ['src/slug.js', 'edit the implementation', 'Constraint: Files: only src/**', ''],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Files: only src/**', 'disallowed'],
    ['src/slug.js', 'Fix code', 'Constraint: Files: only AGENTS.md', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/** (test/slug.test.js:86 shows the bug)', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/**, evidence: test/slug.test.js:86 shows the bug', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: src/**, evidence: test/slug.test.js:86 shows the bug', ''],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/**, test/slug.test.js:86 shows the bug', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/**, findings: test/slug.test.js:86 shows the bug', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: limited to src/**', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: restricted to src/**', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: only src/** except src/slug.js', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: src/**; never touch src/slug.js', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/** and never touch src/slug.js', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: src/** and never touch src/slug.js', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/slug.js and any files needed for the repair', ''],
    ['src/slug.js', 'edit the implementation', 'Scope: src/slug.js and any files needed for the repair; never edit src/slug.js', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: do not edit test/**', ''],
    ['test/slug.test.js', 'edit the implementation', 'Scope: do not edit test/**', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Constraint: Only work in the worker checkout (evidence: test/slug.test.js:86)', ''],
    ['src/slug.js', 'edit the implementation', 'Constraint: Only work in the worker checkout (test/slug.test.js:86)', ''],
    ['src/slug.js', 'edit the implementation', 'Constraint: Only work in the worker checkout as test/slug.test.js:86 shows', ''],
    ['src/slug.js', 'edit the implementation', 'Constraint: Never change code in the owner checkout (src/slug.js:86)', ''],
    ['src/slug.js', 'edit the implementation', 'Constraint: Preserve the behavior shown outside src/slug.js:86', ''],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Only edit src/** (test/slug.test.js:86 shows the bug)', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Only edit src/**, test/slug.test.js:86 shows the bug', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Only edit src/** and test/slug.test.js:86 shows the bug', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Only edit src/slug.js:86', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Only edit src/slug.js:86 and test/slug.test.js:12', ''],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Only edit src/slug.js:86, test/slug.test.js:12', ''],
    ['test/slug.test.js', 'edit the implementation', 'Constraint: Only edit src/**; evidence: test/slug.test.js:86', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Constraint: Never edit src/slug.js:86', 'disallowed'],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/**; never touch src/slug.js', 'disallowed'],
    ['src/slug.js', 'edit the implementation', 'Scope: src/slug.js:86', ''],
    ['test/slug.test.js', 'edit the implementation', 'Scope: src/slug.js:86', 'disallowed'],
    ['src/new.js', 'Create src/other.js with a reference in src/new.js', '', ''],
    ['src/slug.js', 'Fix code', 'Constraint: Only run test/slug.test.js for changed files', ''],
    ['src/slug.js', 'Fix code', 'Constraint: Never run src/slug.js during checks', ''],
    ['src/slug.js', 'Fix code', 'Constraint: Only run tests outside src/slug.js', ''],
    ['test/slug.test.js', 'Fix code', 'Constraint: Never run tests outside src/slug.js', ''],
    ['test/slug.test.js', 'Fix code', 'Constraint: Only run tests except test/slug.test.js', ''],
    // The fourth walk: which tests to run, with their files in brackets after "this change", is no list of files to change.
    ['src/slug.js', 'Fix code', 'Constraint: Run only the tests that cover this change (test/slug.test.js and any test of a file you touch), not the whole suite', ''],
    ['src/slug.js', 'Fix code', 'Constraint: Keep the fix (test/slug.test.js) small', ''],
    ['src/slug.js', 'Fix code', 'Constraint: Only change files as required by AGENTS.md', ''],
    ['test/slug.test.js', 'Fix code', 'Constraint: Only edit src/** as required by AGENTS.md', 'disallowed'],
    ['AGENTS.md', 'Fix code', 'Constraint: Only edit src/** as required by AGENTS.md', 'disallowed'],
    ['src/slug.js', 'Fix code', 'Constraint: Only edit src/** as required by AGENTS.md', ''],
    ['test/slug.test.js', 'Fix code', 'Constraint: Only edit AGENTS.md', 'disallowed'],
  ])('checks worker scope %s against task %s and %s', (file, task, clause, why) => {
    const actual = ruled({ ...SPEC, files: [file], follow: '', outOfScope: [] }, { known: new Set(['src', 'src/', 'src/slug.js', 'test', 'test/', 'test/slug.test.js', 'AGENTS.md']), line: `${task}\n${clause}` });
    if (why === '') expect(actual).toBe('');
    else expect(actual).toContain(why);
  });

  it.each([
    ['run only tests covering the change once, then typecheck, lint on changed files and dup as required by AGENTS.md', ''],
    ['Only follow the file rules from AGENTS.md', ''],
    ['Only edit files named in AGENTS.md', ''],
    ['Only edit files named in `AGENTS.md`', ''],
    ['Only files named in docs/rules.md may change', ''],
    ['Create src/harness/widget.ts only', 'src/ui/screens/picker-rows.ts is disallowed by Constraint'],
    ['Only files named src/harness/widget.ts may change', 'src/ui/screens/picker-rows.ts is disallowed by Constraint'],
    ['Only files named widget.ts may change', 'src/ui/screens/picker-rows.ts is disallowed by Constraint'],
    ['Only files named `src/harness/widget.ts` may change', 'src/ui/screens/picker-rows.ts is disallowed by Constraint'],
    ['Only edit files named src/harness/widget.ts', 'src/ui/screens/picker-rows.ts is disallowed by Constraint'],
    ['Only edit files named `widget.ts`', 'src/ui/screens/picker-rows.ts is disallowed by Constraint'],
    ['Files: only widget.ts', 'src/ui/screens/picker-rows.ts is disallowed by Constraint'],
  ])('distinguishes file targets from check instructions and rule sources: %s', (constraint, why) => {
    const source = 'src/harness/widget.ts', picker = 'src/ui/screens/picker-rows.ts';
    const known = new Set([source, picker, 'AGENTS.md', 'docs/rules.md']);
    const keep = (file: string) => ruled({ ...SPEC, files: [file] }, {
      known, line: `Fix the picker\nConstraint: ${constraint}`,
    });
    expect(keep(picker)).toBe(why === '' ? '' : `${why}: ${constraint}`);
    expect(keep(source)).toBe('');
  });

  it.each(['goal-external-files.ts', 'src/harness/goal-external-files.ts', '`src/harness/goal-external-files.ts`'])(
    'keeps %s and its own test inside an exclusive production rule',
    (named) => {
      const source = 'src/harness/goal-external-files.ts', test = 'src/harness/goal-external-files.test.ts';
      const other = 'src/harness/other.ts', elsewhere = 'test/goal-external-files.test.ts', nested = 'src/harness/goal-external-files.test.test.ts';
      const known = new Set([source, test, other, elsewhere, nested]);
      const line = `Fix the production code\nConstraint: Fix production code in ${named} only, no second way`;
      const keep = (files: string[], rule = line) => ruled({ ...SPEC, files }, { known, line: rule });
      expect(keep([source])).toBe('');
      expect(keep([test])).toBe('');
      for (const file of [other, elsewhere, nested]) expect(keep([file])).toContain(`${file} is disallowed`);
      expect(keep([test], `${line}; never edit ${test}`)).toContain(`${test} is disallowed`);
      expect(keep([source], `Fix code\nConstraint: Don't edit ${named}`)).toContain(`${source} is disallowed`);
      expect(keep([test], `Fix tests\nConstraint: Don't edit ${named}`)).toBe('');
    },
  );

  it('refuses ambiguous bare names and lists every matching repo file', () => {
    const matches = ['goal-external-files.ts', 'src/harness/goal-external-files.ts', 'legacy/goal-external-files.ts'];
    const known = new Set(matches);
    const keep = (named: string) => ruled({ ...SPEC, files: [matches[1] ?? ''] }, {
      known, line: `Fix code\nConstraint: Fix production code in ${named} only, no second way`,
    });
    const refusal = keep('goal-external-files.ts');
    expect(refusal).toContain('Ambiguous file goal-external-files.ts');
    for (const path of matches) expect(refusal).toContain(path);
    expect(keep('src/harness/goal-external-files.ts')).toBe('');
  });

  it.each([
    '"Only edit legacy/old.ts; never edit src/harness/goal-external-files.ts."',
    "'Only edit legacy/old.ts; never edit src/harness/goal-external-files.ts.'",
    '“Only edit legacy/old.ts; never edit src/harness/goal-external-files.ts.”',
    '‘Only edit legacy/old.ts; never edit src/harness/goal-external-files.ts.’',
    '"Only edit legacy/old.ts. Never edit src/harness/goal-external-files.ts."',
    "'Don't edit src/harness/goal-external-files.ts.'",
  ])('treats quoted Constraint evidence as prose: %s', (quote) => {
    const source = 'src/harness/goal-external-files.ts', other = 'src/harness/other.ts';
    const known = new Set([source, other, 'legacy/old.ts']);
    const keep = (files: string[], restriction = '') => ruled({ ...SPEC, files }, {
      known, line: `Fix code\nConstraint: Earlier rule was ${quote} ${restriction}`,
    });
    expect(keep([source, other])).toBe('');
    expect(keep([source], `Only edit ${source}`)).toBe('');
    expect(keep([other], `Only edit ${source}`)).toContain(`${other} is disallowed`);
    expect(keep([source], `Don't edit ${source}`)).toContain(`${source} is disallowed`);
  });

  it('ties never to its sentence and resolves sentence stops and path lists', async () => {
    const repo = await fixtureRepo({
      'src/harness/cases.ts': '', 'src/harness/restart.test.ts': '', 'a.ts': '', 'b.ts': '', 'src/x.ts': '',
    }, 'base');
    const known = await pathsAt(repo, headSha(repo));
    const keep = (files: string[], line: string) => ruled({ ...SPEC, files, follow: '', outOfScope: [] }, { known, line });
    expect(keep(['src/harness/cases.ts'], 'Extend src/harness/cases.ts and the existing merge quick checks\nConstraint: Extend src/harness/cases.ts and the existing merge quick checks. Never add a second case parser.')).toBe('');
    expect(keep(['src/x.ts'], 'Edit src/x.ts\nConstraint: Never touch src/x.ts.')).toContain('src/x.ts is disallowed by Constraint: Never touch src/x.ts');
    expect(keep(['src/harness/restart.test.ts', 'a.ts', 'b.ts'], 'Edit src/harness/restart.test.ts, a.ts and b.ts')).toBe('');
    const cleaned = realPaths({ ...SPEC, files: ['src/harness/restart.test.ts.'], follow: '', outOfScope: [] }, { known, line: '' });
    expect(cleaned.files).toEqual(['src/harness/restart.test.ts']);
    expect(keep(['src/harness/restart.test.ts.'], 'Edit src/harness/restart.test.ts')).toBe('');
  });

  it('drops a made-up path from files, follow and out of scope, and says so in the spec', async () => {
    const repo = await fixtureRepo({ 'src/slug.js': 'export {}\n', 'test/slug.test.js': '\n' }, 'base');
    const spec = realPaths(SPEC, { known: await pathsAt(repo, headSha(repo)), line: 'Add a reverse(text) helper in src/reverse.js with a test' });
    // The file the line asks for is kept: it is what the task makes. A clause that is not a path is left alone.
    expect(spec.files).toEqual(['src/slug.js', 'src/reverse.js']);
    expect(spec.follow).toBe('');
    expect(spec.outOfScope).toEqual(['test/slug.test.js', 'the router']);
    expect(spec.dropped).toEqual(['Scope src/made-up.js — no such path in the repo', 'Follow src/nowhere.js — no such path in the repo', 'Out of scope src/slugify.js — no such path in the repo']);
    // …and it travels: the brief the worker, the tester and the reviewer read says what went.
    expect(parseSpec(renderSpec(spec))?.dropped).toEqual(spec.dropped);
  });

  // The audit at 2e70869c (2026-11-16): a Constraint line reached the worker as words, and only its plan was checked
  // against it. The gate a worker's every write asks is the plan gate's own reading of the same lines.
  it('holds a task’s Constraint lines before a write, read as the plan gate reads them', async () => {
    const repo = await fixtureRepo({ 'src/x.ts': '', 'src/y.ts': '', 'lib/slug.js': '', 'src/a.ts': '', 'src/a.test.ts': '' }, 'base');
    const known = await pathsAt(repo, headSha(repo));
    const line = 'Fix the parser\nConstraint: Never touch src/x.ts. Never edit slug.js';
    const gate = await constraintGate(line, repo, headSha(repo));
    const files = ['src/x.ts', 'src/y.ts', 'lib/slug.js'];
    expect(files.map((file) => gate?.(file)?.trim())).toEqual(['Never touch src/x.ts', undefined, 'Never edit slug.js']);
    expect(files.map((file) => ruled({ ...SPEC, files: [file], follow: '', outOfScope: [] }, { known, line }).includes('is disallowed by Constraint'))).toEqual([true, false, true]);
    const only = await constraintGate('Fix a\nConstraint: only edit src/a.ts', repo, headSha(repo));
    expect(['src/a.ts', 'src/a.test.ts', 'src/y.ts'].map((file) => only?.(file))).toEqual([undefined, undefined, 'only edit src/a.ts']);
    expect(await constraintGate('Fix the parser', repo, headSha(repo))).toBeNull();
    expect(await constraintGate('Fix the parser\nConstraint: keep dependencies minimal. Never add a second parser.', repo, headSha(repo))).toBeNull();
    const unread = await constraintGate(line, '/nonexistent-briefy-dir', '');
    expect(unread?.('src/y.ts')).toContain('could not be listed');
  });

  it('knows a folder, and drops nothing where the repo cannot be read', async () => {
    const repo = await fixtureRepo({ 'src/a/b.ts': '\n' }, 'base');
    const known = await pathsAt(repo, '');
    expect(known?.has('src/a/')).toBe(true);
    expect(known?.has('src/a/b.ts/')).toBe(false);
    expect(realPaths({ ...SPEC, files: ['src/a/', './src/a/b.ts'], follow: '', outOfScope: [] }, { known, line: '' }).dropped).toEqual([]);
    expect(await pathsAt('/nonexistent-briefy-dir', '')).toBeNull();
    expect(realPaths(SPEC, { known: null, line: '' })).toBe(SPEC);
  });
});
