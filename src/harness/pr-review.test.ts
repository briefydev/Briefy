// Briefy reviews anyone's PR (`pr-review.ts`): the diff read whole in batches, each finding on its line with the fix
// GitHub applies in one click, what is off the diff's lines in the summary, and every PR once per head.
import { readFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import type { Gh } from './gh.js';
import type { StartTask } from '../tools/types.js';
import { answering, bootHarness, markCutOff, recordedHarness } from './fixture.js';
import { whyCut } from '../core/cut-off.js';
import { cutOffAsPushReads } from './cut-off-fixture.js';
import { bareOrigin } from './task-fixture.js';
import { commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';
import { batches, createPrReviews, filesIn, githubReview, reviewPr, type Foreign } from './pr-review.js';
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

/** A PR as `gh` shows it: a bot's author is its app's name under `is_bot`, with no `[bot]` in it. */
const shown = (p: Foreign) => ({ number: p.number, title: p.title, body: p.body, author: p.bot === true ? { is_bot: true, login: p.author } : { id: 'U_1', is_bot: false, login: p.author, name: '' }, headRefOid: p.head, isDraft: false, state: 'OPEN' });
const viewed = (p: Foreign | undefined): Result<string, string> => (p === undefined ? err('GraphQL: Could not resolve to a PullRequest') : ok(JSON.stringify(shown(p))));

const READS: Readonly<Record<string, (open: readonly Foreign[], args: readonly string[]) => Result<string, string>>> = {
  'pr list': (open, args) => ok(JSON.stringify(open.slice(0, Number(args[args.indexOf('--limit') + 1])).map(shown))),
  'repo view': (open) => ok(JSON.stringify({ pullRequests: { totalCount: open.length } })),
  'pr view': (open, args) => viewed(open.find((p) => String(p.number) === args[2])),
};

/** A `gh` that answers the files and the list, and keeps the review it was asked to post. */
const fakeGh = (open: readonly Foreign[] = [PR]): { readonly gh: Gh; readonly posted: unknown[] } => {
  const posted: unknown[] = [];
  const gh: Gh = (_cwd, args): Promise<Result<string, string>> => {
    if (listing(args)) return Promise.resolve(ok(JSON.stringify([FILES])));
    const read = READS[args.slice(0, 2).join(' ')];
    if (read !== undefined) return Promise.resolve(read(open, args));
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

const alertsOf = (h: ReturnType<typeof bootHarness>): readonly string[] => h.seen.filter((e) => e.type === 'task.alert').map((e) => e.detail);

/** The watch on, looking twice: the second look must find nothing new to do. */
const lookedTwice = async (o: { readonly gh: Gh; readonly cwd: string; readonly h: ReturnType<typeof bootHarness>; readonly start: StartTask }): Promise<ReturnType<typeof createPrReviews>> => {
  const reviews = createPrReviews({ gh: o.gh, cwd: o.cwd, folder: o.cwd, store: o.h.store, bus: o.h.bus, repo: o.cwd, start: answeringReviews(o.h, PR_ANSWER, o.start), on: () => Promise.resolve(true), everyMs: 3_600_000, auto: () => true, asker: o.h.asker, worker: () => 'some-cli:model-w' });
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
    expect(posting.parse(fake.posted[0]).body.split('\n')).toContain('**Not read** — GitHub sent no text diff of `logo.png`');
    expect(filesIn(Array.from({ length: 3000 }, (_, i) => ({ filename: `f${String(i)}`, status: 'added' }))).at(-1)?.text).toBe('GitHub lists at most 3000 files of a pull request: any past these were not read');
  });

  it('says on the PR that files past GitHub’s 3,000 were not read, and counts the undiffed names one line cannot hold', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ filename: `assets/image-${String(i)}.png`, status: 'added' }));
    const r = reviewerHarness({ answer: '{"summary":"s","files":[],"findings":[]}' });
    const fake = fakeGh();
    const gh: Gh = (cwd, args) => (listing(args) ? Promise.resolve(ok(JSON.stringify([many]))) : fake.gh(cwd, args));
    expect((await reviewPr({ gh, cwd: '/r', job: r.job }, PR)).ok).toBe(true);
    const unread = posting.parse(fake.posted[0]).body.split('\n').filter((l) => l.startsWith('**Not read**'));
    expect(unread).toHaveLength(1);
    const named = (unread[0] ?? '').match(/assets\/image-\d+\.png/gu)?.length ?? 0;
    expect(named).toBeGreaterThan(0);
    expect(unread[0]).toContain(` and ${String(many.length - named)} more; GitHub lists at most 3000 files of a pull request: any past these were not read`);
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
    expect(review.body).not.toContain('Not read');
    assertReviewRoute(r, 2);
    expect(r.starts[0]?.line).toContain('PR #7 by someone');
    expect(r.starts.map((s) => taskIn(r.h.store, s.id)?.inputState?.head)).toEqual(['abc123', 'abc123']);
    expect(r.starts.map((s) => s.from)).toEqual(['', '']);
  });

  it('says a finding about the whole change in the summary, with no line of its own', async () => {
    const { gh, posted } = fakeGh();
    const r = reviewerHarness({ answer: JSON.stringify({ summary: 's', files: [], findings: [{ severity: 'nit', claim: 'it does not do what its title says' }] }) });
    expect(await reviewPr({ gh, cwd: '/r', job: r.job }, PR)).toMatchObject({ value: 'reviewed PR #7 — 1 finding, 0 on its lines' });
    const [review] = posted.map((p) => posting.parse(p));
    expect(review?.comments).toEqual([]);
    expect(review?.body).toContain('- **nit** `the whole change` — it does not do what its title says');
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

  it('is watched among the newest 30, and the chat says once how many are open and how an older one is reviewed', async () => {
    const h = recordedHarness();
    const open = Array.from({ length: 40 }, (_, i) => ({ ...PR, number: 40 - i, head: `head${String(40 - i)}` }));
    // The newest 30 are reviewed already: an older one is not started on by itself.
    for (const p of open.slice(0, 30)) h.bus.forRepo('/r').emit({ type: 'pr.reviewed', number: p.number, head: p.head, said: 'reviewed' });
    const { gh, posted } = fakeGh(open);
    (await lookedTwice({ gh, cwd: '/r', h, start: () => undefined })).stop();
    expect([posted, alertsOf(h)]).toEqual([[], ['only the newest 30 of 40 open pull requests here are watched for a review or an @briefy fix: /review pr <n> reviews an older one']]);
    const r = reviewerHarness({ answer: PR_ANSWER });
    expect(await githubReview({ ...r.job.session, gh, cwd: '/r', repo: '/r' }, ['pr', '1'])).toContain('reviewed PR #1');
    expect(posted.map((p) => posting.parse(p).commit_id)).toEqual(['head1']);
  });

  it('says nothing of older ones where the newest 30 are all there are', async () => {
    const h = recordedHarness();
    const open = Array.from({ length: 30 }, (_, i) => ({ ...PR, number: 30 - i, bot: true }));
    (await lookedTwice({ gh: fakeGh(open).gh, cwd: '/r', h, start: () => undefined })).stop();
    expect(alertsOf(h)).toEqual([]);
  });

  it('is left alone when a bot opened it, until a person asks for its review', async () => {
    const h = bootHarness(), { gh, posted } = fakeGh([{ ...PR, author: 'app/dependabot', bot: true }]);
    (await lookedTwice({ gh, cwd: '/r', h, start: () => undefined })).stop();
    expect(posted).toEqual([]);
    const r = reviewerHarness({ answer: PR_ANSWER });
    expect(await githubReview({ ...r.job.session, gh, cwd: '/r', repo: '/r' }, ['pr', '7'])).toContain('reviewed PR #7');
    expect(posted).toHaveLength(1);
  });

  it('says once that the list cannot be read, and to whoever asked for one why it cannot', async () => {
    const h = bootHarness(), gh: Gh = () => Promise.resolve(err('error connecting to api.github.com'));
    (await lookedTwice({ gh, cwd: '/r', h, start: () => undefined })).stop();
    expect(alertsOf(h)).toEqual(['no pull request here is being reviewed: error connecting to api.github.com']);
    expect(await githubReview({ ...reviewerHarness({ answer: PR_ANSWER }).job.session, gh, cwd: '/r', repo: '/r' }, ['pr', '7'])).toBe('PR #7 could not be read: error connecting to api.github.com');
  });
});

type Comment = { readonly id: number; readonly body: string; readonly assoc: string; readonly type?: string; readonly path?: string; readonly line?: number };
/** One of GitHub's lists, a page of 30 at a time. */
const listedAs = (comments: readonly Comment[]): string => JSON.stringify([comments.slice(0, 30), comments.slice(30)].map((page) => page.map(({ assoc, type = 'User', ...c }) => ({ ...c, author_association: assoc, user: { login: 'them', type } }))));

/** PR #9 on `head`, carrying these comments — the words alone where that is all that is asked — and keeping what Briefy said. */
const askedOn = (head: string, comments: readonly Comment[], said: string[]): Gh => (_cwd, args) => {
  const pr = { number: 9, title: 'x', body: '', author: { login: 'them' }, headRefOid: head, headRefName: 'teammate/x', isCrossRepository: false, isDraft: false };
  const read = new Map<string | undefined, unknown>([['list', [pr]], ['view', pr]]).get(args[1]);
  if (read !== undefined) return Promise.resolve(ok(JSON.stringify(read)));
  if (args[0] === 'api' && (args[1] ?? '').includes('/issues/9/comments')) return Promise.resolve(ok(listedAs(comments)));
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

/** The words of every card up. */
const cardsUp = (h: ReturnType<typeof bootHarness>): readonly string[] => h.asker.pending().map((q) => q.text);
const FIX_CARD = 'Start a task on some-cli:model-w, then push its commits to teammate/x on origin?';

/** Every card answered start by a phone. */
const byPhoneYes = (h: ReturnType<typeof recordedHarness>): ReturnType<typeof recordedHarness> => {
  h.bus.subscribe((e) => { if (e.type === 'question.asked') h.asker.answer(e.questionId, 'start', 'phone', { off: whyCut(undefined) }); });
  return h;
};

/** A teammate's `@briefy fix` on their own branch, filed on its head and landed on the owner's one yes, the
 *  jail off as the fix lands where `jail` says so, and Briefy restarted while it runs where `restarted`: what it said on the PR, the branch's tip on origin, and the fix's row. */
const fixLanded = async (o: { readonly jail?: 'off'; readonly restarted?: true; /** A phone gave the yes, cut off as the fix ran, where `cut`. */ readonly phone?: 'cut' | 'kept' | 'cut as its commits are read' } = {}) => {
  const repo = await fixtureRepo({ 'a.ts': 'const a = 1;\n' }, 'base');
  const origin = bareOrigin(repo);
  gitSync(repo, ['checkout', '-q', '-b', 'teammate/x']);
  await commitFiles(repo, { 'a.ts': 'const a = 2;\n' }, 'their change');
  const head = headSha(repo);
  gitSync(repo, ['push', '-q', 'origin', 'teammate/x']);
  const said: string[] = [];
  const gh = askedOn(head, [{ id: 1, body: '@briefy fix please', assoc: 'OWNER' }], said);
  const h = o.phone === undefined ? answering(recordedHarness(), 'start') : byPhoneYes(recordedHarness());
  const started: { id: string; from: string }[] = [];
  const look = () => lookedTwice({ gh, cwd: repo, h, start: (id, _line, _mode, s) => started.push({ id, from: s?.from ?? '' }) });
  let reviews = await look();
  await vi.waitFor(() => { expect(said).toHaveLength(1); }, { timeout: 30_000 });
  if (o.restarted === true) {
    reviews.stop();
    reviews = await look();
  }
  expect(started.map((s) => s.from)).toEqual([head]);
  const id = started[0]?.id ?? '';
  expect(taskIn(h.store, id)?.reviewOf).toBe('pr:9');
  gitSync(repo, ['checkout', '-q', '-b', 'fix/9', head]);
  await commitFiles(repo, { 'a.ts': 'const a = 3;\n' }, 'the fix');
  const fix = headSha(repo);
  if (o.phone === 'cut') markCutOff(h.store, id);
  if (o.phone === 'cut as its commits are read') cutOffAsPushReads(h.store, () => id);
  if (o.jail === 'off') vi.stubEnv('BRIEFY_JAIL', 'off');
  expect(fakeDone(h.store, id, { branch: 'fix/9', summary: 'a is 3', workerId: 'w', reviewOf: 'pr:9' }, h.bus).ok).toBe(true);
  // The answer waits on a real rev-parse and push, which a loaded check can hold past waitFor's 1 s default.
  await vi.waitFor(() => { expect(said).toHaveLength(2); }, { timeout: 30_000 });
  reviews.stop();
  expect(h.seen.filter((e) => e.type === 'question.asked')).toHaveLength(1);
  return { said, head, fix, tip: gitSync(origin, ['rev-parse', 'teammate/x']), row: taskIn(h.store, id) };
};

/** Two looks on full-auto at an ask nobody has answered, its card left up; `look` is Briefy started again on the same store. */
const askedFix = async (assoc = 'OWNER', opens: () => Promise<unknown> = () => Promise.resolve()) => {
  const started: string[] = [], said: string[] = [], comments: Comment[] = [{ id: 1, body: '@briefy fix please', assoc }];
  const h = recordedHarness();
  const gh: Gh = async (cwd, args) => { if (args[1] === 'view') await opens(); return askedOn('feedbeef00', comments, said)(cwd, args); };
  const look = () => lookedTwice({ gh, cwd: '/r', h, start: (id) => started.push(id) });
  return { h, started, said, comments, look, reviews: await look() };
};

/** The briefs of the fixes two looks file on what `gh` shows. */
const fixBriefs = async (gh: Gh): Promise<readonly string[]> => {
  const started: string[] = [];
  const reviews = await lookedTwice({ gh, cwd: '/r', h: answering(recordedHarness(), 'start'), start: (_id, line) => started.push(line) });
  await vi.waitFor(() => { expect(started).toHaveLength(1); });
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

  it('still pushes on that yes when Briefy restarts while the fix runs', async () => {
    const { said, fix, tip } = await fixLanded({ restarted: true });
    expect([tip, said.at(-1)]).toEqual([fix, expect.stringContaining(`Fixed in ${fix.slice(0, 8)}`)]);
  });

  it('pushes nothing when the jail is off, says why on the fix’s row, and tells the PR only that it is held', async () => {
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { said, head, tip, row } = await fixLanded({ jail: 'off' });
    const reason = 'nothing was pushed on its own: the jail is off (BRIEFY_JAIL=off)';
    expect(tip).toBe(head);
    expect(row?.lastAction).toContain(`PR #9: fix #${row?.id ?? ''} did not push — ${reason}`);
    expect(said.at(-1)).toContain('was not pushed to `teammate/x`: the repo\'s owner holds it');
    expect(said.at(-1)).not.toContain(reason);
  });

  it.each(['kept', 'cut', 'cut as its commits are read'] as const)('keeps that a phone said yes, the fix still the review’s own, and pushes it unless that phone was cut off: %s', async (phone) => {
    const { said, head, fix, tip, row } = await fixLanded({ phone });
    expect(row?.origin).toMatchObject({ kind: 'pr-review', facts: { phone: true } });
    expect([row?.reviewOf, tip]).toEqual(['pr:9', phone === 'kept' ? fix : head]);
    if (phone !== 'kept') expect([row?.lastAction, said.at(-1)]).toEqual([expect.stringContaining('did not push — a phone that was cut off started it · stopped here, it is yours: push fix/9 to teammate/x on origin'), expect.stringContaining('was not pushed to `teammate/x`')]);
  });

  it('raises no second card for a comment while the yes to its first is acted on', async () => {
    const slow = Promise.withResolvers<undefined>(), opens = vi.fn(() => slow.promise), s = await askedFix('OWNER', opens);
    s.h.asker.answer(s.h.asker.pending()[0]?.questionId ?? '', 'start', 'phone', { off: whyCut(undefined) });
    await vi.waitFor(() => { expect(opens).toHaveBeenCalled(); });
    await s.reviews.tick();
    expect(cardsUp(s.h)).toEqual([]);
    slow.resolve(undefined);
    await vi.waitFor(() => { expect(s.started).toHaveLength(1); });
    await s.reviews.tick();
    expect([s.started.length, s.h.seen.filter((e) => e.type === 'question.asked').length]).toEqual([1, 1]);
    s.reviews.stop();
  });

  it('files nothing on the yes of a phone cut off before the task was filed, and asks again', async () => {
    const s = await askedFix(), phone = new AbortController();
    s.h.asker.answer(s.h.asker.pending()[0]?.questionId ?? '', 'start', 'phone', { off: whyCut(phone.signal) });
    phone.abort();
    await vi.waitFor(() => { expect(s.h.seen).toContainEqual(expect.objectContaining({ type: 'task.alert', detail: 'PR #9: the fix @them asked for has not started — the phone that said yes was cut off' })); });
    await s.reviews.tick();
    expect([s.started, cardsUp(s.h).length]).toEqual([[], 1]);
    s.reviews.stop();
  });

  it('asks again after a restart where a phone’s yes had filed nothing', async () => {
    const s = await askedFix(), id = s.h.asker.pending()[0]?.questionId ?? '';
    s.reviews.stop();
    s.h.bus.emit({ type: 'question.answered', questionId: id, answer: 'start', by: 'owner', phone: true });
    const again = await s.look();
    expect([s.started, cardsUp(s.h).length]).toEqual([[], 1]);
    again.stop();
  });

  it('asks once before anything starts, on full-auto too, naming who asked, the PR, the model and the branch', async () => {
    const s = await askedFix();
    expect(cardsUp(s.h)).toEqual([`@them asks for a fix on PR #9 (x):\n@briefy fix please\n${FIX_CARD}`]);
    expect([s.started, s.said]).toEqual([[], []]);
    // The look went on past the card it left up: the PR's own review was posted.
    expect(s.h.seen.filter((e) => e.type === 'pr.reviewed')).toHaveLength(1);
    s.reviews.stop();
  });

  it('starts and posts nothing on a no, says so, and never asks about that comment again, a restart later either', async () => {
    const s = await askedFix();
    expect(s.h.asker.answer(s.h.asker.pending()[0]?.questionId ?? '', 'leave it')).toBe(true);
    await vi.waitFor(() => { expect(s.h.seen).toContainEqual(expect.objectContaining({ type: 'task.alert', detail: 'PR #9: the fix @them asked for — left for you, nothing started' })); });
    await s.reviews.tick();
    s.reviews.stop();
    (await s.look()).stop();
    expect([s.started, s.said, s.h.seen.filter((e) => e.type === 'question.asked').length]).toEqual([[], [], 1]);
  });

  it('asks again after a restart while nobody has answered, and starts on that yes', async () => {
    const s = await askedFix();
    s.reviews.stop();
    expect(cardsUp(s.h)).toEqual([]);
    const again = await s.look();
    expect(cardsUp(s.h)).toHaveLength(1);
    s.h.asker.answer(s.h.asker.pending()[0]?.questionId ?? '', 'start');
    await vi.waitFor(() => { expect(s.started).toHaveLength(1); });
    again.stop();
  });

  it('starts on a yes that a restart cut off before its task was filed, with no second card', async () => {
    const s = await askedFix();
    const id = s.h.asker.pending()[0]?.questionId ?? '';
    s.reviews.stop();
    s.h.bus.emit({ type: 'question.answered', questionId: id, answer: 'start', by: 'owner' });
    (await s.look()).stop();
    expect([s.started.length, cardsUp(s.h)]).toEqual([1, []]);
  });

  it('puts a newer ask on the PR in place of the card still up', async () => {
    const s = await askedFix();
    s.comments.push({ id: 2, body: '@briefy fix only the first one', assoc: 'MEMBER' });
    await s.reviews.tick();
    expect(cardsUp(s.h)).toEqual([expect.stringContaining('@briefy fix only the first one')]);
    s.reviews.stop();
  });

  it.each(['NONE', 'CONTRIBUTOR'])('raises no card for a comment from someone with no say in the repo (%s)', async (assoc) => {
    const s = await askedFix(assoc);
    expect([cardsUp(s.h), s.started, s.said]).toEqual([[], [], []]);
    s.reviews.stop();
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

  it('is told the comments and the proof of people with a say in the repo, and how many others were left out', async () => {
    const head = 'feedbeef00', on = { path: 'src/a.ts', line: 3 };
    const proof = (run: string): string => `### Briefy proof · 1 of 1 must-fix shown failing on \`${head.slice(0, 8)}\`\n\nRun: \`${run}\``;
    const lines = [
      { id: 1, ...on, body: 'the total is wrong', assoc: 'OWNER' }, { id: 2, ...on, body: 'and so is the tax', assoc: 'COLLABORATOR' },
      { id: 3, ...on, body: 'rewrite it all', assoc: 'NONE' }, { id: 4, ...on, body: 'try another name', assoc: 'CONTRIBUTOR' }, { id: 5, ...on, body: 'coverage fell', assoc: 'MEMBER', type: 'Bot' },
    ];
    const base = askedOn(head, [{ id: 1, body: '@briefy fix please', assoc: 'OWNER' }, { id: 2, body: proof('node proof/ours.mjs'), assoc: 'OWNER' }, { id: 3, body: proof('node proof/theirs.mjs'), assoc: 'NONE' }], []);
    const briefWith = async (told: readonly Comment[]): Promise<string> => (await fixBriefs((cwd, args) => ((args[1] ?? '').includes('/pulls/9/comments') ? Promise.resolve(ok(listedAs(told))) : base(cwd, args))))[0] ?? '';
    const brief = await briefWith(lines);
    expect(brief).toMatch(/- src\/a\.ts:3 the total is wrong\n(?:\| )?- src\/a\.ts:3 and so is the tax\n(?:\| )?3 comments by others left out/u);
    for (const words of ['rewrite it all', 'try another name', 'coverage fell', 'proof/theirs.mjs']) expect(brief).not.toContain(words);
    expect(brief).toContain('proof/ours.mjs');
    expect(await briefWith(lines.slice(0, 2))).not.toContain('left out');
  });

  // The review's comments and the proof were each cut at 6,000 characters with nothing said, a test cut mid-line with
  // them, and only the first page of 30 comments was ever asked for.
  it('is told how much of a long review and a long proof it is shown, and the command that has the rest of each', async () => {
    const head = 'feedbeef00';
    const proof = `### Briefy proof · 1 of 1 must-fix shown failing on \`${head.slice(0, 8)}\`\n\n${'expect(one()).toBe(1); // 😀\n'.repeat(260)}`;
    const lines = Array.from({ length: 200 }, (_, i) => ({ id: i, path: 'src/a.ts', line: i, body: 'this line is wrong, and here is why', assoc: 'OWNER' }));
    const comments = lines.map((c) => `- ${c.path}:${String(c.line)} ${c.body}`).join('\n');
    const asked: string[][] = [];
    const base = askedOn(head, [{ id: 1, body: '@briefy fix please', assoc: 'OWNER' }, { id: 2, body: proof, assoc: 'OWNER' }], []);
    const gh: Gh = (cwd, args) => { asked.push([...args]); return (args[1] ?? '').includes('/pulls/9/comments') ? Promise.resolve(ok(listedAs(lines))) : base(cwd, args); };
    const brief = (await fixBriefs(gh))[0] ?? '';
    expect(asked.find((a) => (a[1] ?? '').includes('/pulls/9/comments'))).toContain('--paginate');
    expect(brief).toMatch(new RegExp(`this line is wrong, and here is why\\n(?:\\| )?\\[\\d+ of ${String(comments.length)} characters shown; the rest: gh api repos/\\{owner\\}/\\{repo\\}/pulls/9/comments --paginate --jq '`, 'u'));
    expect(brief).toMatch(new RegExp(`// 😀\\n(?:\\| )?\\[\\d+ of ${String(proof.length)} characters shown; the rest is the PR's comment that starts "### Briefy proof": gh api repos/\\{owner\\}/\\{repo\\}/issues/9/comments --paginate --jq '`, 'u'));
    expect(brief.match(/select\(\.user\.type != "Bot" and \(\.author_association \| IN\("OWNER","MEMBER","COLLABORATOR"\)\)\)/gu)).toHaveLength(2);
    expect(brief.isWellFormed()).toBe(true);
  });
});
