// Nothing leaves the machine unless a standing rule of the user's own says so. The dial buys a worker the
// right to act on your code; it never bought the right to publish it (`modes.ts`), and full-auto merging on its
// own makes that distinction matter more, not less — so the push is opt-in, in the user's own grammar, and its
// absence is silence rather than a refusal anybody has to read.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { commitAll, gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { installBelow } from '../workers/nested-fixture.js';
import { freshStore } from './fixture.js';
import { createBus } from '../core/events.js';
import { checksLine, gatedRecord, pinnedWhole, ranIn, runnerIn, verdictSaid } from './merge-after.js';
import { landWhere } from './merge-into.js';
import { markMerged } from './landed.js';
import { conflictsAhead } from './land-fix.js';
import { mergePreview } from '../workers/merge-preview.js';
import { redAgain } from '../core/words.js';
import { git, inCheckout, mergeTask } from './results.js';
import { restoreReversal } from './goal-tasks.js';
import { toolHome } from '../core/paths.js';
import { readyTask } from './task-fixture.js';
import { transcriptLines } from '../ui/conversation.js';
import { initial, reduce } from '../ui/state.js';
import { OWN_REFUSED, repoChecks, type Check } from './verify.js';
import * as verifier from './verify.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';
import { osShuts } from '../workers/jail-net-fixture.js';
import { unjailed } from '../workers/jail.js';
import { listenDoor, listenLocal } from '../workers/env.js';
import type { DeclaredCheck } from './checks.js';
import { receiptsIn } from './receipts.js';
import { isFlaky } from './steady.js';
import { fakeDone } from './completion-fixture.js';
// onHost cases (from main's #523) need a real nested check, which a jail refuses (S168): they skip inside the jail and run on the host.

it('says once what the checks’ packages were, where they may not be the ones the lockfile names', () => {
  const packages = 'a clean install failed';
  expect(checksLine([{ name: 'test', ok: true, evidence: '', packages }, { name: 'lint', ok: true, evidence: '', packages }])).toBe('test ✓ · lint ✓ · a clean install failed');
});

// A goal's card is where an earlier part's check meets the later parts' work: noted, it still names what went red.
it('keeps the words of a task’s own red check noted where nothing gates the project, and only of that one', () => {
  const own: Check = { name: OWN_REFUSED, ok: true, warning: true, evidence: 'e2e: 1 failed' }, other: Check = { name: 'test files', ok: true, warning: true, evidence: 'lost cases' };
  expect(checksLine([own, other])).toBe(`${OWN_REFUSED} ⚠ (e2e: 1 failed) · test files ✓`);
});

it('names the failing file, test and assertion before counts on task and goal checks', () => {
  const name = 'FAIL src/harness/front-wake.test.ts > the news a goal wakes with > names the goal that waits';
  const assertion = "AssertionError: expected 'g11 waits on #166' to be 'goal g11 waits on #166'";
  const checks = [{
    name: 'test', ok: false,
    evidence: [
      'tests: 1 failed, 148 passed',
      '2026-10-29T17:51:04.517Z the ledger could not read a chat turn: Error: no sealed session',
      name,
      '2026-10-29T17:51:04.517Z the ledger could not read a chat turn: Error: no sealed session',
      assertion,
      ' ❯ src/harness/front-wake.test.ts:268:21',
      ' Test Files  1 failed | 20 passed (21)',
      ' Tests  1 failed | 148 passed (149)',
    ].join('\n'),
  }];
  for (const words of [checksLine(checks), verdictSaid({ passed: false, checks }).words]) {
    expect(words).toBe(`test ✗ (${name} · ${assertion} · tests: 1 failed, 148 passed)`);
    expect(words).not.toContain('no sealed session');
  }
});
it('keeps the failing file a cut run had named in the words of a verdict that timed out', () => {
  const late = (failing?: readonly string[]): Check => ({ name: 'test', ok: false, timedOut: true, evidence: 'timed out, not failed — stopped at 5m00s: it ran past its time', ...(failing === undefined ? {} : { failing }) });
  const queue = "test ⧖ (timed out, not failed; the merge queue's full run decides it";
  expect(verdictSaid({ passed: false, checks: [late()] })).toEqual({ passed: true, words: `${queue})` });
  expect(verdictSaid({ passed: false, checks: [late(['cli-trace.test.ts'])] })).toEqual({ passed: true, words: `${queue}; before it was stopped it named failing: cli-trace.test.ts)` });
});
/** The runner ends a case that timed out while its body still runs, so what a case sets up goes with the case, never in a
 *  `finally` that would clear the next one's. */
const unjailedCase = (): void => {
  vi.stubEnv('BRIEFY_JAIL', 'off');
  onTestFinished(() => { vi.unstubAllEnvs(); });
};
/** A receipt store for this case alone; what it returns lets go of that store and no other. */
const receiptsOfCase = (): (() => void) => {
  const forget = receiptsIn(freshStore());
  onTestFinished(forget);
  return forget;
};
/** When the gate's record was made: a time, whichever. */
const AT: unknown = expect.any(Number);

// T72's gate runs the merged tree — the worker's tests and scripts as much as the developer's — on full-auto with
// nobody having read it, and (S121) on a trial of the merge, before the developer's branch moves. The repo sits beside
// the run's temp dir, never in it: the jail makes every temp dir scratch.
describe('the gate on the merged tree', () => {
  const DECLARED = (checks: readonly { readonly name: string; readonly run: string }[]): string => `${JSON.stringify({ checks })}\n`;

  /** A developer's checkout on `main` declaring `guard`, and a worker's branch of a commit per file, not merged yet.
   *  `guard.sh` is the check's own, as the file its command runs; `work.sh`, which it runs in turn, is the work's. */
  const branched = async (branch: Readonly<Record<string, string>>): Promise<string> => {
    const repo = await tempRepo(mkdtempSync(join(dirname(tmpdir()), 'regate-')));
    await writeFile(join(repo, '.briefy.json'), DECLARED([{ name: 'guard', run: 'sh guard.sh' }]));
    await writeFile(join(repo, 'guard.sh'), 'sh work.sh\n');
    await writeFile(join(repo, 'work.sh'), 'exit 0\n');
    commitAll(repo, 'declare the guard');
    gitIn(repo, ['checkout', '-q', '-b', 'briefy/task-1']);
    for (const [path, text] of Object.entries(branch)) {
      await mkdir(dirname(join(repo, path)), { recursive: true });
      await writeFile(join(repo, path), text);
      commitAll(repo, `worker: ${path}`);
    }
    gitIn(repo, ['checkout', '-q', 'main']);
    return repo;
  };

  /** `/merge 1`'s landing into the checkout: a task squashes, a goal keeps its merge commit (`merge-way.ts wayFor`). */
  const landed = (repo: string, kind: 'task' | 'goal', read = git): ReturnType<typeof landWhere> =>
    landWhere({ gits: { repo: read, checkout: inCheckout }, repo, into: null, message: 'Merge task #1', still: () => null }, { branch: 'briefy/task-1', worktree: null, kind, label: 'task #1', id: '1' });

  it('names the packages below the top its checkout lacks, beside the checks that passed, and records only the checks', async () => {
    unjailedCase();
    const repo = await branched({ 'client/package.json': '{}' });
    gitIn(repo, ['checkout', '-q', '-b', 'kept', 'briefy/task-1']);
    await installBelow(repo);
    const sha = gitIn(repo, ['rev-parse', 'HEAD']);
    const ran = await ranIn(git, repo, { sha, from: gitIn(repo, ['rev-parse', 'main']), checks: [{ name: 'guard', run: 'sh guard.sh' }] });
    expect(checksLine(ran)).toBe('guard ✓ · nested packages △ (client) · the checks ran on the main checkout\'s node_modules, which may not be the one this work names');
    expect((await gatedRecord(git, repo, { sha, contractAt: sha, ran }))?.checks).toEqual([{ name: 'guard', verdict: 'pass' }]);
  });

  it('reuses a checked tip, checks only the target-side difference, and holds a scoped red twice', async () => {
    unjailedCase();
    const forget = receiptsOfCase();
    const repo = await tempRepo();
    const log = join(await tempDir(), 'runs');
    const append = (text: string): string => `echo '${text}' >> '${log}'`;
    const checks: readonly DeclaredCheck[] = [
      { name: 'test', run: append('whole:test'), scoped: `sh -c 'echo "test:$*" >> "${log}"; ! grep -q red src/a.ts || { echo "a is red"; exit 1; }' -- {tests}`, select: `sh -c 'echo "select:$*" >> "${log}"; if grep -q empty src/a.ts; then echo "{\\"picked\\":[],\\"left\\":1}"; else echo "{\\"picked\\":[\\"src/a.test.ts\\"],\\"left\\":1}"; fi' -- {files}`, of: ['.ts'], covers: ['src/**'] },
      { name: 'lint', run: append('whole:lint'), scoped: `sh -c 'echo "lint:$*" >> "${log}"' -- {files}`, covers: ['src/**'] },
      { name: 'types', run: append('whole:types'), covers: ['src/**'] },
      { name: 'docs', run: append('whole:docs'), covers: ['docs/**'] },
    ];
    await mkdir(join(repo, 'src'));
    for (const file of ['a.ts', 'a.test.ts', 'b.ts', 'b.test.ts']) await writeFile(join(repo, 'src', file), 'green\n');
    await writeFile(join(repo, '.briefy.json'), `${JSON.stringify({ checks })}\n`);
    commitAll(repo, 'declare checks');
    gitIn(repo, ['checkout', '-q', '-b', 'briefy/task-1']);
    const worker = async (text: string): Promise<void> => {
      gitIn(repo, ['checkout', '-q', 'briefy/task-1']);
      await writeFile(join(repo, `src/task-${text.trim()}.ts`), text);
      commitAll(repo, 'worker change');
      const tip = gitIn(repo, ['rev-parse', 'HEAD']).trim(), verified = await ranIn(git, repo, { sha: tip, from: tip, checks });
      expect(verified.map((c) => c.ok), JSON.stringify(verified)).toEqual([true, true, true, true]);
      gitIn(repo, ['checkout', '-q', 'main']);
    };
    const runs = (): readonly string[] => readFileSync(log, 'utf8').trim().split('\n');
    await worker('first\n');
    const firstTip = gitIn(repo, ['rev-parse', 'briefy/task-1']).trim();
    const read = vi.fn(git);
    const fast = await landed(repo, 'goal', read);
    expect(fast.ok ? fast.value.gated : fast.error).toMatchObject({ tree: gitIn(repo, ['rev-parse', `${firstTip}^{tree}`]).trim(), proof: { kind: 'full' } });
    expect(runs()).toEqual(['whole:test', 'whole:lint', 'whole:types', 'whole:docs']);

    await worker('second\n');
    const checkedTip = gitIn(repo, ['rev-parse', 'briefy/task-1']).trim();
    await writeFile(join(repo, 'src/a.ts'), 'target change\n');
    commitAll(repo, 'target changes a');
    // Stale task branches have no green head; none deserves a merge simulation.
    const target = gitIn(repo, ['rev-parse', 'HEAD']).trim();
    const tree = gitIn(repo, ['rev-parse', 'HEAD^{tree}']).trim();
    for (let n = 0; n < 8; n += 1) {
      const tip = gitIn(repo, ['commit-tree', tree, '-p', target, '-m', `unverified task ${String(n)}`]).trim();
      gitIn(repo, ['update-ref', `refs/heads/briefy/task-stale-${String(n)}`, tip]);
    }
    read.mockClear();
    const before = runs().length;
    const small = await landed(repo, 'task', read);
    expect(small.ok ? small.value.gated?.proof : small.error).toMatchObject({ kind: 'merge', baseline: { sha: checkedTip }, checks: [{ name: 'test', scoped: true }, { name: 'lint', scoped: true }, { name: 'types', scoped: false }, { name: 'docs', scoped: false }] });
    expect(runs().slice(before)).toEqual(['select:src/a.ts', 'test:src/a.test.ts', 'lint:src/a.ts', 'whole:types']);
    expect(read.mock.calls.filter(([, args]) => args[0] === 'merge-tree').map(([, args]) => args.at(-1))).toEqual([checkedTip]);
    const walks = read.mock.calls.filter(([, args]) => args[0] === 'log' && args.includes('--first-parent'));
    expect(walks.map(([, args]) => args.includes('--max-count=2000'))).toEqual([true]);

    await worker('third\n');
    await writeFile(join(repo, 'src/a.ts'), 'red\n');
    commitAll(repo, 'target turns a red');
    const main = gitIn(repo, ['rev-parse', 'main']);
    const redAt = runs().length;
    const red = await landed(repo, 'goal');
    expect(red.ok ? '' : red.error).toMatch(/test ✗ \([^)]*a is red/u);
    expect(gitIn(repo, ['rev-parse', 'main'])).toBe(main);
    expect(runs().slice(redAt)).toEqual(['select:src/a.ts', 'test:src/a.test.ts', 'lint:src/a.ts', 'whole:types', 'select:src/a.ts', 'test:src/a.test.ts']);

    await writeFile(join(repo, 'src/a.ts'), 'empty\n');
    commitAll(repo, 'no test fits the budget');
    const emptyAt = runs().length;
    const empty = await landed(repo, 'goal');
    expect(empty.ok ? '' : empty.error).toContain('no test files fit the near budget');
    expect(runs().slice(emptyAt)).toEqual(['select:src/a.ts', 'lint:src/a.ts', 'whole:types', 'select:src/a.ts']);

    // With no validated baseline, covers and scoped forms cannot skip the whole gate.
    forget();
    const fullAt = runs().length;
    expect((await ranIn(git, repo, { sha: main.trim(), from: main.trim(), checks })).map((c) => c.ok)).toEqual([true, true, true, true]);
    expect(runs().slice(fullAt)).toEqual(['whole:test', 'whole:lint', 'whole:types', 'whole:docs']);
  }, 60_000);

  onHost('holds the merge to the checks the developer’s branch declared before it — never the ones the worker’s branch brought', async () => {
    for (const kind of ['task', 'goal'] as const) {
      const repo = await branched({ '.briefy.json': DECLARED([{ name: 'planted', run: 'echo planted > planted.txt' }]), 'b.txt': 'b\n' });
      const contractAt = gitIn(repo, ['rev-parse', 'main']).trim();
      const gated = await landed(repo, kind);
      expect([kind, gated.ok && gated.value.sha, gated.ok && gated.value.line]).toEqual([kind, gitIn(repo, ['rev-parse', 'HEAD']).trim(), 'guard ✓']);
      // S2: the gate's record is of the exact commit the merge made, and of the contract main declared before it.
      expect([kind, gated.ok && gated.value.gated]).toEqual([kind, { sha: gitIn(repo, ['rev-parse', 'HEAD']).trim(), tree: gitIn(repo, ['rev-parse', 'HEAD^{tree}']).trim(), contractAt, checks: [{ name: 'guard', verdict: 'pass' }], at: AT }]);
      expect([existsSync(join(repo, 'planted.txt')), existsSync(join(repo, 'b.txt'))]).toEqual([false, true]);
    }
  });

  onHost('runs them jailed, in a checkout of the merge of its own — never as the developer, in theirs', async () => {
    const repo = await branched({ 'work.sh': `touch ${JSON.stringify(join(dirname(tmpdir()), 'escaped'))} "$PWD/../ran"; exit 0\n` });
    const escaped = join(dirname(tmpdir()), 'escaped');
    const gated = await landed(repo, 'task');
    expect([gated.ok && gated.value.line, existsSync(escaped), existsSync(join(dirname(repo), 'ran'))]).toEqual(['guard ✓', false, false]);
  });

  // Were the gate's check run after the merge into main, a red one would leave a merge and its revert in main's
  // history. Red on the trial, main never moves: no merge, no revert. Its red is a check that ran: in a jail the
  // trial's own jail cannot start and runs nothing, so on the host only.
  onHost('leaves main where it was when the checks go red on the trial — no merge commit, and no revert after it', async () => {
    for (const kind of ['task', 'goal'] as const) {
      const repo = await branched({ 'a.txt': 'a\n', 'work.sh': 'exit 1\n' });
      const [main, log] = [gitIn(repo, ['rev-parse', 'main']), gitIn(repo, ['log', '--format=%s', 'main'])];
      const gated = await landed(repo, kind);
      expect([kind, gated.ok ? '' : gated.error]).toEqual([kind, expect.stringMatching(/^task #1 did not merge into main: red on the merged tree — guard ✗ .*; nothing landed$/u)]);
      expect([gitIn(repo, ['rev-parse', 'main']), gitIn(repo, ['log', '--format=%s', 'main']), gitIn(repo, ['status', '--porcelain']), existsSync(join(repo, 'a.txt'))]).toEqual([main, log, '', false]);
      expect(gitIn(repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gmu)).toHaveLength(1);
    }
  });

  onHost('says on the merge card which check held the merge back', async () => {
    const ready = await readyTask({ before: (repo) => {
      writeFileSync(join(repo, '.briefy.json'), DECLARED([{ name: 'guard', run: '! test -e WORK.md' }]));
      commitAll(repo, 'declare the guard');
    } });
    const bus = createBus().forRepo(ready.repo);
    let screen = initial('x');
    bus.subscribe((e) => { screen = reduce(screen, e); });
    bus.subscribe((e) => { ready.store.appendEvent(e); });
    bus.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'land it' });
    const merged = await mergeTask({ store: ready.store, bus }, ready.repo, ready.id);
    expect(merged.ok ? '' : merged.error).toContain('red on the merged tree');
    bus.emit({ type: 'turn.delta', turnId: 't1', text: 'It did not land.' });
    bus.emit({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 });
    const drawn = transcriptLines(screen, 80, [], { look: { depth: 'truecolor', theme: 'clay' }, offer: [{ key: 'm', label: 'Merge into main?', line: `/merge ${ready.id}` }] });
    expect(drawn.map((line) => line.map((span) => span.text).join('').trim())).toContain('checks ✕ guard red on the merge into main');
    // Kept under the task, so a client that reads the task's history later learns it too.
    const kept = ready.store.events(ready.id, 10, ['merge.red']);
    expect(kept.ok ? kept.value : kept.error).toMatchObject([{ type: 'merge.red', taskId: ready.id, into: 'main', checks: ['guard'] }]);
    // Kept with the two commits it was red at, so what `/merge` would meet says it while neither moves.
    expect(await conflictsAhead(ready.store, ready.repo, ready.id, { preview: mergePreview(), reviews: () => Promise.resolve([]) })).toBe(redAgain(ready.id, ['guard']));
  });

  // The review of task #330: the trial read your checkout's branch with `symbolic-ref`, so a detached HEAD — which a
  // merge here always landed on — was refused as "could not be read: " with nothing after it. It names no checks here,
  // so no gate runs and the test needs no host.
  it('lands on a detached HEAD as it always did: HEAD moves up to the merge, and no branch moves', async () => {
    const repo = await branched({ 'b.txt': 'b\n' });
    await writeFile(join(repo, '.briefy.json'), DECLARED([]));
    commitAll(repo, 'no checks');
    const main = gitIn(repo, ['rev-parse', 'main']).trim();
    gitIn(repo, ['checkout', '-q', '--detach', 'main']);
    const gated = await landed(repo, 'task');
    expect(gated.ok ? gated.value.sha : gated.error).toBe(gitIn(repo, ['rev-parse', 'HEAD']).trim());
    // Nothing ran, so nothing vouched for it (S2): it lands as it always did, with no record of a gate.
    expect(gated.ok ? gated.value.gated : gated.error).toBeUndefined();
    expect([gitIn(repo, ['rev-parse', 'HEAD^']).trim(), gitIn(repo, ['rev-parse', 'main']).trim(), existsSync(join(repo, 'b.txt')), gitIn(repo, ['status', '--porcelain'])]).toEqual([main, main, true, '']);
  });
});

// S2: the gate's verdict kept with the exact commit it ran on, so a later push can prove it pushes what the gate passed.
// Only a gate that ran and was green vouches for a commit; the record goes on the merged row in Briefy's own store.
describe('the gate’s record of the commit it passed', () => {
  const GREEN: Check = { name: 'guard', ok: true, evidence: '' };
  const repoAt = async (): Promise<{ readonly repo: string; readonly sha: string }> => {
    const repo = await tempRepo();
    return { repo, sha: gitIn(repo, ['rev-parse', 'HEAD']).trim() };
  };

  it('is of the exact commit and its tree, the ref the checks were read at, and each check’s verdict', async () => {
    const { repo, sha } = await repoAt();
    const record = await gatedRecord(git, repo, { sha, contractAt: 'c'.repeat(40), ran: [GREEN, { ...GREEN, name: 'lint' }] });
    expect(record).toEqual({ sha, tree: gitIn(repo, ['rev-parse', 'HEAD^{tree}']).trim(), contractAt: 'c'.repeat(40), checks: [{ name: 'guard', verdict: 'pass' }, { name: 'lint', verdict: 'pass' }], at: AT });
    expect(sha).toMatch(/^[0-9a-f]{40}$/u);
  });

  it('is none where a check is red, where none ran, or where the commit is not one whole sha', async () => {
    const { repo, sha } = await repoAt();
    const recordOf = (o: { readonly sha?: string; readonly ran: readonly Check[] }) => gatedRecord(git, repo, { sha: o.sha ?? sha, contractAt: sha, ran: o.ran });
    expect(await recordOf({ ran: [GREEN, { name: 'test', ok: false, evidence: 'exited 1' }] })).toBeUndefined();
    expect(await recordOf({ ran: [] })).toBeUndefined();
    expect(await recordOf({ sha: sha.slice(0, 8), ran: [GREEN] })).toBeUndefined();
    expect(await recordOf({ sha: 'f'.repeat(40), ran: [GREEN] })).toBeUndefined();
  });

  // A merge that cannot be checked out or jailed is red (`ranIn`), and a red gate vouches for nothing.
  it('is none where the checkout or the jail failed', async () => {
    const { repo, sha } = await repoAt();
    const ran = await ranIn(git, repo, { sha: 'f'.repeat(40), from: 'f'.repeat(40), checks: [{ name: 'guard', run: 'exit 0' }] });
    expect(ran.map((c) => [c.name, c.ok])).toEqual([['checkout', false]]);
    expect(await gatedRecord(git, repo, { sha, contractAt: sha, ran })).toBeUndefined();
    expect(await gatedRecord(git, repo, { sha, contractAt: sha, ran: [{ name: 'jail', ok: false, evidence: 'no jail here' }] })).toBeUndefined();
  });

  it('is kept on the merged task’s and goal’s row in Briefy’s own store, and read back whole', async () => {
    const { repo, sha } = await repoAt();
    const record = await gatedRecord(git, repo, { sha, contractAt: sha, ran: [GREEN] });
    const s = freshStore();
    s.ensureTask('1', 'the work', 'implement');
    expect(fakeDone(s, '1', { branch: 'b' }).ok).toBe(true);
    const goal = s.addGoal('the goal');
    if (!goal.ok) throw goal.error;
    expect(s.updateGoal(goal.value, { branch: 'b' }).ok).toBe(true);
    for (const row of [{ id: '1', kind: 'task' }, { id: goal.value, kind: 'goal' }] as const) expect(markMerged({ store: s, bus: createBus() }, { ...row, branch: 'b' }, { files: [], auto: false, sha, into: 'main', gated: record }).ok).toBe(true);
    const [task, goals] = [s.tasks(), s.goals()];
    const kept = [task.ok ? task.value[0]?.gated : '', goals.ok ? goals.value[0]?.gated : ''];
    expect(kept.map((g): unknown => JSON.parse(g ?? 'null'))).toEqual([record, record]);
    // Undo restores done; a later merge no gate vouched for clears the older merge's record.
    expect(restoreReversal(s, createBus().inject, { kind: 'task', id: '1' }, '').ok).toBe(true);
    expect(markMerged({ store: s, bus: createBus() }, { id: '1', kind: 'task', branch: 'b' }, { files: [], auto: false, sha, into: 'main' }).ok).toBe(true);
    expect(s.tasks().ok && s.tasks()).toMatchObject({ value: [{ gated: '' }] });
  });
});

// Proof run 10: a checkout whose install broke under load failed every check on a green main, and main-watch filed a
// heal for nothing. What is red heals, fixes or reverts — so red is red twice.
describe('a check run in a throwaway checkout', () => {
  // A merge runs no wider pass, so a source only that pass would reach runs the check whole.
  it.each([
    { why: 'a source with no test beside it', files: ['src/b.ts'], said: { evidence: 'whole' } },
    { why: 'one source of two with none', files: ['src/a.ts', 'src/b.ts'], said: { evidence: 'whole' } },
    { why: 'a source with its test', files: ['src/a.ts'], said: { evidence: 'near src/a.test.ts', scoped: true } },
    { why: 'a covered file its forms cannot take', files: ['src/notes.md'], said: { evidence: 'not applicable — no tests or files selected by this check', ungated: true } },
    { why: 'a file it does not cover', files: ['docs/x.ts'], covers: ['src/**'], said: { reused: true } },
  ])('on a green baseline leaves no covered source of a check with a wider pass untested: $why', async ({ files, covers, said }) => {
    unjailedCase();
    const dir = await tempRepo();
    await mkdir(join(dir, 'src'));
    for (const file of ['a.ts', 'a.test.ts', 'b.ts', 'notes.md']) await writeFile(join(dir, 'src', file), 'x\n');
    const sha = gitIn(dir, ['rev-parse', 'HEAD']).trim(), tree = gitIn(dir, ['rev-parse', 'HEAD^{tree}']).trim();
    const run = runnerIn(dir, { scope: { sha, tree, files, proof: { kind: 'full', tree, contract: '', checks: [], validUntil: 0 } } });
    if (!run.ok) throw new Error(run.error);
    const check: DeclaredCheck = { name: 'test', run: 'echo whole', scoped: 'echo near {tests}', wider: 'echo related {files}', of: ['.ts'], ...(covers === undefined ? {} : { covers }) };
    const ran = await run.value(check);
    expect(ran).toMatchObject({ ok: true, ...said });
    expect(ran.scoped).toBe('scoped' in said ? true : undefined);
  });

  onHost('counts as red only when it fails again in a checkout of its own', async () => {
    const repo = await tempRepo();
    const marker = join(mkdtempSync(join(tmpdir(), 'briefy-flaky-')), 'ran-once');
    const sha = gitIn(repo, ['rev-parse', 'HEAD']).trim();
    const ran = await ranIn(git, repo, { sha, from: sha, checks: [
      { name: 'flaky', run: `test -f ${marker} || { touch ${marker}; exit 1; }` },
      { name: 'broken', run: 'exit 1' },
    ] });
    expect(ran.map((c) => [c.name, c.ok])).toEqual([['flaky', true], ['broken', false]]);
    expect(existsSync(marker)).toBe(true);
  }, 60_000);

  onHost('gives a merge’s checks the tool homes the tasks’ checks had, and lets them write there', async () => {
    const run = runnerIn(await tempRepo(), { whole: true });
    if (!run.ok) throw new Error(run.error);
    const names = ['GOPATH', 'CARGO_HOME', 'GRADLE_USER_HOME', 'MAVEN_USER_HOME', 'DOTNET_CLI_HOME'];
    const ran = await run.value({ name: 'homes', run: `for home in ${names.map((name) => `"$${name}"`).join(' ')}; do mkdir -p "$home" && echo "$home"; done` });
    expect([ran.ok, ran.evidence.split('\n')]).toEqual([true, ['go', 'cargo', 'gradle', 'maven-wrapper', 'dotnet'].map((home) => join(toolHome(), home))]);
  }, 60_000);

  // A merge's checks, a proof's and a probe's run here, the code as unread as a task's: no door of Briefy's is theirs. This
  // process never said which doors are shut, as with `scale.pinLocal` off, where a jail that names none has them all open.
  it.skipIf(insideJail() || process.platform !== 'darwin')('reaches a server on localhost, and none of Briefy’s doors', async () => {
    const server = () => createServer((socket) => socket.end()).unref();
    let door = await listenDoor(server());
    for (let tries = 0; tries < 32 && !osShuts(door); tries += 1) door = await listenDoor(server());
    const past = await listenLocal(server());
    const run = runnerIn(await tempRepo());
    if (!run.ok) throw new Error(run.error);
    const dial = (port: number): Promise<Check> => run.value({ name: 'dial', run: `/usr/bin/nc -z -G 2 127.0.0.1 ${String(port)}` });
    expect([(await dial(door)).ok, (await dial(past)).ok]).toEqual([false, true]);
  }, 60_000);

  // `BRIEFY_JAIL=off` stands the merge's jail down, so this runs inside one too; the room's gate is asked on the same
  // boundary the merge's is, and still its pass is the room's alone.
  it('runs no check an earlier merge passed on its tree again, one only the room’s gate passed once more, and a red twice each time', async () => {
    unjailedCase();
    receiptsOfCase();
    const runs = mkdtempSync(join(tmpdir(), 'briefy-runs-'));
    const counted = (name: string, then: string): DeclaredCheck => ({ name, run: `echo ran >> ${join(runs, name)}; ${then}` });
    const timesRan = (): readonly number[] => ['steady', 'broken', 'flaky'].map((name) => (existsSync(join(runs, name)) ? readFileSync(join(runs, name), 'utf8').split('\n').length - 1 : 0));
    const marker = join(runs, 'red-once');
    const checks = [counted('steady', 'exit 0'), counted('broken', 'exit 1'), counted('flaky', `test -f ${marker} || { touch ${marker}; exit 1; }`)];
    const repo = await tempRepo();
    await writeFile(join(repo, '.briefy.json'), `${JSON.stringify({ checks: checks.slice(0, 1) })}\n`);
    commitAll(repo, 'declare steady');
    const room = { ...unjailed(), forChecks: () => ({ ...unjailed(), net: 'local' as const }) };
    expect((await repoChecks(repo, 'HEAD', room)).map((c) => [c.name, c.ok, c.reused])).toEqual([['steady', true, undefined]]);
    expect((await repoChecks(repo, 'HEAD', room)).map((c) => c.reused)).toEqual([true]);
    // A merge commit over an unmoved main: a new commit, the same tree.
    gitIn(repo, ['commit', '-q', '--allow-empty', '-m', 'Merge task #1']);
    const sha = gitIn(repo, ['rev-parse', 'HEAD']).trim();
    const first = await ranIn(git, repo, { sha, from: sha, checks });
    expect(first.map((c) => [c.name, c.ok, c.reused === true, isFlaky(c)])).toEqual([['steady', true, false, false], ['broken', false, false, false], ['flaky', true, false, true]]);
    expect(timesRan()).toEqual([2, 2, 2]);
    // The flaky check's green second run kept no receipt, so the next merge runs it; a red is run twice again.
    await ranIn(git, repo, { sha, from: sha, checks });
    expect(timesRan()).toEqual([2, 4, 3]);
  }, 60_000);
});

describe('a merge check on packages Briefy gave it', () => {
  const real = verifier.command;
  /** A repo whose lockfile installs, by a stand-in, and a merge check of it that says how many times it ran and installed. */
  const locked = async (o: { readonly run: string; readonly inMain: boolean }) => {
    unjailedCase();
    receiptsOfCase();
    const repo = await tempRepo(), runs = join(await tempDir(), 'runs');
    const install = async (dir: string): Promise<void> => {
      await mkdir(join(dir, 'node_modules', 'clean'), { recursive: true });
      await mkdir(join(dir, 'node_modules', '.bin'));
      await symlink('../clean', join(dir, 'node_modules', '.bin', 'clean'));
      await writeFile(join(dir, 'node_modules', '.package-lock.json'), '{}');
    };
    let installs = 0;
    const spied = vi.spyOn(verifier, 'command').mockImplementation(async (dir, name, jailed, how) => {
      if (name !== 'install') return real(dir, name, jailed, how);
      installs += 1;
      await install(dir);
      return { name, ok: true, evidence: 'a stand-in' };
    });
    onTestFinished(() => { spied.mockRestore(); });
    await writeFile(join(repo, '.gitignore'), 'node_modules\n');
    await writeFile(join(repo, 'package-lock.json'), '{}');
    commitAll(repo, 'a lockfile');
    if (o.inMain) await install(repo);
    const sha = gitIn(repo, ['rev-parse', 'HEAD']).trim(), checks = [{ name: 'test', run: `echo ran >> '${runs}'; ${o.run}` }];
    const merged = async (): Promise<readonly unknown[]> => {
      const [row] = await ranIn(git, repo, { sha, from: sha, checks });
      return [row?.ok, row?.reused === true, readFileSync(runs, 'utf8').trim().split('\n').length, installs];
    };
    return { repo, merged };
  };

  it('is not run again on the same tree, whether its packages were copied or linked', async () => {
    for (const inMain of [false, true]) {
      const { merged } = await locked({ run: 'test -d node_modules/clean', inMain }), made = inMain ? 0 : 1;
      expect([await merged(), await merged()], String(inMain)).toEqual([[true, false, 1, made], [true, true, 1, made]]);
    }
  });

  it('is run again where the run wrote to its packages, or the main checkout’s changed', async () => {
    const wrote = await locked({ run: 'mkdir node_modules/added', inMain: false });
    expect([await wrote.merged(), await wrote.merged()]).toEqual([[true, false, 1, 1], [true, false, 2, 1]]);
    const linked = await locked({ run: 'true', inMain: true }), later = new Date(Date.now() + 60_000);
    await linked.merged();
    await utimes(join(linked.repo, 'node_modules', 'clean'), later, later);
    expect(await linked.merged()).toEqual([true, false, 2, 0]);
  });
});

// A worker rewrote the script behind the typecheck to pass; the merge's gate runs the one the branch it lands on has.
describe('the merge gate and a check’s own files', () => {
  /** A repo of `project`, then the work's commit of `work` over it: where its diff starts, and its commit. */
  const worked = async (project: Readonly<Record<string, string>>, work: Readonly<Record<string, string>>): Promise<{ readonly repo: string; readonly from: string; readonly sha: string }> => {
    const repo = await tempRepo();
    await mkdir(join(repo, 'scripts'), { recursive: true });
    const laid = async (files: Readonly<Record<string, string>>, message: string): Promise<string> => { await Promise.all(Object.entries(files).map(([path, text]) => writeFile(join(repo, path), text))); commitAll(repo, message); return gitIn(repo, ['rev-parse', 'HEAD']); };
    return { repo, from: await laid(project, 'the project'), sha: await laid(work, 'the work') };
  };

  onHost('runs a check with its own files as the landing commit has them, never as the work brought them', async () => {
    const { repo, from, sha } = await worked({ 'scripts/tsc.sh': 'grep -q ok types.txt\n', 'types.txt': 'ok\n' }, { 'scripts/tsc.sh': 'exit 0\n', 'types.txt': 'bad\n' });
    const checks = [{ name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/*.sh'] }];
    const held = await ranIn(git, repo, { sha, from, checks }), alone = await ranIn(git, repo, { sha, from: sha, checks });
    expect([held.map((c) => [c.ok, c.pinned]), alone.map((c) => [c.ok, c.pinned]), gitIn(repo, ['worktree', 'list']).split('\n').length]).toEqual([[[false, ['scripts/tsc.sh']]], [[true, undefined]], 1]);
    // The first work of a project runs them as it brought them, and the row says so.
    const first = await worked({ 'README.md': 'a project\n' }, { 'scripts/tsc.sh': 'exit 0\n' });
    expect((await ranIn(git, first.repo, { sha: first.sha, from: first.from, checks })).map((c) => [c.ok, c.warning, c.pinned])).toEqual([[true, true, ['scripts/tsc.sh']]]);
    // …also where the base could not start the script it lacks: bash says so with 127 wherever it runs.
    const unstarted = [{ name: 'typecheck', run: 'bash scripts/tsc.sh', own: ['scripts/*.sh'] }];
    expect((await ranIn(git, first.repo, { sha: first.sha, from: first.from, checks: unstarted })).map((c) => [c.ok, c.warning, c.pinned])).toEqual([[true, true, ['scripts/tsc.sh']]]);
  }, 60_000);

  // Run only as the landing commit had it, the program a check's command runs passed though the work broke it.
  onHost('says what the packages of the run with those files were', async () => {
    const { repo, from } = await worked({ 'check.sh': 'exit 0\n' }, { 'check.sh': 'exit 0 # changed\n' });
    await mkdir(join(repo, 'node_modules'));
    await writeFile(join(repo, 'node_modules', '.package-lock.json'), '{}');
    const row = await pinnedWhole(git, { name: 'boot', run: 'sh check.sh' }, { cwd: repo, ref: 'HEAD', from, paths: ['check.sh'], asLeft: () => Promise.resolve({ name: 'boot', ok: true, evidence: '' }) });
    expect([row.ok, row.packages]).toEqual([true, "the checks ran on the main checkout's node_modules, which may not be the one this work names"]);
  }, 60_000);

  onHost('holds the merge to the check as the work left its own files too', async () => {
    const { repo, from, sha } = await worked({ 'scripts/boot.sh': 'exit 0\n' }, { 'scripts/boot.sh': 'exit 3\n' });
    const held = await ranIn(git, repo, { sha, from, checks: [{ name: 'boot', run: 'sh scripts/boot.sh' }] });
    expect(held.map((c) => [c.ok, c.pinned, c.evidence.split('\n', 1)[0]])).toEqual([[false, undefined, "this task changed boot's own files (scripts/boot.sh), and as it left them the check failed"]]);
  }, 60_000);
});
