// Briefy reviews anyone's PR (`pr-review.ts`): the diff read whole in batches, each finding on its line with the fix
// GitHub applies in one click, what is off the diff's lines in the summary, and every PR once per head.
import { readFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import type { Gh } from './gh.js';
import type { StartTask } from '../tools/types.js';
import { bootHarness } from './fixture.js';
import { bareOrigin } from './task-fixture.js';
import { commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';
import { batches, createPrReviews, filesIn, reviewPr, type Foreign } from './pr-review.js';
import { answeringReviews, assertReviewRoute, reviewerHarness } from './review-fixture.js';
import { taskIn } from '../memory/store.js';
import { fakeDone } from './completion-fixture.js';

/** A pull request's files as GitHub lists them: one page of two. */
const FILES = [
  { filename: 'src/a.ts', status: 'modified', patch: ['@@ -1,3 +1,4 @@', ' const a = 1;', '-const b = 2;', '+const b = 3;', '+const c = b / 0;', ' export { a };'].join('\n') },
  { filename: 'README.md', status: 'modified', patch: ['@@ -10,1 +10,2 @@', ' # title', '+more'].join('\n') },
];
const listing = (args: readonly string[]): boolean => args[0] === 'api' && (args[1] ?? '').endsWith('/files');

/** What GitHub was sent, read back as the API takes it. */
const posting = z.object({ commit_id: z.string(), event: z.string(), body: z.string(), comments: z.array(z.object({ path: z.string(), line: z.number(), side: z.string(), body: z.string() })) });

const PR: Foreign = { number: 7, title: 'divide things', body: 'it divides', author: 'someone', head: 'abc123' };

/** A `gh` that answers the files and the list, and keeps the review it was asked to post. */
const fakeGh = (open: readonly Foreign[] = [PR]): { readonly gh: Gh; readonly posted: unknown[] } => {
  const posted: unknown[] = [];
  const gh: Gh = (_cwd, args): Promise<Result<string, string>> => {
    if (listing(args)) return Promise.resolve(ok(JSON.stringify([FILES])));
    if (args[0] === 'pr' && args[1] === 'list') return Promise.resolve(ok(JSON.stringify(open.map((p) => ({ number: p.number, title: p.title, body: p.body, author: { login: p.author }, headRefOid: p.head, isDraft: false })))));
    if (args[0] === 'api' && args.includes('--input')) posted.push(JSON.parse(readFileSync(args[args.indexOf('--input') + 1] ?? '', 'utf8')));
    return Promise.resolve(ok(args[0] === 'api' && !args.includes('--input') ? '[]' : ''));
  };
  return { gh, posted };
};

const ANSWER = JSON.stringify({
  summary: 'Changes b and adds c, which divides by zero.',
  files: [{ path: 'src/a.ts', change: 'b is 3; c added' }],
  findings: [
    { path: 'src/a.ts', line: 3, severity: 'must-fix', claim: 'c divides by zero', suggestion: 'const c = b / 1;' },
    { path: 'src/a.ts', line: 40, severity: 'nit', claim: 'a far line', suggestion: '' },
  ],
});
/** The reviewer's answer to a PR's review, and the proof writer's to its must-fix: no test. */
const PR_ANSWER = (prompt: string): string => (prompt.includes('You check the findings') ? '{"tests":[]}' : ANSWER);

/** The watch on, looking twice: the second look must find nothing new to do. */
const lookedTwice = async (o: { readonly gh: Gh; readonly cwd: string; readonly h: ReturnType<typeof bootHarness>; readonly start: StartTask; readonly publishing?: 'pr' | undefined }): Promise<ReturnType<typeof createPrReviews>> => {
  const publishing = o.publishing === undefined ? {} : { publishing: { now: () => Promise.resolve(o.publishing ?? null), keep: () => Promise.resolve() } };
  const reviews = createPrReviews({ gh: o.gh, cwd: o.cwd, folder: o.cwd, store: o.h.store, bus: o.h.bus, repo: o.cwd, start: answeringReviews(o.h, PR_ANSWER, o.start), on: () => Promise.resolve(true), everyMs: 3_600_000, auto: () => true, asker: o.h.asker, ...publishing });
  await reviews.tick();
  await reviews.tick();
  return reviews;
};

describe('a diff, read for review', () => {
  it('knows which new lines each file shows — the lines a comment may sit on', () => {
    const files = filesIn(FILES);
    expect(files.map((f) => [f.path, [...f.lines]])).toEqual([['src/a.ts', [1, 2, 3, 4]], ['README.md', [10, 11]]]);
  });

  // git writes `"a/caf\303\251.ts"` in a diff's header for a name with an accent, and a name with a space ambiguously:
  // read off the header, the first was left out of the review and nothing said so.
  it('reviews a file whose name has an accent, a space or a quote, and says which file came with no text diff', async () => {
    const named = [
      { filename: 'src/café.ts', status: 'added', patch: '@@ -0,0 +1 @@\n+const a = 1;' },
      { filename: 'docs/a b/sp ace.md', status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' },
      { filename: 'q"uote.ts', status: 'added', patch: '@@ -0,0 +1 @@\n+const q = 1;' },
      { filename: 'logo.png', status: 'added' },
    ];
    const quoted = ['diff --git "a/src/caf\\303\\251.ts" "b/src/caf\\303\\251.ts"', 'new file mode 100644', '--- /dev/null', '+++ "b/src/caf\\303\\251.ts"', '@@ -0,0 +1 @@', '+const a = 1;', 'diff --git a/docs/a b/sp ace.md b/docs/a b/sp ace.md', '--- a/docs/a b/sp ace.md\t', '+++ b/docs/a b/sp ace.md\t', '@@ -1 +1 @@', '-old', '+new', ''].join('\n');
    const r = reviewerHarness({ answer: JSON.stringify({ summary: 's', files: [], findings: [{ path: 'src/café.ts', line: 1, severity: 'nit', claim: 'a', suggestion: '' }, { path: 'docs/a b/sp ace.md', line: 1, severity: 'nit', claim: 'b', suggestion: '' }] }) });
    const fake = fakeGh();
    const gh: Gh = (cwd, args) => (listing(args) ? Promise.resolve(ok(JSON.stringify([named]))) : args[1] === 'diff' ? Promise.resolve(ok(quoted)) : fake.gh(cwd, args));
    expect((await reviewPr({ gh, cwd: '/r', job: r.job }, PR)).ok).toBe(true);
    const prompt = r.starts[0]?.line ?? '';
    for (const name of ['src/café.ts', 'docs/a b/sp ace.md', 'q"uote.ts']) expect(prompt).toContain(`diff of ${name} (`);
    expect(prompt).toContain('diff of logo.png (added)\nGitHub sent no text diff of this file');
    expect(posting.parse(fake.posted[0]).comments.map((c) => c.path)).toEqual(['src/café.ts', 'docs/a b/sp ace.md']);
    expect(filesIn(Array.from({ length: 3000 }, (_, i) => ({ filename: `f${String(i)}`, status: 'added' }))).at(-1)?.text).toBe('GitHub lists at most 3000 files of a pull request: any past these were not read');
  });

  it('is read in batches that each fit one call, a file too big for one read whole in pieces that keep its line numbers', () => {
    const files = filesIn(FILES);
    const big = files[0]?.text.length ?? 0;
    expect(batches(files, big + 1).map((b) => b.length)).toEqual([1, 1]);
    expect(batches(files, 10_000).map((b) => b.length)).toEqual([2]);
    const added = Array.from({ length: 3000 }, (_, i) => `+line ${String(i + 1)}`);
    const [huge] = filesIn([{ filename: 'big.ts', status: 'added', patch: `@@ -0,0 +1,3000 @@\n${added.join('\n')}` }]);
    const pieces = batches(huge === undefined ? [] : [huge], 4000).flat();
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.flatMap((p) => p.text.split('\n').filter((l) => l.startsWith('+line')))).toEqual(added);
    expect(pieces.every((p) => p.text.startsWith('diff of big.ts (added)\n') && p.text.length <= 4100)).toBe(true);
    const second = pieces[1]?.text.split('\n') ?? [];
    expect(second[1]).toBe(`@@ -0 +${String(Number(second[2]?.slice('+line '.length)))} @@ (the hunk goes on)`);
  });
});

describe('a PR Briefy did not open', () => {
  it('posts a review with a secret its reviewer quoted hidden', async () => {
    const { gh, posted } = fakeGh(), token = `ghp_${'a'.repeat(36)}`;
    const r = reviewerHarness({ answer: JSON.stringify({ summary: `adds ${token}`, files: [], findings: [{ path: 'src/a.ts', line: 3, severity: 'nit', claim: `${token} is in the code`, suggestion: '' }] }) });
    expect((await reviewPr({ gh, cwd: '/r', job: r.job }, PR)).ok).toBe(true);
    const review = posting.parse(posted[0]);
    expect(review.body).toContain('adds [secret hidden]');
    expect(review.comments[0]?.body).toContain('[secret hidden] is in the code');
  });

  it('gets a review on its head: a line comment with a one-click fix, the rest in the summary', async () => {
    const { gh, posted } = fakeGh();
    const r = reviewerHarness({ answer: PR_ANSWER });
    const said = await reviewPr({ gh, cwd: '/r', job: r.job }, PR);
    expect(said.ok && said.value).toBe('reviewed PR #7 — 2 findings, 1 on its lines · no must-fix could be written as a test');
    const review = posted.map((p) => posting.parse(p))[0];
    if (review === undefined) throw new Error('nothing was posted');
    expect([review.commit_id, review.event]).toEqual(['abc123', 'COMMENT']);
    expect(review.comments.map((c) => [c.path, c.line, c.side])).toEqual([['src/a.ts', 3, 'RIGHT']]);
    expect(review.comments[0]?.body).toContain('```suggestion\nconst c = b / 1;\n```');
    expect(review.body).toContain('Changes b and adds c');
    expect(review.body).toContain('| File | What changed |\n|---|---|\n| `src/a.ts` | b is 3; c added |');
    expect(review.body).toContain('`src/a.ts:40` — a far line');
    expect(review.body).toContain('@briefy fix');
    assertReviewRoute(r, 2);
    expect(r.starts[0]?.line).toContain('PR #7 by someone');
    expect(r.starts.map((s) => taskIn(r.h.store, s.id)?.inputState?.head)).toEqual(['abc123', 'abc123']);
    expect(r.starts.map((s) => s.from)).toEqual(['', '']);
  });

  it('its review and proof rows are named for the PR, never drawn as the reviewer’s prompt (#2931)', async () => {
    const r = reviewerHarness({ answer: (prompt) => prompt.includes('You check the findings') ? '{"tests":[]}' : prompt.includes('PR #7') ? ANSWER : '{"summary":"safe","files":[],"findings":[]}' });
    await reviewPr({ gh: fakeGh().gh, cwd: '/r', job: r.job }, { ...PR, title: 'divide things by the configured   rate and round each share down' });
    await reviewPr({ gh: fakeGh().gh, cwd: '/r', job: r.job }, { ...PR, number: 8, title: '  ' });
    const named = r.starts.map((s) => {
      const said = r.h.store.events(s.id, 10, ['task.created', 'task.renamed']);
      if (!said.ok) throw said.error;
      return { name: taskIn(r.h.store, s.id)?.name, said: [...said.value].sort((a, b) => a.seq - b.seq).map((e) => (e.type === 'task.renamed' ? `${e.type}=${e.name}` : e.type)) };
    });
    const long = 'Review PR #7 · divide things by the configured rate…';
    const proof = 'Prove PR #7 · divide things by the configured rate…';
    expect(named).toEqual([{ name: long, said: ['task.created', `task.renamed=${long}`] }, { name: proof, said: ['task.created', `task.renamed=${proof}`] }, { name: 'Review PR #8', said: ['task.created', 'task.renamed=Review PR #8'] }]);
  });

  it('keeps the two-PR cap per look, joins overlapping looks, and reviews each head once without an API ladder', async () => {
    const r = reviewerHarness({ answer: '{"summary":"safe","files":[],"findings":[]}' });
    const { gh, posted } = fakeGh([PR, { ...PR, number: 8 }, { ...PR, number: 9 }]);
    const reviews = createPrReviews({ ...r.job.session, gh, cwd: '/r', folder: '/r', repo: '/r', on: () => Promise.resolve(true), auto: () => true, asker: r.h.asker });
    try {
      const first = reviews.tick();
      expect(reviews.tick()).toBe(first);
      await first;
      expect(posted).toHaveLength(2);
      await reviews.tick();
      expect(posted).toHaveLength(3);
      await reviews.tick();
      expect(posted).toHaveLength(3);
      expect(r.starts).toHaveLength(3);
    } finally { reviews.stop(); }
  });

  // A review is paid: one that failed is said once and left, through later looks and a restart, until there is something
  // new to review — a new commit — or the person asks (`/review pr`), which never reads what the watch has seen.
  it.each(['failed', 'malformed', 'unposted'] as const)('tries a %s review once per head: said once, not again on the timer or after a restart, and again on a new commit', async (failure) => {
    let failing = true;
    const r = reviewerHarness({ answer: () => failing && failure === 'malformed' ? '{}' : '{"summary":"safe","files":[],"findings":[]}' });
    const fake = fakeGh(), pushed = fakeGh([{ ...PR, head: 'def456' }]);
    const gh = (to: Gh): Gh => (cwd, args) => failing && failure === 'unposted' && args.includes('--input') ? Promise.resolve(err('posting unavailable')) : to(cwd, args);
    const start: StartTask = (...args) => {
      if (failing && failure === 'failed') r.h.bus.emit({ type: 'task.failed', taskId: args[0], message: 'reviewer unavailable' });
      else r.job.session.start(...args);
    };
    const watch = (to: Gh = fake.gh) => createPrReviews({ ...r.job.session, start, gh: gh(to), cwd: '/r', folder: '/r', repo: r.h.repo, on: () => Promise.resolve(true), auto: () => true, asker: r.h.asker });
    const tried = (): number => r.h.seen.filter((e) => e.type === 'task.created').length;
    const alerts = (): readonly string[] => r.h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []));
    let reviews = watch();
    try {
      await reviews.tick();
      const once = tried();
      await reviews.tick();
      reviews.stop();
      reviews = watch();
      await reviews.tick();
      expect([fake.posted, tried()]).toEqual([[], once]);
      const errors = { failed: 'reviewer unavailable', malformed: 'other than a PR review', unposted: 'posting unavailable' };
      expect(alerts()).toEqual([expect.stringContaining(errors[failure])]);
      expect(alerts()[0]).toContain('/review pr 7 tries this one again');
      expect(r.h.seen.flatMap((e) => (e.type === 'pr.reviewed' ? [[e.head, e.failed]] : []))).toEqual([[PR.head, true]]);
      // The reviewer is back and nothing is new: still not tried. A new commit is.
      failing = false;
      await reviews.tick();
      expect(tried()).toBe(once);
      reviews.stop();
      reviews = watch(pushed.gh);
      await reviews.tick();
      expect([pushed.posted.length, alerts().length]).toEqual([1, 1]);
      expect(r.h.seen.flatMap((e) => (e.type === 'pr.reviewed' ? [[e.head, e.failed]] : []))).toEqual([[PR.head, true], ['def456', undefined]]);
    } finally { reviews.stop(); }
  });

  it('is reviewed once per head, where the owner turned it on — never one Briefy opened', async () => {
    const h = bootHarness();
    const { gh, posted } = fakeGh([PR, { ...PR, number: 8, head: 'def456' }]);
    h.store.keepPr('1', { repo: '/r', number: 8, url: '', base: 'main', branch: 'b', pushed: 'x', state: 'open', seen: [], tries: {}, fixing: '', answering: [] });
    const reviews = await lookedTwice({ gh, cwd: '/r', h, start: () => undefined });
    reviews.stop();
    expect(posted).toHaveLength(1);
    expect(h.seen.flatMap((e) => (e.type === 'pr.reviewed' ? [e.number] : []))).toEqual([7]);
  });
});

type Comment = { readonly id: number; readonly body: string; readonly assoc: string };

/** PR #9 on `head`, carrying these comments — the words alone where that is all that is asked — and keeping what Briefy said. */
const askedOn = (head: string, comments: readonly Comment[], said: string[]): Gh => (_cwd, args) => {
  if (args[1] === 'list') return Promise.resolve(ok(JSON.stringify([{ number: 9, title: 'x', body: '', author: { login: 'them' }, headRefOid: head, headRefName: 'teammate/x', isCrossRepository: false, isDraft: false }])));
  if (args[0] === 'api' && (args[1] ?? '').includes('/issues/9/comments')) return Promise.resolve(ok(JSON.stringify([comments.slice(0, 30), comments.slice(30)].map((page) => page.map((c) => ({ ...c, author_association: c.assoc }))))));
  if (args[0] === 'pr' && args[1] === 'comment') said.push(args[args.indexOf('--body') + 1] ?? '');
  return Promise.resolve(ok(listing(args) ? JSON.stringify([FILES]) : ''));
};

describe('a review in a repo whose team has talked back', () => {
  it('holds to what the team told past reviews', async () => {
    const r = reviewerHarness({ answer: PR_ANSWER });
    await reviewPr({ gh: fakeGh().gh, cwd: '/r', job: r.job, notes: ['Reviewing src/pay.ts: amounts are cents, on purpose'] }, PR);
    expect(r.starts[0]?.line).toContain('What this team has told past reviews here — hold to it:\n- Reviewing src/pay.ts: amounts are cents, on purpose');
  });
});

/** The fix's push card, answered `card` once it is up. */
const answerPushCard = async (h: ReturnType<typeof bootHarness>, card: 'allow' | 'deny'): Promise<void> => {
  await vi.waitFor(() => { expect(h.asker.pending().map((q) => q.text)).toEqual(['Push fix #1 to teammate/x on origin, as a teammate asked on PR #9?']); }, { timeout: 30_000 });
  h.asker.answer(h.asker.pending()[0]?.questionId ?? '', card);
};

/** A teammate's `@briefy fix` on their own branch, filed on its head and landed — under the owner's `rule`, and the jail
 *  off as the fix lands where `jail` says so, its push card answered `card` (null: no card comes): what Briefy said on
 *  the PR, the branch's tip on origin, and the fix's row. */
const fixLanded = async (o: { readonly jail?: 'off'; readonly card?: 'allow' | 'deny' | null; readonly publishing?: 'pr' } = {}) => {
  const repo = await fixtureRepo({ 'a.ts': 'const a = 1;\n' }, 'base');
  const origin = bareOrigin(repo);
  gitSync(repo, ['checkout', '-q', '-b', 'teammate/x']);
  await commitFiles(repo, { 'a.ts': 'const a = 2;\n' }, 'their change');
  const head = headSha(repo);
  gitSync(repo, ['push', '-q', 'origin', 'teammate/x']);
  const said: string[] = [];
  const gh = askedOn(head, [{ id: 1, body: '@briefy fix please', assoc: 'OWNER' }], said);
  const h = bootHarness();
  const started: { id: string; from: string }[] = [];
  const reviews = await lookedTwice({ gh, cwd: repo, h, start: (id, _line, _mode, s) => started.push({ id, from: s?.from ?? '' }), publishing: o.publishing });
  expect(started).toEqual([{ id: '1', from: head }]);
  const rows = h.store.tasks();
  expect(rows.ok && rows.value[0]?.reviewOf).toBe('pr:9');
  gitSync(repo, ['checkout', '-q', '-b', 'fix/9', head]);
  await commitFiles(repo, { 'a.ts': 'const a = 3;\n' }, 'the fix');
  const fix = headSha(repo);
  if (o.jail === 'off') vi.stubEnv('BRIEFY_JAIL', 'off');
  expect(fakeDone(h.store, '1', { branch: 'fix/9', summary: 'a is 3', workerId: 'w', reviewOf: 'pr:9' }, h.bus).ok).toBe(true);
  if (o.card !== null) await answerPushCard(h, o.card ?? 'allow');
  // The answer waits on a real rev-parse and push, which a loaded check can hold past waitFor's 1 s default.
  await vi.waitFor(() => { expect(said).toHaveLength(2); }, { timeout: 30_000 });
  reviews.stop();
  return { said, head, fix, tip: gitSync(origin, ['rev-parse', 'teammate/x']), row: taskIn(h.store, '1') };
};

/** The briefs of the fixes two looks file on what `gh` shows. */
const fixBriefs = async (gh: Gh): Promise<readonly string[]> => {
  const started: string[] = [];
  const reviews = await lookedTwice({ gh, cwd: '/r', h: bootHarness(), start: (_id, line) => started.push(line) });
  reviews.stop();
  return started;
};

// `@briefy fix` (`pr-review-fix.ts`): a teammate's ask, fixed on their own branch and answered.
describe('a teammate asking Briefy to fix their PR', () => {
  it('files one fix on the PR head, pushes it to their branch when it lands, and answers the ask', async () => {
    const { said, fix, tip } = await fixLanded();
    expect(said.at(-1)).toContain(`Fixed in ${fix.slice(0, 8)} — a is 3`);
    expect(tip).toBe(fix);
    expect(said[0]).toContain('On it');
  });

  it('pushes with no card on full-auto where the folder’s /github word pushes', async () => {
    const { said, fix, tip } = await fixLanded({ card: null, publishing: 'pr' });
    expect([tip, said.at(-1)]).toEqual([fix, expect.stringContaining(`Fixed in ${fix.slice(0, 8)}`)]);
  });

  it.each([
    ['the jail is off', { jail: 'off', card: null }, 'nothing was pushed on its own: the jail is off (BRIEFY_JAIL=off)'],
    ['the person says no on its card', { card: 'deny' }, 'you kept it here'],
  ] as const)('pushes nothing when %s, says why on the fix’s row, and tells the PR only that it is held', async (_why, o, reason) => {
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { said, head, tip, row } = await fixLanded(o);
    expect(tip).toBe(head);
    expect(row?.lastAction).toContain(`PR #9: fix #1 did not push — ${reason}`);
    expect(said.at(-1)).toContain('was not pushed to `teammate/x`: the repo\'s owner holds it');
    expect(said.at(-1)).not.toContain(reason);
  });

  it('is told the proof’s tests to keep — and the proof, which names the ask, is never an ask itself', async () => {
    const head = 'feedbeef00';
    const proof = `### Briefy proof · 1 of 1 must-fix shown failing on \`${head.slice(0, 8)}\`\n\nRun: \`node proof/one.mjs\` — then @briefy fix`;
    const started = await fixBriefs(askedOn(head, [{ id: 1, body: '@briefy fix please', assoc: 'OWNER' }, { id: 2, body: proof, assoc: 'OWNER' }], []));
    expect(started).toHaveLength(1);
    expect(started[0]).toContain('Add every test below that failed');
    expect(started[0]).toContain('Run: `node proof/one.mjs`');
  });

  it('hears an ask that comes after the first page of comments', async () => {
    const talk = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, body: 'looks fine', assoc: 'OWNER' }));
    expect(await fixBriefs(askedOn('feedbeef00', [...talk, { id: 31, body: '@briefy fix please', assoc: 'OWNER' }], []))).toHaveLength(1);
  });

  // The review's comments and the proof were each cut at 6,000 characters with nothing said, a test cut mid-line with
  // them, and only the first page of 30 comments was ever asked for.
  it('is told how much of a long review and a long proof it is shown, and the command that has the rest of each', async () => {
    const head = 'feedbeef00';
    const proof = `### Briefy proof · 1 of 1 must-fix shown failing on \`${head.slice(0, 8)}\`\n\n${'expect(one()).toBe(1); // 😀\n'.repeat(260)}`;
    const comments = Array.from({ length: 200 }, (_, i) => `- src/a.ts:${String(i)} this line is wrong, and here is why`).join('\n');
    const asked: string[][] = [];
    const base = askedOn(head, [{ id: 1, body: '@briefy fix please', assoc: 'OWNER' }, { id: 2, body: proof, assoc: 'OWNER' }], []);
    const gh: Gh = (cwd, args) => { asked.push([...args]); return (args[1] ?? '').endsWith('/pulls/9/comments') ? Promise.resolve(ok(comments)) : base(cwd, args); };
    const brief = (await fixBriefs(gh))[0] ?? '';
    expect(asked.find((a) => (a[1] ?? '').endsWith('/pulls/9/comments'))).toContain('--paginate');
    expect(brief).toMatch(new RegExp(`this line is wrong, and here is why\\n(?:\\| )?\\[\\d+ of ${String(comments.length)} characters shown; the rest: gh api repos/\\{owner\\}/\\{repo\\}/pulls/9/comments --paginate\\]`, 'u'));
    expect(brief).toMatch(new RegExp(`// 😀\\n(?:\\| )?\\[\\d+ of ${String(proof.length)} characters shown; the rest is the PR's comment that starts "### Briefy proof": gh pr view 9 --comments\\]`, 'u'));
    expect(brief.isWellFormed()).toBe(true);
  });
});
