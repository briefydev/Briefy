// T73: nothing leaves the machine unless a standing rule of the owner's own says so. The dial buys a worker the
// right to act on your code; it never bought the right to publish it (`modes.ts`), and full-auto merging on its
// own makes that distinction matter more, not less — so the push is opt-in, in the owner's own grammar, and its
// absence is silence rather than a refusal anybody has to read.
import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ok, type Result } from '../core/result.js';
import { keep } from '../memory/keep.js';
import { openStore } from '../memory/store.js';
import { commitAll, gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { bootHarness, freshStore } from './fixture.js';
import { createBus } from '../core/events.js';
import { checksLine, gatedRecord, pushLanded, ranIn, runnerIn, verdictSaid, type Gated } from './merge-after.js';
import { landWhere } from './merge-into.js';
import { markMerged } from './landed.js';
import { git, inCheckout } from './results.js';
import { repoChecks, type Check } from './verify.js';
import { insideJail, onHost } from '../workers/jail-fixture.js';
import { osShuts } from '../workers/jail-net-fixture.js';
import { unjailed } from '../workers/jail.js';
import { listenDoor, listenLocal } from '../workers/env.js';
import type { DeclaredCheck } from './checks.js';
import { useReceipts } from './receipts.js';
import { isFlaky } from './steady.js';
import { fakeDone } from './completion-fixture.js';
import { restoreTaskCompletion } from './task-completion.js';
// onHost cases (from main's #523) need a real nested check, which a jail refuses (S168): they skip inside the jail and run on the host.

const REPO = '/repo';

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
/** When the gate's record was made: a time, whichever. */
const AT: unknown = expect.any(Number);

const store = (rules: readonly string[]) => {
  const opened = openStore(':memory:');
  if (!opened.ok) throw new Error('no store');
  for (const text of rules) opened.value.insertMemory({ kind: 'rule', text, source: 'test', repo: REPO });
  return opened.value;
};

/** The commit the gate passed, and its tree: what the recording git says `main` stands on. */
const SHA = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const GREEN_RECORD: Gated = { sha: SHA, tree: TREE, contractAt: SHA, checks: [{ name: 'guard', verdict: 'pass' }], at: 0 };

/** A git whose `main` is at the gate's commit, with the gate's tree, that records each push it was asked to run and
 *  always succeeds. */
const recording = (): { readonly git: (cwd: string, args: readonly string[]) => Promise<Result<string, string>>; readonly ran: string[] } => {
  const ran: string[] = [];
  return {
    ran,
    git: (_cwd, args) => {
      if (args[0] === 'push') ran.push(args.join(' '));
      const asked = args.at(-1) ?? '';
      return Promise.resolve(ok(asked.endsWith('^{tree}') ? `${TREE}\n` : asked.endsWith('^{commit}') ? `${SHA}\n` : ''));
    },
  };
};

const PUSHED = `push origin ${SHA}:refs/heads/main`;

const pushWith = async (rules: readonly string[]): Promise<{ readonly said: string; readonly ran: readonly string[] }> => {
  const { git, ran } = recording();
  const out = await pushLanded({ store: store(rules) }, git, REPO, { onto: 'main', gated: GREEN_RECORD });
  return { said: out.ok ? out.value : out.error, ran };
};

describe('the work leaves the machine only where a rule says so', () => {
  it('pushes nothing, and says nothing, where the owner has written no such rule', async () => {
    const { said, ran } = await pushWith([]);
    expect([said, ran]).toEqual(['', []]);
  });

  it('pushes nothing on a repo whose only rules are about other things', async () => {
    const { ran } = await pushWith(['never delete a migration', 'always run npm test before every commit']);
    expect(ran).toEqual([]);
  });

  // Row 41: a note filed with `#` — "the staging push needs a vpn token" — is kept as a rule, as advice, and its first
  // literal verb is `push`: that alone opted the repo into pushing main to origin. Leave is an order or a leave for
  // this push — to origin, or after a merge — and a line that only mentions a push is neither.
  // "…without asking" is leave said another way, never an ask (row 53): it was kept as "ask me before push to origin".
  const LEAVE = ['push task branches to origin', 'push to origin is fine', 'push merged work to origin', 'always push after a merge', 'pushing to origin is fine', 'merged work may be pushed', 'Push to the remote once the merge is green.', 'push to origin without asking'];
  const MENTIONS = ['the staging push needs a vpn token', 'the push failed yesterday', 'who pushed this?', 'pushes are slow here', 'push notifications need the apns key', 'push to origin failed yesterday', 'push to origin?', 'push to staging after every merge'];

  it('pushes on an order or a leave to push, in the owner’s words', async () => {
    for (const rule of LEAVE) {
      const { said, ran } = await pushWith([rule]);
      expect([rule, ran]).toEqual([rule, [PUSHED]]);
      expect(said).toContain(rule);
    }
  });

  it('never pushes on a line that only mentions a push', async () => {
    for (const rule of MENTIONS) {
      const { said, ran } = await pushWith([rule]);
      expect([rule, said, ran]).toEqual([rule, '', []]);
    }
  });

  // …and the owner is told so when it is kept (row 41): an opt-in was acked "nothing can enforce it … and that is all".
  it('says it pushes when it is kept, and only where it does', () => {
    const acked = (rule: string): string => keep(bootHarness().curator, { text: rule, kind: 'rule', source: 'turn:t1' });
    for (const rule of LEAVE) expect([rule, acked(rule)]).toEqual([rule, expect.stringContaining('it lets briefy push landed work to origin after every merge')]);
    for (const rule of MENTIONS) expect([rule, acked(rule)]).toEqual([rule, expect.not.stringContaining('push landed work')]);
  });

  it('never pushes on a note filed with the `#` sigil', async () => {
    const h = bootHarness();
    expect(keep(h.curator, { text: '# the staging push needs a vpn token', source: 'turn:t1' })).toContain('as advice');
    const { git, ran } = recording();
    expect([await pushLanded({ store: h.store }, git, h.repo, { onto: 'main', gated: GREEN_RECORD }), ran]).toEqual([ok(''), []]);
  });

  // Row 41: leave is said whole. Read past its first words, "nothing may be pushed to origin" pushed main; read on past
  // its last, so did a leave taken back, and one waiting on a word nothing here can check.
  const TAKEN_BACK = ['nothing may be pushed to origin', 'nothing merged may be pushed', 'none of it may be pushed to origin', 'not even main may be pushed to origin', 'nobody said merged work may be pushed', 'i doubt merged work may be pushed', 'nobody said to push to origin', 'pushing to origin is fine, said nobody', 'always push after a merge, said nobody', 'push to origin when i say so', 'push to origin if you dare'];

  // A refusal contains the shape of a permission, and a question is not an answer: neither is an opt-in.
  it('never reads a refusal or a question as permission', async () => {
    // …a pasted one too (row 41): a rule past a sentence is advice to every enforcer, never permission here.
    // …nor a branch said bare after origin, which was never leave (S3).
    for (const rule of ['never push to origin', 'ask me before you push to origin', "don't push anything", `never push to origin ${'src/a.ts '.repeat(60)}`, ...TAKEN_BACK, 'push to origin main']) {
      const { ran } = await pushWith([rule]);
      expect([rule, ran]).toEqual([rule, []]);
    }
  });

  // S4: a leave that waits on a green gate pushes once the gate this merge ran is green — every push waits on one.
  it('pushes on a leave that waits on a green gate, for the branch it names or for any', async () => {
    for (const rule of ['push to origin after a green gate', 'push to origin main after a green gate', 'push main to origin after a green gate']) {
      const { said, ran } = await pushWith([rule]);
      expect([rule, ran, said]).toEqual([rule, [PUSHED], expect.stringContaining(rule)]);
    }
  });

  // P11: the same table judges briefy's own act. An opt-in for origin and a refusal for this branch is the
  // owner having said both things, and the stricter one is the one they meant.
  it('a rule that refuses this branch still stops the push the opt-in asked for', async () => {
    const { said, ran } = await pushWith(['push task branches to origin', 'never push to main']);
    expect(ran).toEqual([]);
    expect(said).toContain('never push to main');
  });
});

// S4, against a real bare origin: what goes is the commit the gate passed, to the branch the owner's rule names, through the
// repo's own pre-push hook — and anything short of that leaves origin as it was and says why on the merge's line.
describe('the push of the commit the gate passed', () => {
  const GATE_RULE = 'push to origin main after a green gate';

  /** A checkout on `branch` with an origin that has no branches yet, a pre-push hook that leaves a marker, and the gate's
   *  record of the branch's commit. */
  const pushable = async (branch = 'main'): Promise<{ readonly repo: string; readonly origin: string; readonly marker: string; readonly record: Gated }> => {
    const repo = await tempRepo();
    if (branch !== 'main') gitIn(repo, ['checkout', '-q', '-b', branch]);
    const origin = join(await tempDir(), 'origin.git');
    gitIn(dirname(origin), ['init', '-q', '--bare', origin]);
    gitIn(repo, ['remote', 'add', 'origin', origin]);
    const hooks = join(await tempDir(), 'hooks');
    const marker = join(hooks, 'pre-push-ran');
    await mkdir(hooks);
    await writeFile(join(hooks, 'pre-push'), `#!/bin/sh\ncat > ${JSON.stringify(marker)}\n`, { mode: 0o755 });
    gitIn(repo, ['config', 'core.hooksPath', hooks]);
    const sha = gitIn(repo, ['rev-parse', 'HEAD']);
    const record = await gatedRecord(git, repo, { sha, contractAt: sha, ran: [{ name: 'guard', ok: true, evidence: '' }] });
    if (record === undefined) throw new Error('no record');
    return { repo, origin, marker, record };
  };

  const globally = (rules: readonly string[]) => {
    const s = store([]);
    for (const text of rules) s.insertMemory({ kind: 'rule', text, source: 'the owner', repo: '' });
    return s;
  };

  const heads = (origin: string): string => gitIn(origin, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']);

  it('updates origin’s branch to the gated commit, through the repo’s own pre-push hook', async () => {
    const { repo, origin, marker, record } = await pushable();
    const out = await pushLanded({ store: globally([GATE_RULE]) }, git, repo, { onto: 'main', gated: record });
    expect(out).toEqual(ok(`pushed main to origin at ${record.sha.slice(0, 8)}, the commit the gate passed (your rule: ${GATE_RULE})`));
    expect(heads(origin)).toBe(`refs/heads/main ${record.sha}`);
    expect(readFileSync(marker, 'utf8')).toContain(`${record.sha} refs/heads/main`);
  });

  /** Each way short of the gate's commit on a branch the rule names, and the reason the merge's line gives for it. */
  const REFUSED: readonly { readonly why: string; readonly rules: readonly string[]; readonly branch?: string; readonly record?: (r: Gated, repo: string) => Gated | undefined; readonly said: string | RegExp }[] = [
    { why: 'no rule', rules: [], said: '' },
    { why: 'a main-only rule, landing on dev', rules: [GATE_RULE], branch: 'dev', said: `not pushed to origin: your rule names main, not dev (your rule: ${GATE_RULE})` },
    { why: 'no gate record', rules: [GATE_RULE], record: () => undefined, said: `not pushed to origin: no green gate vouched for this merge (your rule: ${GATE_RULE})` },
    { why: 'a failed check', rules: [GATE_RULE], record: (r) => ({ ...r, checks: [...r.checks, { name: 'lint', verdict: 'fail' }] }), said: `not pushed to origin: the gate did not pass lint (your rule: ${GATE_RULE})` },
    { why: 'no declared checks', rules: ['push to origin'], record: (r) => ({ ...r, checks: [] }), said: 'not pushed to origin: the gate declared no checks (your rule: push to origin)' },
    { why: 'a moved branch', rules: [GATE_RULE], record: (r, repo) => { gitIn(repo, ['commit', '-q', '--allow-empty', '-m', 'after the gate']); return r; }, said: /^not pushed to origin: main is no longer at [0-9a-f]{8}, the commit the gate passed/u },
    { why: 'a mismatched tree', rules: [GATE_RULE], record: (r, repo) => ({ ...r, tree: gitIn(repo, ['hash-object', '-t', 'tree', '/dev/null']) }), said: /^not pushed to origin: the tree of [0-9a-f]{8} is not the one the gate passed/u },
    { why: 'a never-push rule', rules: [GATE_RULE, 'never push to main'], said: /^not pushed to origin: your rule refuses this: never push to main/u },
  ];

  it('leaves origin as it was, and says why, wherever the gate’s commit is not pushable to a branch the rule names', async () => {
    for (const c of REFUSED) {
      const { repo, origin, marker, record } = await pushable(c.branch);
      const gated = c.record === undefined ? record : c.record(record, repo);
      const out = await pushLanded({ store: globally(c.rules) }, git, repo, { onto: c.branch ?? 'main', gated });
      expect([c.why, out.ok ? out.value : out.error]).toEqual([c.why, c.said instanceof RegExp ? expect.stringMatching(c.said) : c.said]);
      expect([c.why, heads(origin), existsSync(marker)]).toEqual([c.why, '', false]);
    }
  });
});

// T72's gate runs the merged tree — the worker's tests and scripts as much as the developer's — on full-auto with
// nobody having read it, and (S121) on a trial of the merge, before the developer's branch moves. The repo sits beside
// the run's temp dir, never in it: the jail makes every temp dir scratch.
describe('the gate on the merged tree', () => {
  const DECLARED = (checks: readonly { readonly name: string; readonly run: string }[]): string => `${JSON.stringify({ checks })}\n`;

  /** A developer's checkout on `main` declaring `guard`, and a worker's branch of a commit per file, not merged yet. */
  const branched = async (branch: Readonly<Record<string, string>>): Promise<string> => {
    const repo = await tempRepo(mkdtempSync(join(dirname(tmpdir()), 'regate-')));
    await writeFile(join(repo, '.briefy.json'), DECLARED([{ name: 'guard', run: 'sh guard.sh' }]));
    await writeFile(join(repo, 'guard.sh'), 'exit 0\n');
    commitAll(repo, 'declare the guard');
    gitIn(repo, ['checkout', '-q', '-b', 'briefy/task-1']);
    for (const [path, text] of Object.entries(branch)) {
      await writeFile(join(repo, path), text);
      commitAll(repo, `worker: ${path}`);
    }
    gitIn(repo, ['checkout', '-q', 'main']);
    return repo;
  };

  /** `/merge 1`'s landing into the checkout: a task squashes, a goal keeps its merge commit (`merge-way.ts wayFor`). */
  const landed = (repo: string, kind: 'task' | 'goal', read = git): ReturnType<typeof landWhere> =>
    landWhere({ store: store([]), gits: { repo: read, checkout: inCheckout }, repo, into: null, message: 'Merge task #1', still: () => null }, { branch: 'briefy/task-1', worktree: null, kind, label: 'task #1', id: '1' });

  it('reuses a checked tip, checks only the target-side difference, and holds a scoped red twice', async () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    useReceipts(freshStore());
    try {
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
      const room = { ...unjailed(), forChecks: () => ({ ...unjailed(), net: 'local' as const }) };
      const worker = async (text: string): Promise<void> => {
        gitIn(repo, ['checkout', '-q', 'briefy/task-1']);
        await writeFile(join(repo, `src/task-${text.trim()}.ts`), text);
        commitAll(repo, 'worker change');
        const verified = await repoChecks(repo, 'HEAD', room);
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
      useReceipts();
      const fullAt = runs().length;
      expect((await ranIn(git, repo, { sha: main.trim(), from: main.trim(), checks })).map((c) => c.ok)).toEqual([true, true, true, true]);
      expect(runs().slice(fullAt)).toEqual(['whole:test', 'whole:lint', 'whole:types', 'whole:docs']);
    } finally {
      useReceipts();
      vi.unstubAllEnvs();
    }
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
    const repo = await branched({ 'guard.sh': `touch ${JSON.stringify(join(dirname(tmpdir()), 'escaped'))} "$PWD/../ran"; exit 0\n` });
    const escaped = join(dirname(tmpdir()), 'escaped');
    const gated = await landed(repo, 'task');
    expect([gated.ok && gated.value.line, existsSync(escaped), existsSync(join(dirname(repo), 'ran'))]).toEqual(['guard ✓', false, false]);
  });

  // S121, the owner, 2026-10-15: `/merge 279` merged into main, the gate's test check went red, and the revert left
  // merge 1cf3348e and revert bff27488 in main's history. Red on the trial, main never moves: no merge, no revert.
  // Its red is a check that ran: in a jail the trial's own jail cannot start and runs nothing (S168), so on the host only.
  onHost('leaves main where it was when the checks go red on the trial — no merge commit, and no revert after it', async () => {
    for (const kind of ['task', 'goal'] as const) {
      const repo = await branched({ 'a.txt': 'a\n', 'guard.sh': 'exit 1\n' });
      const [main, log] = [gitIn(repo, ['rev-parse', 'main']), gitIn(repo, ['log', '--format=%s', 'main'])];
      const gated = await landed(repo, kind);
      expect([kind, gated.ok ? '' : gated.error]).toEqual([kind, expect.stringMatching(/^task #1 did not merge into main: red on the merged tree — guard ✗ .*; nothing landed$/u)]);
      expect([gitIn(repo, ['rev-parse', 'main']), gitIn(repo, ['log', '--format=%s', 'main']), gitIn(repo, ['status', '--porcelain']), existsSync(join(repo, 'a.txt'))]).toEqual([main, log, '', false]);
      expect(gitIn(repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gmu)).toHaveLength(1);
    }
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
    const s = store([]);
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
    expect(restoreTaskCompletion({ store: s, bus: createBus() }, '1', '').ok).toBe(true);
    expect(markMerged({ store: s, bus: createBus() }, { id: '1', kind: 'task', branch: 'b' }, { files: [], auto: false, sha, into: 'main' }).ok).toBe(true);
    expect(s.tasks().ok && s.tasks()).toMatchObject({ value: [{ gated: '' }] });
  });
});

// Proof run 10: a checkout whose install broke under load failed every check on a green main, and main-watch filed a
// heal for nothing. What is red heals, fixes or reverts — so red is red twice.
describe('a check run in a throwaway checkout', () => {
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

  // The review of #899: nothing showed the merge or the room's gate reuse a pass. `BRIEFY_JAIL=off` stands the merge's
  // jail down, so this runs inside one too; the room's gate is asked on the same boundary the merge's is.
  it('runs no check the room’s gate or an earlier merge passed on its tree again, a red twice each time', async () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    useReceipts(freshStore());
    try {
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
      expect(first.map((c) => [c.name, c.ok, c.reused === true, isFlaky(c)])).toEqual([['steady', true, true, false], ['broken', false, false, false], ['flaky', true, false, true]]);
      expect(timesRan()).toEqual([1, 2, 2]);
      // The flaky check's green second run kept no receipt, so the next merge runs it; a red is run twice again.
      await ranIn(git, repo, { sha, from: sha, checks });
      expect(timesRan()).toEqual([1, 4, 3]);
    } finally {
      useReceipts();
      vi.unstubAllEnvs();
    }
  }, 60_000);
});

// A worker rewrote the script behind the typecheck to pass; the merge's gate runs the one the branch it lands on has.
describe('the merge gate and a check’s own files', () => {
  onHost('runs a check with its own files as the landing commit has them, never as the work brought them', async () => {
    const repo = await tempRepo();
    await mkdir(join(repo, 'scripts'), { recursive: true });
    await Promise.all([writeFile(join(repo, 'scripts/tsc.sh'), 'grep -q ok types.txt\n'), writeFile(join(repo, 'types.txt'), 'ok\n')]);
    commitAll(repo, 'the project');
    const from = gitIn(repo, ['rev-parse', 'HEAD']);
    await Promise.all([writeFile(join(repo, 'scripts/tsc.sh'), 'exit 0\n'), writeFile(join(repo, 'types.txt'), 'bad\n')]);
    commitAll(repo, 'the work');
    const sha = gitIn(repo, ['rev-parse', 'HEAD']), checks = [{ name: 'typecheck', run: 'sh scripts/tsc.sh', own: ['scripts/*.sh'] }];
    const held = await ranIn(git, repo, { sha, from, checks }), alone = await ranIn(git, repo, { sha, from: sha, checks });
    expect([held.map((c) => [c.ok, c.pinned]), alone.map((c) => [c.ok, c.pinned]), gitIn(repo, ['worktree', 'list']).split('\n').length]).toEqual([[[false, ['scripts/tsc.sh']]], [[true, undefined]], 1]);
  }, 60_000);
});
