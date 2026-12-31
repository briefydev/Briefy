import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bentCheckout, commitAll, fixtureRepo, tempDir, workedCheckout } from '../workers/fixture.js';
import { addDeclaredCheck, checkLimitMs, commitOnly, contractHolds, covered, DECLARATION, declarationOf, declaredChecks, declaredPolicy, declaredSelf, declarationText, LOOP_REMOVED, scopedRun, scopedWith, taskChecks, testsOf, vouchingFor, widerRun } from './checks.js';
import { repoChecks } from './verify.js';
import { NONE_DECLARED } from '../core/prefer.js';
import { unjailed } from '../workers/jail.js';
import { onHost } from '../workers/jail-fixture.js';

const head = (cwd: string): string => execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
/** A check a test adds to a declaration, to commit one. */
const UNIT = { name: 'unit', run: 'true' };
const author = (cwd: string): string => execFileSync('git', ['-C', cwd, 'log', '-1', '--format=%an <%ae>'], { encoding: 'utf8' }).trim();

describe('the checks contract', () => {
  it('ignores the removed loop key, whatever it says, and reads the rest as before', () => {
    expect(declarationOf('{"checks":[],"loop":"lean"}')).toEqual({ checks: [] });
    expect(declarationOf('{"checks":[]}')).toEqual({ checks: [] });
    for (const loop of ['full', '', false, null, 1, {}, []]) {
      expect(declarationOf(JSON.stringify({ checks: [], loop })), JSON.stringify(loop)).toEqual({ checks: [] });
    }
  });

  it('marks a committed file that still names loop, so doctor says once that the default path runs', async () => {
    const text = '{"checks":[],"loop":"lean"}';
    const cwd = await fixtureRepo({ [DECLARATION]: text }, 'removed-loop');
    const named = await declaredChecks(cwd, 'HEAD');
    expect([named.source, named.loopRemoved, contractHolds(named)]).toEqual(['declared', true, true]);
    expect(LOOP_REMOVED).toBe(`the lean loop was removed: ${DECLARATION}'s "loop" key is ignored and this repo runs the default path`);
    expect(await declaredSelf(cwd)).not.toHaveProperty('loop');
    expect(readFileSync(join(cwd, DECLARATION), 'utf8')).toBe(text);
    await writeFile(join(cwd, DECLARATION), '{"checks":[]}');
    commitAll(cwd, 'Drop the loop key');
    expect((await declaredChecks(cwd, 'HEAD')).loopRemoved).toBeUndefined();
  });

  it('reads the packs a repo declares, by name', () => {
    expect(declarationOf(JSON.stringify({ checks: [], packs: ['video', 'sheet'] }))).toEqual({ checks: [], packs: ['video', 'sheet'] });
    for (const packs of [[''], 'video', [1]]) expect(declarationOf(JSON.stringify({ checks: [], packs })), JSON.stringify(packs)).toBeNull();
  });

  it('reads the files a check keeps, and refuses one that also names a scoped, wider or select form', () => {
    const render = { name: 'render', run: 'npm run -s render', minutes: 20, keeps: ['out/final.mp4'] };
    expect(declarationOf(JSON.stringify({ checks: [render] }))).toEqual({ checks: [render] });
    // An entry may say what the file is declared to be; a span runs from its smaller number to its larger.
    const measured = { ...render, keeps: [{ file: 'out/final.mp4', seconds: [2.5, 3.5], width: 1920, height: 1080, sound: false }, 'out/poster.png'] };
    expect(declarationOf(JSON.stringify({ checks: [measured] }))).toEqual({ checks: [measured] });
    expect(declarationOf(JSON.stringify({ checks: [{ ...render, keeps: [{ file: 'out/final.mp4', seconds: [3.5, 2.5] }] }] }))).toBeNull();
    // A count is a number or a span: a workbook's sheets, formulas and errors, a deck's slides, a PDF's pages.
    const counted = { ...render, keeps: [{ file: 'out/model.xlsx', sheets: 2, formulas: [10, 400], errors: 0 }, { file: 'out/deck.pptx', slides: [8, 12] }, { file: 'out/deck.pdf', pages: 12 }] };
    expect(declarationOf(JSON.stringify({ checks: [counted] }))).toEqual({ checks: [counted] });
    for (const count of [-1, 2.5, [12, 8], 'two']) expect(declarationOf(JSON.stringify({ checks: [{ ...render, keeps: [{ file: 'out/deck.pptx', slides: count }] }] })), JSON.stringify(count)).toBeNull();
    // A mistyped measure is refused, where it would otherwise declare nothing and hold nothing.
    expect(declarationOf(JSON.stringify({ checks: [{ ...render, keeps: [{ file: 'out/final.mp4', secs: [2.5, 3.5] }] }] }))).toBeNull();
    for (const part of [{ scoped: 'render {files}' }, { wider: 'render {files}' }, { select: 'pick {files}' }, { keeps: [] }, { keeps: [''] }, { keeps: 'out/final.mp4' }]) {
      expect(declarationOf(JSON.stringify({ checks: [{ ...render, ...part }] })), JSON.stringify(part)).toBeNull();
    }
  });

  it('parses optional slow verdict declarations and refuses entries it cannot read', () => {
    const checks = [{ name: 'unit', run: 'npm test' }];
    const slow = { name: 'full', verdict: '~/.local/state/briefy-gate/verdicts/{tree}.json' };
    expect(declarationOf(JSON.stringify({ checks, slowChecks: [slow] }))).toEqual({ checks, slowChecks: [slow] });
    expect(declarationOf(JSON.stringify({ checks }))).toEqual({ checks });
    expect(declarationOf('{"checks":[],"slowChecks":[]}')).toEqual({ checks: [], slowChecks: [] });
    for (const slowChecks of [null, {}, 'full', [null], [{}], [{ name: 'full' }], [{ verdict: slow.verdict }], [{ ...slow, name: '' }], [{ ...slow, name: ' ' }], [{ ...slow, verdict: '' }], [{ ...slow, verdict: ' ' }], [{ ...slow, verdict: 1 }]]) {
      expect(declarationOf(JSON.stringify({ checks, slowChecks })), JSON.stringify(slowChecks)).toBeNull();
    }
  });

  it('exposes slow verdicts separately from executable checks and reports malformed entries', async () => {
    const checks = [{ name: 'full', run: 'true' }];
    const slowChecks = [{ name: 'full', verdict: '~/.local/state/briefy-gate/verdicts/{tree}.json' }];
    const cwd = await fixtureRepo({ [DECLARATION]: JSON.stringify({ checks, slowChecks }) }, 'slow-declared');
    expect(await declaredChecks(cwd, 'HEAD')).toEqual({ checks, slowChecks, source: 'declared', note: '.briefy.json: full' });
    const empty = await fixtureRepo({ [DECLARATION]: JSON.stringify({ checks: [], slowChecks }) }, 'slow-only');
    expect(await declaredChecks(empty, 'HEAD')).toEqual({ checks: [], slowChecks, source: 'declared', note: '.briefy.json declares no checks' });
    const bad = await fixtureRepo({ [DECLARATION]: '{"checks":[],"slowChecks":[{"name":"full"}]}' }, 'slow-malformed');
    const said = await declaredChecks(bad, 'HEAD');
    expect([said.source, said.note.includes('slowChecks entries need a name and a verdict path')]).toEqual(['malformed', true]);
  });

  // 2026-10-13: Briefy's own test ran past five minutes on a loaded machine and main read red (#179); the checks starved
  // each other side by side.
  it('reads a check’s own minutes, a day at most, its reuse, and the limit each check runs under', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"test","run":"npm test","minutes":15,"reuse":48},{"name":"lint","run":"npm run lint","reuse":false}]}' }, 'minutes');
    expect((await declaredChecks(cwd, 'HEAD')).checks).toEqual([{ name: 'test', run: 'npm test', minutes: 15, reuse: 48 }, { name: 'lint', run: 'npm run lint', reuse: false }]);
    for (const field of ['"minutes":0', '"minutes":1441', '"minutes":1.5', '"reuse":true', '"reuse":0', '"reuse":169', '"reuse":1.5']) {
      const bad = await fixtureRepo({ [DECLARATION]: `{"checks":[{"name":"test","run":"npm test",${field}}]}` }, 'bad-minutes');
      expect((await declaredChecks(bad, 'HEAD')).source, field).toBe('malformed');
    }
    const suite = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"suite","run":"make check","minutes":90}]}' }, 'long-minutes');
    expect((await declaredChecks(suite, 'HEAD')).checks.map(checkLimitMs)).toEqual([5_400_000]);
    expect([checkLimitMs({ minutes: 15 }), checkLimitMs({})]).toEqual([900_000, 300_000]);
  });

  it('runs a repo’s checks one after another, never side by side', async () => {
    // Each holds a lock for a moment: run at once, the second finds it taken and fails.
    const hold = 'mkdir held.lock && sleep 0.3 && rmdir held.lock';
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'one', run: hold }, { name: 'two', run: hold }, { name: 'three', run: hold }]) }, 'in-turn');
    const ran = await repoChecks(cwd, 'HEAD', unjailed());
    expect(ran.map((c) => [c.name, c.ok])).toEqual([['one', true], ['two', true], ['three', true]]);
  });

  it('reads a declaration, and an explicit empty one is a declaration', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'unit', run: 'true' }]) }, 'declared');
    expect(await declaredChecks(cwd, 'HEAD')).toMatchObject({ source: 'declared', checks: [{ name: 'unit', run: 'true' }] });
    const empty = await fixtureRepo({ [DECLARATION]: '{"checks":[]}' }, 'empty');
    expect((await declaredChecks(empty, 'HEAD')).source).toBe('declared');
  });

  // Row 41 (2026-10-01): nothing to run used to be a failed gate, so the first task committed `{"checks": []}` onto
  // the person's branch under their name to get past it. Nothing to run is an honest state: it holds, and says so.
  it('holds where nothing is declared and nothing can run — `none`, with a note; only a declaration it cannot read is `malformed`, and never rewritten', async () => {
    const bare = await fixtureRepo({ 'README.md': 'hi' }, 'bare');
    execFileSync('git', ['-C', bare, 'rm', '-q', DECLARATION]);
    commitAll(bare, 'nothing declared');
    const none = await declaredChecks(bare, 'HEAD');
    expect(none.source).toBe('none');
    expect(none.note).toBe('no checks declared in .briefy.json, so Briefy runs none of this project’s tests before work lands and checks only the commit and its summary; /checks ci has your agent declare them');
    expect(contractHolds(none)).toBe(true);
    const broken = await fixtureRepo({ [DECLARATION]: '{"checks": "yes"}' }, 'broken');
    const d = await declaredChecks(broken, 'HEAD');
    expect(d.source).toBe('malformed');
    expect(d.note).toContain(DECLARATION);
    expect(contractHolds(d)).toBe(false);
    // The developer's own file, wrong: theirs to fix — adding a check refuses rather than overwrites it.
    const refused = await addDeclaredCheck(broken, { name: 'unit', run: 'true' });
    expect(!refused.ok && refused.error).toContain('fix it');
    expect(execFileSync('git', ['-C', broken, 'show', `HEAD:${DECLARATION}`], { encoding: 'utf8' })).toBe('{"checks": "yes"}');
  });

  /** The fixture's declaration removed and committed away: the undeclared case these tests need. */
  const undeclared = async (files: Record<string, string>, name: string): Promise<string> => {
    const cwd = await fixtureRepo(files, name);
    if (existsSync(join(cwd, DECLARATION))) {
      execFileSync('git', ['-C', cwd, 'rm', '-q', DECLARATION]);
      commitAll(cwd, 'nothing declared');
    }
    return cwd;
  };

  // Briefy guesses no check from a repo's files: a red test script nobody declared runs nowhere and blocks nothing, and
  // the note says how to declare it.
  it('runs nothing and blocks nothing where no .briefy.json declares a check, whatever the repo’s files hold', async () => {
    const node = await undeclared({ 'package.json': JSON.stringify({ scripts: { test: 'exit 1' } }), Makefile: 'test:\n\texit 1\n' }, 'node');
    expect(await declaredChecks(node, 'HEAD')).toEqual({ checks: [], source: 'none', note: NONE_DECLARED });
    expect(contractHolds(await declaredChecks(node, 'HEAD'))).toBe(true);
    expect(await repoChecks(node, 'HEAD', unjailed())).toEqual([]);
    expect(await vouchingFor(node, null)).toEqual({ declared: 0, added: [] });
  });

  // HEAD's declaration reads, and the one in the checkout is mid-edit: read as empty, it was written over.
  it('writes nothing over a declaration in the checkout that it cannot read', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: '{"checks":[],"policy":"mine"}' }, 'mid-edit');
    for (const edit of ['{"checks": [', '["not", "an object"]']) {
      writeFileSync(join(cwd, DECLARATION), edit);
      const refused = await addDeclaredCheck(cwd, UNIT);
      expect(!refused.ok && refused.error).toContain('nothing was written over it');
      expect(readFileSync(join(cwd, DECLARATION), 'utf8')).toBe(edit);
    }
  });

  it('keeps every key of the declaration it adds to, and adds nothing over an edit not yet committed', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"lint","run":"true","mine":1}],"other":2}' }, 'grown');
    expect((await addDeclaredCheck(cwd, UNIT)).ok).toBe(true);
    const grown = readFileSync(join(cwd, DECLARATION), 'utf8');
    expect(JSON.parse(grown)).toEqual({ checks: [{ name: 'lint', run: 'true', mine: 1 }, UNIT], other: 2 });
    const edit = grown.replace('"other": 2', '"other": 3');
    writeFileSync(join(cwd, DECLARATION), edit);
    const refused = await addDeclaredCheck(cwd, { name: 'types', run: 'true' });
    expect(!refused.ok && refused.error).toContain('changes not yet committed');
    expect([readFileSync(join(cwd, DECLARATION), 'utf8'), execFileSync('git', ['-C', cwd, 'show', `HEAD:${DECLARATION}`], { encoding: 'utf8' })]).toEqual([edit, grown]);
  });

  it('refuses a folder with no git repo in one plain sentence, never the command it ran', async () => {
    const dir = await tempDir();
    const r = await addDeclaredCheck(dir, UNIT);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toBe('briefy could not set its name for commits in this project: this folder is not a git project yet — /init sets one up');
  });

  it('commits through the repo’s own hooks in your folder, and through none in a checkout Briefy cut, unasked', async () => {
    const { repo, w } = await workedCheckout();
    const marker = join(await tempDir(), 'FIRED');
    writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    writeFileSync(join(repo, 'yours.txt'), 'yours');
    expect([(await commitOnly(repo, ['yours.txt'], 'yours')).ok, existsSync(marker)]).toEqual([true, true]);
    rmSync(marker);
    writeFileSync(join(w.path, 'its.txt'), 'its');
    const made = await commitOnly(w.path, ['its.txt'], 'its');
    expect([made.ok && made.value === head(w.path), existsSync(marker)]).toEqual([true, false]);
  });

  it('gives a repo without an author a local Briefy identity for its declaration and workers', async () => {
    const cwd = await undeclared({ 'README.md': 'hi' }, 'no-author');
    execFileSync('git', ['-C', cwd, 'config', '--local', 'user.name', '']);
    execFileSync('git', ['-C', cwd, 'config', '--local', 'user.email', '']);
    const r = await addDeclaredCheck(cwd, UNIT);
    expect(r.ok).toBe(true);
    expect(author(cwd)).toBe('briefy <briefy@localhost>');
    execFileSync('git', ['-C', cwd, 'commit', '--allow-empty', '-qm', 'a worker can commit']);
    expect(author(cwd)).toBe('briefy <briefy@localhost>');
  });

  it('copies an effective identity into the repo before a worker loses its home config', async () => {
    const cwd = await undeclared({ 'README.md': 'hi' }, 'global-author');
    execFileSync('git', ['-C', cwd, 'config', '--local', '--unset-all', 'user.name']);
    execFileSync('git', ['-C', cwd, 'config', '--local', '--unset-all', 'user.email']);
    const global = join(cwd, 'briefy-test-global.gitconfig');
    const empty = join(cwd, 'briefy-test-empty.gitconfig');
    await writeFile(global, '[user]\nname = Global Test\nemail = global@test.invalid\n');
    await writeFile(empty, '');
    const beforeGlobal = process.env['GIT_CONFIG_GLOBAL'];
    const beforeSystem = process.env['GIT_CONFIG_NOSYSTEM'];
    process.env['GIT_CONFIG_GLOBAL'] = global;
    process.env['GIT_CONFIG_NOSYSTEM'] = '1';
    try {
      const r = await addDeclaredCheck(cwd, UNIT);
      expect(r.ok).toBe(true);
    } finally {
      if (beforeGlobal === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
      else process.env['GIT_CONFIG_GLOBAL'] = beforeGlobal;
      if (beforeSystem === undefined) delete process.env['GIT_CONFIG_NOSYSTEM'];
      else process.env['GIT_CONFIG_NOSYSTEM'] = beforeSystem;
    }
    expect(execFileSync('git', ['-C', cwd, 'config', '--local', '--get', 'user.name'], { encoding: 'utf8' }).trim()).toBe('Global Test');
    expect(execFileSync('git', ['-C', cwd, 'config', '--local', '--get', 'user.email'], { encoding: 'utf8' }).trim()).toBe('global@test.invalid');
    execFileSync('git', ['-C', cwd, 'commit', '--allow-empty', '-qm', 'a jailed worker can commit'], { env: { ...process.env, HOME: join(cwd, 'worker-home'), GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' } });
    expect(author(cwd)).toBe('Global Test <global@test.invalid>');
  });

  it('reads the declaration at the base commit, never from the branch that edited it', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'real', run: 'false' }]) }, 'base');
    const base = head(cwd);
    await writeFile(join(cwd, DECLARATION), declarationText([{ name: 'rewritten', run: 'true' }]));
    commitAll(cwd, 'the task rewrites the gate');
    expect((await declaredChecks(cwd, base)).checks).toEqual([{ name: 'real', run: 'false' }]);
    expect((await declaredChecks(cwd, 'HEAD')).checks[0]?.name).toBe('rewritten');
  });

  // 2026-10-14: #192, #195 and #200 forked before c2f284fa scoped the test check on main, and still ran the full
  // fifteen-minute suite read at their base.
  it('reads a task based before a checks change at the tip of the branch it lands on, and at its base where that branch is missing', async () => {
    const full = { name: 'test', run: 'npm test', minutes: 15 };
    const scoped = { ...full, scoped: 'vitest run {tests}', of: ['.ts'] };
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([full]) }, 'lands-on');
    const landing = execFileSync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
    const base = head(cwd);
    execFileSync('git', ['-C', cwd, 'branch', 'feat/task']);
    await writeFile(join(cwd, DECLARATION), declarationText([scoped]));
    commitAll(cwd, 'scope the test check');
    execFileSync('git', ['-C', cwd, 'checkout', '-q', 'feat/task']);
    await writeFile(join(cwd, DECLARATION), declarationText([{ name: 'test', run: 'true' }]));
    commitAll(cwd, 'the task rewrites the gate');
    const lease = { worktree: { path: cwd, base } };
    const tip = execFileSync('git', ['-C', cwd, 'rev-parse', landing], { encoding: 'utf8' }).trim();
    expect(await taskChecks(lease, { landsOn: landing })).toEqual({ ok: true, value: { ref: tip, checks: [scoped] } });
    expect(await taskChecks(lease, { landsOn: 'gone' })).toEqual({ ok: true, value: { ref: base, checks: [full] } });
    expect(await taskChecks(lease, { landsOn: null })).toEqual({ ok: true, value: { ref: base, checks: [full] } });
    expect(await taskChecks(lease, undefined)).toEqual({ ok: true, value: { ref: base, checks: [full] } });
  });

  /** A goal's branch off `cwd`'s, where its first part commits `checks`; answers where a later part starts. */
  const partOne = async (cwd: string, checks: readonly { readonly name: string; readonly run: string }[]): Promise<string> => {
    execFileSync('git', ['-C', cwd, 'branch', 'briefy/goal-1']);
    execFileSync('git', ['-C', cwd, 'checkout', '-q', 'briefy/goal-1']);
    await writeFile(join(cwd, DECLARATION), declarationText(checks));
    commitAll(cwd, 'part 1 edits the declaration');
    const partBase = head(cwd);
    execFileSync('git', ['-C', cwd, 'checkout', '-q', '-']);
    return partBase;
  };

  it('reads a goal’s later part at the goal’s fork where the project declared no checks, so an earlier part’s are not the project’s', async () => {
    const cwd = await fixtureRepo({ 'README.md': 'shop\n' }, 'goal-fork');
    const fork = head(cwd);
    const partBase = await partOne(cwd, [{ name: 'mine', run: 'false' }]);
    const lease = { worktree: { path: cwd, base: partBase, repo: cwd } };
    expect(await taskChecks(lease, { landsOn: null, goalId: 'g1' })).toEqual({ ok: true, value: { ref: fork, checks: [] } });
    // A task of no goal is read as ever: at its base.
    expect(await taskChecks(lease, { landsOn: null })).toEqual({ ok: true, value: { ref: partBase, checks: [{ name: 'mine', run: 'false' }] } });
  });

  it('reads a goal’s later part at its base, as ever, where the goal’s fork declared checks: a command an earlier part moved is the one it runs', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'test', run: 'npm test' }]) }, 'goal-declared');
    const partBase = await partOne(cwd, [{ name: 'test', run: 'npm test -- tests/' }]);
    expect(await taskChecks({ worktree: { path: cwd, base: partBase, repo: cwd } }, { landsOn: null, goalId: 'g1' })).toEqual({ ok: true, value: { ref: partBase, checks: [{ name: 'test', run: 'npm test -- tests/' }] } });
  });

  // The review of #218: a git that failed read the checks at the base, and nothing said so.
  it('refuses in git’s own words, never the base, where git failed to read the landing branch', async () => {
    const r = await taskChecks({ worktree: { path: await tempDir(), base: 'abc123' } }, { landsOn: 'main' });
    expect(r.ok ? r.value : r.error).toMatch(/^checks not read: .*not a git repository/s);
  });
});

// P16 — the same file carries how heavy a worker this repo wants. It is read apart from the checks: a repo that
// declares one and a repo that declares neither are both fully declared, and a word we do not have is not a
// refusal — `policy` decides *which* worker takes a task, never whether one may.
describe('the repo\'s worker policy', () => {
  it('reads the declared word, defaults to balanced, and never lets a bad one stop work', async () => {
    const light = await fixtureRepo({ [DECLARATION]: '{"checks":[],"policy":"light"}' }, 'p-light');
    expect(await declaredPolicy(light)).toBe('light');
    const full = await fixtureRepo({ [DECLARATION]: '{"checks":[],"policy":"full"}' }, 'p-full');
    expect(await declaredPolicy(full)).toBe('full');
    const silent = await fixtureRepo({ [DECLARATION]: '{"checks":[]}' }, 'p-silent');
    expect(await declaredPolicy(silent)).toBe('balanced');
    const wrong = await fixtureRepo({ [DECLARATION]: '{"checks":[],"policy":"featherweight"}' }, 'p-wrong');
    expect(await declaredPolicy(wrong)).toBe('balanced');
  });

  it('leaves the checks contract exactly as it was — a policy beside them declares them still', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"unit","run":"true"}],"policy":"light"}' }, 'p-both');
    expect(await declaredChecks(cwd, 'HEAD')).toMatchObject({ source: 'declared', checks: [{ name: 'unit', run: 'true' }] });
  });
});

// The same file carries the standing rules the **team** ships with the repo, in the grammar the user
// types into briefy. They are committed, so a second developer inherits them without being told, and they meet
// the same judge a rule in memory does: there is one table, and this is a repo putting rows into it.
describe('the repo\'s own standing rules', () => {
  it('reads every declared line as it was written', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: '{"checks":[],"ask":["never merge to main","ask me before deploy to production","keep functions short"]}' }, 'ask-declared');
    expect((await declaredSelf(cwd)).ask).toEqual(['never merge to main', 'ask me before deploy to production', 'keep functions short']);
    // …and the checks beside them are declared exactly as they were.
    expect(await declaredChecks(cwd, 'HEAD')).toMatchObject({ source: 'declared' });
  });

  it('is absent, empty or malformed without costing the repo anything', async () => {
    expect((await declaredSelf(await fixtureRepo({ [DECLARATION]: '{"checks":[]}' }, 'ask-silent'))).ask).toEqual([]);
    expect((await declaredSelf(await fixtureRepo({ [DECLARATION]: '{"checks":[],"ask":[]}' }, 'ask-empty'))).ask).toEqual([]);
    expect((await declaredSelf(await fixtureRepo({ [DECLARATION]: 'not json at all' }, 'ask-bad'))).ask).toEqual([]);
    expect((await declaredSelf(await fixtureRepo({ 'package.json': '{}' }, 'ask-none'))).ask).toEqual([]);
  });
});

// Task #83 (2026-09-24): the verifier ran the branch's 13 vitest tests as the gate, green, and the take said
// "nothing mechanical vouches" a moment later — it read the empty declaration alone.
describe('what vouches for a branch', () => {
  // A worker's own check in a repo with no declaration could only print "all good": it is named, never counted.
  it('is the declaration of the branch it lands on, never what the branch declared itself, which is named apart', async () => {
    const empty = await fixtureRepo({ [DECLARATION]: '{"checks":[]}' }, 'vouch');
    execFileSync('git', ['-C', empty, 'checkout', '-qb', 'feat/app']);
    await writeFile(join(empty, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    commitAll(empty, 'the app');
    // A script the branch brought and never declared is no check: Briefy guesses none.
    expect(await vouchingFor(empty, 'feat/app')).toEqual({ declared: 0, added: [] });
    await writeFile(join(empty, DECLARATION), declarationText([{ name: 'test', run: 'npm run -s test' }]));
    commitAll(empty, 'declare the app’s test');
    execFileSync('git', ['-C', empty, 'checkout', '-q', '-']);
    expect(await vouchingFor(empty, 'feat/app')).toEqual({ declared: 0, added: ['test'] });
    expect(await vouchingFor(empty, null)).toEqual({ declared: 0, added: [] });
    const declared = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'unit', run: 'true' }, { name: 'lint', run: 'true' }]) }, 'vouch-declared');
    expect(await vouchingFor(declared, 'HEAD')).toEqual({ declared: 2, added: [] });
  });
});

// §1.51: a task's gate is read in its own checkout, whose `.git` the worker can point at a repo of its own — and a
// read as plain as `git show` there runs whatever that repo's config names (a promisor it "fetches" a blob from).
describe('the checks read in a task’s checkout', () => {
  it('are read through Briefy’s own git dir, never through a .git the worker pointed elsewhere', async () => {
    const { w, fired } = await bentCheckout();
    const declared = await declaredChecks(w.path, 'HEAD');
    expect(fired()).toBe(false);
    expect(declared.checks).toEqual([]);
  });
});

// 2026-10-14: at load 64 to 85 the whole-repo checks hit their caps and refused #188 and #190.
describe('a check’s scoped form', () => {
  const lint = { name: 'lint', run: 'npm run lint', scoped: 'eslint {files}', of: ['.ts'] };

  it('is read beside the full form; one without {files} is malformed, and a check with none is unchanged', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([lint, { name: 'typecheck', run: 'tsc' }]) }, 'scoped');
    expect((await declaredChecks(cwd, 'HEAD')).checks).toEqual([lint, { name: 'typecheck', run: 'tsc' }]);
    const bad = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"lint","run":"npm run lint","scoped":"eslint ."}]}' }, 'no-files');
    expect(await declaredChecks(bad, 'HEAD')).toMatchObject({ source: 'malformed', checks: [] });
  });

  const none = (): boolean => false;

  onHost('takes the changed paths it can use, each one shell word, never an option', () => {
    expect(scopedRun(lint, ['src/a.ts', "it's.ts", '-rf.ts', 'README.md'], none)).toEqual({ run: "eslint 'src/a.ts' 'it'\\''s.ts' './-rf.ts'", files: ['src/a.ts', "it's.ts", '-rf.ts'] });
    expect(execFileSync('/bin/sh', ['-c', (scopedRun({ ...lint, scoped: 'printf "%s|" {files}' }, ["it's.ts", '-rf.ts'], none)?.run ?? '')]).toString()).toBe("it's.ts|./-rf.ts|");
  });

  it('is nothing to run where no changed path fits, and the full form where git could not say or none is declared', () => {
    expect(scopedRun(lint, ['README.md'], none)).toBeNull();
    expect(scopedRun(lint, null, none)).toEqual({ run: 'npm run lint', files: [] });
    expect(scopedRun({ name: 'typecheck', run: 'tsc' }, ['src/a.ts'], none)).toEqual({ run: 'tsc', files: [] });
  });

  // 2026-10-14: `vitest related --passWithNoTests` on a task's eight changed files, checks.test.ts among them, said
  // `No test files found` and exited 0. `{tests}` picks them itself: a changed test, and each changed source's own.
  const test = { name: 'test', run: 'npm test', scoped: 'vitest run {tests}', of: ['.ts'] };

  it('takes a changed test file itself, and beside each changed source its own test where it is on the disk', () => {
    const disk = new Set(['src/a.test.ts', 'src/b.test.ts']);
    const on = (path: string): boolean => disk.has(path);
    expect(testsOf(['src/a.ts', 'src/a.test.ts', 'src/b.ts', 'src/c.ts', 'src/d.spec.ts', '.eslintrc', 'Makefile'], on)).toEqual(['src/a.test.ts', 'src/b.test.ts', 'src/d.spec.ts']);
    expect(scopedRun(test, ['src/b.ts', 'README.md'], on)).toEqual({ run: "vitest run 'src/b.test.ts'", files: ['src/b.test.ts'] });
    expect(scopedRun(test, ['src/c.ts'], on)).toBeNull();
  });

  it('runs checks.test.ts for a change to checks.ts, by this repo’s own declaration', () => {
    const declared = declarationOf(readFileSync(DECLARATION, 'utf8'))?.checks.find((c) => c.name === 'test');
    expect(declared?.scoped).toContain('{tests}');
    expect(declared?.scoped).not.toContain('passWithNoTests');
    const form = declared === undefined ? null : scopedRun(declared, ['src/harness/checks.ts', 'src/harness/verify-scope.ts', '.briefy.json'], existsSync);
    expect(form?.files).toEqual(['src/harness/checks.test.ts']);
    expect(form?.run).toBe("bun --bun node_modules/vitest/vitest.mjs run --configLoader runner 'src/harness/checks.test.ts'");
    // Changed on purpose (2026-10-28): `npm test` runs the suite through `near.mts suite`, the browser lane after the rest,
    // on the one vitest form near.mts holds — the same the scoped form above runs.
    expect(JSON.parse(readFileSync('package.json', 'utf8'))).toMatchObject({ scripts: { test: 'bun scripts/near.mts suite' } });
    expect(readFileSync('scripts/near.mts', 'utf8')).toContain("const VITEST = ['--bun', 'node_modules/vitest/vitest.mjs', 'run', '--configLoader', 'runner'];");
  });

  // 2026-10-14: #195 changed a worker and legs.ts and broke parking.test.ts, which no `{tests}` pick runs;
  // `vitest related` follows the imports to it. The wider form runs after the scoped one.
  const wide = { ...test, wider: 'vitest related --run {files}' };

  it('gives a wider form the changed paths it can use, quoted, or nothing where it has none to take', () => {
    expect(widerRun(wide, ['src/a.ts', "it's.ts", 'README.md'])).toEqual({ run: "vitest related --run 'src/a.ts' 'it'\\''s.ts'", files: ['src/a.ts', "it's.ts"] });
    expect(widerRun(test, ['src/a.ts'])).toBeNull();
    expect(widerRun(wide, null)).toBeNull();
    expect(widerRun(wide, ['README.md'])).toBeNull();
  });

  it('reads a wider form beside the scoped one, and refuses one without {files}', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([wide]) }, 'wider');
    expect((await declaredChecks(cwd, 'HEAD')).checks).toEqual([wide]);
    const bad = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"test","run":"npm test","scoped":"vitest run {tests}","wider":"vitest related --run"}]}' }, 'wider-bad');
    expect((await declaredChecks(bad, 'HEAD')).source).toBe('malformed');
  });

  // S75: `vitest related` followed every import, and one change to checks.ts reached 579 test files. The nearest tests
  // are now selected once, with the scoped pass's own (`select`), so no file runs twice and no `wider` pass is left.
  it('selects the nearest related tests to the changed files once, to a budget, by this repo’s own declaration', () => {
    const declared = declarationOf(readFileSync(DECLARATION, 'utf8'))?.checks;
    const t = declared?.find((c) => c.name === 'test');
    expect([t?.select, t?.wider]).toEqual(['bun scripts/near.mts select --daemon-loop {files}', undefined]);
    expect(declared?.every((c) => c.covers !== undefined)).toBe(true);
    // workflows.test.ts reads .github/workflows: a task that changes only a workflow still runs the tests.
    expect(t === undefined ? null : covered(t, ['.github/workflows/ci.yml'])).toBe(true);
    expect(declared?.find((c) => c.name === 'typecheck')).toMatchObject({ name: 'typecheck', run: 'npm run -s typecheck' });
  });

  // 2026-10-20: #888 changed docs, no path of the repo's code, and ran typecheck, dup, knip, product and skills.
  it('covers a touched path by its globs — `*` inside a folder, `**` across them — and covers every file where it declares none', () => {
    const c = { name: 'dup', run: 'jscpd', covers: ['src/**', 'scripts/*.mts', '.jscpd.json', '.*-plugin/**'] };
    expect(['src/a.ts', 'src/deep/er/b.ts', 'scripts/near.mts', '.jscpd.json', '.x-plugin/plugin.json'].map((p) => covered(c, [p]))).toEqual([true, true, true, true, true]);
    expect(['docs/a.md', 'scripts/deep/x.mts', 'srcs/a.ts', 'README.md'].map((p) => covered(c, [p]))).toEqual([false, false, false, false]);
    expect(covered(c, ['README.md', 'src/a.ts'])).toBe(true);
  });

  it('is covered by a deleted file and by both names of a rename, never by a task that touched nothing, and always where git could not say', () => {
    const c = { name: 'dup', run: 'jscpd', covers: ['src/**'] };
    // A task that renamed docs/a.md to src/a.md touched both names; a deleted src file is a path in the diff like any.
    expect([covered(c, ['docs/a.md', 'src/a.md']), covered(c, ['src/gone.ts'])]).toEqual([true, true]);
    expect([covered(c, []), covered({ name: 'typecheck', run: 'tsc' }, []), covered({ name: 'typecheck', run: 'tsc' }, ['x'])]).toEqual([false, false, true]);
    expect([covered(c, null), covered({ name: 'typecheck', run: 'tsc' }, null)]).toEqual([true, true]);
  });

  it('reads `covers` and `select` beside the scoped form, and refuses a `select` without {files}', async () => {
    const selecting = { ...test, select: 'near select {files}', covers: ['src/**'] };
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([selecting]) }, 'select');
    expect((await declaredChecks(cwd, 'HEAD')).checks).toEqual([selecting]);
    const bad = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"test","run":"npm test","scoped":"vitest run {tests}","select":"near select"}]}' }, 'select-bad');
    expect((await declaredChecks(bad, 'HEAD')).source).toBe('malformed');
  });

  it('writes a scoped form with exactly the files it is given, quoted', () => {
    expect(scopedWith('vitest run {tests}', ['src/a.test.ts', "it's.test.ts"])).toEqual({ run: "vitest run 'src/a.test.ts' 'it'\\''s.test.ts'", files: ['src/a.test.ts', "it's.test.ts"] });
  });

  it('is read with {tests} in place of {files}, and refused with neither', async () => {
    const cwd = await fixtureRepo({ [DECLARATION]: declarationText([test]) }, 'tests');
    expect((await declaredChecks(cwd, 'HEAD')).checks).toEqual([test]);
    const bad = await fixtureRepo({ [DECLARATION]: '{"checks":[{"name":"test","run":"npm test","scoped":"vitest run"}]}' }, 'no-tests');
    expect((await declaredChecks(bad, 'HEAD')).source).toBe('malformed');
  });
});
