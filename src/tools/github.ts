// GitHub as the user, read-only (2026-09-24: "i have submitted a proposal for northwind dev fund 2.0, check the status"
// — the proposal was the user's own pull request, northwind-labs/northwind-dev-fund#142, one `gh search` away, and the
// front guessed a marketing site instead). Through the developer's own `gh` login, run by the daemon as `/pr` is
// (`harness/gh.ts`); a worker never reaches it. Two reads and nothing else — the tool builds every `gh` line itself,
// so no write verb and no `gh api -f` (a POST) can be asked of it:
//   mine  the user's own pull requests and issues, anywhere on GitHub, matching some words — all the words, else any
//         of them (GitHub's search wants every word, and "northwind dev fund 2.0" matched nothing), else their most
//         recently updated ones, for the model to pick from by title and repo
//   read  one pull request or issue by its URL: its state, its review, its labels and what was said on it, the latest
//         first and the rest a page at a time — where a status is said
import { z } from 'zod';
import { fit, pageOf } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import { gh as realGh, type Gh } from '../harness/gh.js';
import { defineTool, toolOk, type Tool } from './types.js';

/** A person waits on the turn: a slow network ends the call rather than the turn. */
const GH_MS = 20_000;
/** What a search brings back: enough to pick from, few enough to read. */
const FOUND = 10;
const RECENT = 20;
/** What one read brings of what was said: this many items, this much of each; the rest is a call away. */
const COMMENTS = 5;
const COMMENT_CHARS = 1500;
/** The shortest word a search is made of: "of", "my" and "2.0" find nothing. */
const SHORTEST = 3;
/** Words too short or too common to find anything by: "check the status of my proposal" searches "proposal". */
const QUIET = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'where', 'status', 'check', 'mine', 'have', 'has', 'submitted', 'sent', 'about', 'into', 'your', 'you', 'did']);
const FIELDS = 'number,title,url,state,repository,isPullRequest,updatedAt,commentsCount';

type Found = { readonly repo: string; readonly number: number; readonly title: string; readonly url: string; readonly state: string; readonly pr: boolean; readonly updated: string; readonly comments: number };
const found = z.array(z.object({ number: z.number(), title: z.string(), url: z.string(), state: z.string(), repository: z.object({ nameWithOwner: z.string() }), isPullRequest: z.boolean(), updatedAt: z.string(), commentsCount: z.number() }));

/** The words a search is made of: the meaningful ones, each once. */
export const wordsOf = (text: string): readonly string[] => [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}#-]+/u).filter((w) => w.length >= SHORTEST && !QUIET.has(w)))];

/** What a PR or an issue has said — a comment, a review with words, and (for a PR) a comment on its lines: a maintainer's verdict is as often a review comment as a comment (2026-09-24, #142: the
 *  SIG member's "this proposal is 3-4 months early" was a review comment, and the first read missed it). */
const SAID = (kind: string, at: string, author: string): string => `{author: ${author}, at: ${at}, kind: ${kind}, body}`;
const DESCRIPTION = 'description';
const WRITTEN = SAID(`"${DESCRIPTION}"`, '.createdAt', '.author.login');
const COMMENTED = `[${WRITTEN}] + [.comments[] | ${SAID('"comment"', '.createdAt', '.author.login')}]`;
const REVIEWED = `[.reviews[] | select(.body != "") | ${SAID('("review, " + (.state | ascii_downcase))', '.submittedAt', '.author.login')}]`;
const PR_VIEW = { json: 'number,title,state,isDraft,url,updatedAt,reviewDecision,labels,comments,reviews,latestReviews,author,createdAt,body', jq: `{number, title, state, draft: .isDraft, url, updated: .updatedAt, author: .author.login, review: .reviewDecision, labels: [.labels[].name], reviewers: [.latestReviews[] | {author: .author.login, state}], said: (${COMMENTED} + ${REVIEWED})}` };
const ISSUE_VIEW = { json: 'number,title,state,url,updatedAt,labels,comments,author,createdAt,body', jq: `{number, title, state, url, updated: .updatedAt, author: .author.login, labels: [.labels[].name], said: ${COMMENTED}}` };
/** A PR's comments on its lines, which `gh pr view` does not carry: read from the API, a GET, every page of them. */
const onLines = z.array(z.array(z.object({ user: z.object({ login: z.string() }).nullable(), created_at: z.string(), path: z.string(), body: z.string() })));

type GithubDeps = { readonly gh: Gh; readonly cwd: string; readonly signal?: AbortSignal };

const run = (d: GithubDeps, args: readonly string[]): Promise<Result<string, string>> => d.gh(d.cwd, args, { timeoutMs: GH_MS, ...(d.signal === undefined ? {} : { signal: d.signal }) });

/** JSON from gh, or why not. */
const json = (said: Result<string, string>): Result<unknown, string> => {
  if (!said.ok) return said;
  try {
    return ok(JSON.parse(said.value));
  } catch {
    return err('gh answered with no JSON');
  }
};

/** A search of the user's own, by the words given (none: their most recently updated): the first `limit`, and
 *  whether there are more — one more is asked for than is shown, gh's search giving no count. */
type Searched = { readonly items: readonly Found[]; readonly more?: string };
const search = async (d: GithubDeps, words: readonly string[], limit: number): Promise<Result<Searched, string>> => {
  const said = json(await run(d, ['search', 'issues', ...words, '--author', '@me', '--include-prs', '--sort', 'updated', '--limit', String(limit + 1), '--json', FIELDS]));
  if (!said.ok) return said;
  const rows = found.safeParse(said.value);
  if (!rows.success) return err('gh answered in a shape this tool does not read');
  const page = pageOf(rows.data.map((r) => ({ repo: r.repository.nameWithOwner, number: r.number, title: r.title, url: r.url, state: r.state, pr: r.isPullRequest, updated: r.updatedAt, comments: r.commentsCount })), 0, limit);
  return ok({ items: page.items, ...(page.next === undefined ? {} : { more: `only the ${String(limit)} most recently updated are shown and more match — more words narrow it` }) });
};

/** The user's own PRs and issues matching the words: all of them, else any, else the most recent. */
const mine = async (d: GithubDeps, text: string): Promise<Result<Searched & { readonly matched: string }, string>> => {
  const words = wordsOf(text);
  if (words.length > 0) {
    const all = await search(d, words, FOUND);
    if (!all.ok) return all;
    if (all.value.items.length > 0) return ok({ matched: 'all the words', ...all.value });
    if (words.length > 1) {
      const any = await search(d, words.flatMap((w, i) => (i === 0 ? [w] : ['OR', w])), FOUND);
      if (!any.ok) return any;
      if (any.value.items.length > 0) return ok({ matched: 'any of the words — pick by title and repo', ...any.value });
    }
  }
  const recent = await search(d, [], RECENT);
  return recent.ok ? ok({ matched: 'none of the words: the most recently updated — pick by title and repo', ...recent.value }) : recent;
};

const item = z.object({ author: z.string().nullable(), at: z.string(), kind: z.string(), body: z.string(), file: z.string().optional() });
const view = z.looseObject({ said: z.array(item) });

type Item = z.infer<typeof item>;
const newestFirst = (said: readonly Item[]): readonly Item[] => [...said].sort((a, b) => b.at.localeCompare(a.at));
/** Where a read stands in what was said: `from` items in from the newest, `char` characters into that one. */
type Place = { readonly from: number; readonly char: number };

/** What its author wrote, on the first page read, with where to go on in it when it is long. It is the oldest thing
 *  said too, so the rest of it pages as any comment's does. */
const written = (said: readonly Item[], at: Place): Readonly<Record<string, unknown>> => {
  const own = said.find((c) => c.kind === DESCRIPTION);
  if (own === undefined || at.from > 0 || at.char > 0) return {};
  const part = fit(own.body, COMMENT_CHARS, 0);
  return { description: part.text, ...(part.next === undefined ? {} : { more_description: { from: newestFirst(said).indexOf(own), from_char: part.next } }) };
};

/** One page of what was said, counted from the newest and shown oldest first: how many there were in all, `next` the
 *  `from` of the page before it in time, and on an item longer than a page shows, `more` — the `from` and `from_char`
 *  that go on with it. */
const pageSaid = (said: readonly Item[], at: Place): Readonly<Record<string, unknown>> => {
  const page = pageOf(newestFirst(said), at.from, COMMENTS);
  const latest = page.items.map((c, i) => {
    const part = fit(c.body, COMMENT_CHARS, i === 0 ? at.char : 0);
    return { ...c, body: part.text, ...(part.next === undefined ? {} : { more: { from: at.from + i, from_char: part.next } }) };
  });
  return { said: page.total, latest: latest.toReversed(), ...(page.next === undefined ? {} : { next: page.next }) };
};

/** One PR or issue with its state and a page of what was said on it — comments, reviews, comments on its lines. */
const readOne = async (d: GithubDeps, url: string, place: Place): Promise<Result<unknown, string>> => {
  const at = partsOf(url);
  if (at === null) return err(`not a GitHub pull request or issue URL: ${url} — github mine finds the user's own, with their URLs`);
  const shape = at.pr ? PR_VIEW : ISSUE_VIEW;
  const got = json(await run(d, [at.pr ? 'pr' : 'issue', 'view', url, '--json', shape.json, '--jq', shape.jq]));
  if (!got.ok) return got;
  const v = view.safeParse(got.value);
  if (!v.success) return err('gh answered in a shape this tool does not read');
  const { said: whole, ...rest } = v.data;
  const lines = at.pr ? await onLinesOf(d, at) : ok([]);
  const said = [...whole, ...(lines.ok ? lines.value : [])];
  return ok({ ...rest, ...written(said, place), ...pageSaid(said, place), ...(lines.ok ? {} : { unread: `the comments on its lines could not be read — ${lines.error}` }) });
};

type Parts = { readonly owner: string; readonly repo: string; readonly number: string; readonly pr: boolean };
/** A PR or an issue URL, taken apart — null for anything else. */
const partsOf = (url: string): Parts | null => {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)/u.exec(url);
  return m === null ? null : { owner: m[1] ?? '', repo: m[2] ?? '', number: m[4] ?? '', pr: m[3] === 'pull' };
};

/** A PR's comments on its lines, or why they could not be read. */
const onLinesOf = async (d: GithubDeps, at: Parts): Promise<Result<readonly Item[], string>> => {
  const got = json(await run(d, ['api', `repos/${at.owner}/${at.repo}/pulls/${at.number}/comments`, '--paginate', '--slurp']));
  if (!got.ok) return got;
  const pages = onLines.safeParse(got.value);
  return pages.success ? ok(pages.data.flat().map((c) => ({ author: c.user?.login ?? null, at: c.created_at, kind: 'review comment', file: c.path, body: c.body }))) : err('gh answered in a shape this tool does not read');
};

/** The tool on a `gh` of its own: the real one, or a test's. */
export const githubWith = (g: Gh): Tool =>
  defineTool({
    name: 'github',
    description:
      "GitHub as the user, through their own gh login, read-only. mine: the user's OWN pull requests and issues anywhere on GitHub matching some words — a proposal, an application, a submission, a bug they filed, a PR of theirs — whenever they say \"my …\", \"I submitted …\", \"I opened …\", or ask a status of something they made that may live on GitHub; answers repo, number, title, state and URL (all the words, else any, else their most recent — pick by title and repo). read: one pull request or issue by its URL — state, review, labels and what was said on it, where its status is said: `said` counts every comment, review and comment on its lines, `latest` is the newest five, and `next` is the `from` that gets the five before them; a comment longer than 1,500 characters carries `more`, the `from` and `from_char` that go on with it. Read the one mine found before answering. Answer from what it returned, with the URL. NOT for: this repo's own tasks and PRs (board, act) · a web page that is not a PR or an issue (browser).",
    schema: z.object({ mine: z.string().optional().describe('words for the user\'s own PRs and issues; empty: their most recent'), read: z.string().min(1).optional().describe('a GitHub pull request or issue URL'), from: z.number().int().nonnegative().default(0).describe('with read: how many of the newest comments to skip — a next it gave'), from_char: z.number().int().nonnegative().default(0).describe('with read: where in the newest comment of the page to start — a more it gave') }),
    permission: 'read',
    cost: 'io',
    handler: async (input, ctx): Promise<Result<unknown, string>> => {
      const d: GithubDeps = { gh: g, cwd: ctx.cwd, ...(ctx.signal === undefined ? {} : { signal: ctx.signal }) };
      if ((input.mine === undefined) === (input.read === undefined)) return err('github takes one of mine or read');
      if (input.read !== undefined) return readOne(d, input.read, { from: input.from, char: input.from_char });
      const got = await mine(d, input.mine ?? '');
      return got.ok ? toolOk(got.value) : got;
    },
  });

export const github = githubWith(realGh);
