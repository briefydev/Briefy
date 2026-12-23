// **Briefy reviews anyone's pull request** — a person's too — and answers on GitHub: what the PR does, file by file, and
// each defect on its own line with the code that fixes it, on the models the owner already signs in with:
//   · each of the newest open PRs Briefy did not open, once per head (`/review prs on`), or any one (`/review pr 12`);
//   · a diff too big for one call is read whole, in parallel calls a batch of files each — never cut and called clean;
//   · each finding on a line the diff shows is a line comment, with a ```suggestion block GitHub applies in one click;
//     one on a line the diff does not show is listed in the summary, never dropped;
//   · the review says how to hand the fixing to Briefy (`@briefy fix`).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { REVIEW } from '../core/budgets.js';
import { fitted, packed } from '../core/fit.js'; import { placeOf } from '../core/hunks.js'; import { placeRead } from '../workers/report.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { readConfig, writeConfig, type Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import type { Store } from '../memory/store.js';
import { postedJson } from '../providers/posted.js';
import { gh as realGh, type Gh } from './gh.js';
import { repoKey } from '../core/same-path.js';
import type { StartTask } from '../tools/types.js';
import { reviewFixes, type Askable } from './pr-review-fix.js';
import { noteOnce } from '../memory/store-notices.js';
import { OWN_MARK } from './pr-read.js';
import { git } from './results.js';
import { everyLook, type Away } from './looks.js';
import { proofBody, proofLine, proveClaims } from './prove.js';
import { reviewNotes, reviewTalk } from './pr-talk.js';
import type { KeepDeps } from './keep-or-ask.js';
import { createCurator } from '../memory/curator.js';
import { blockingIn } from './severity.js';
import { reviewerAsk, reviewerOutput, reviewerResult, type ReviewerJob } from './review-session.js';
import { namedJob } from './review-name.js';

/** An open PR, as the review reads it. */
export type Foreign = { readonly number: number; readonly title: string; readonly body: string; readonly author: string; readonly head: string; readonly branch?: string; readonly base?: string; readonly fork?: boolean; readonly bot?: boolean };

/** The newest open PRs a look watches: each is two calls on the owner's hourly allowance at GitHub, and a paid review. */
const WATCHED = 30;
const FIELDS = 'number,title,body,author,headRefOid,headRefName,baseRefName,isCrossRepository,isDraft,state';
const pull = z.object({ number: z.number(), title: z.string().default(''), body: z.string().default(''), author: z.object({ login: z.string().default(''), is_bot: z.boolean().default(false) }).default({ login: '', is_bot: false }), headRefOid: z.string(), headRefName: z.string().default(''), baseRefName: z.string().default('main'), isCrossRepository: z.boolean().default(false), isDraft: z.boolean().default(false), state: z.string().default('OPEN') });
const foreignOf = (p: z.infer<typeof pull>): Foreign => ({ number: p.number, title: p.title, body: p.body, author: p.author.login, head: p.headRefOid, branch: p.headRefName, base: p.baseRefName, fork: p.isCrossRepository, bot: p.author.is_bot });

/** What `gh` answered, read as `shape`; `what` names it where it cannot be. */
const readAs = async <T extends z.ZodType>(asked: ReturnType<Gh>, shape: T, what: string): Promise<Result<z.infer<T>, string>> => {
  const said = await asked;
  if (!said.ok) return said;
  const json = attempt((): unknown => JSON.parse(said.value));
  const read = shape.safeParse(json.ok ? json.value : null);
  return read.success ? ok(read.data) : err(`GitHub's ${what} could not be read`);
};

/** The newest open PRs that are no draft, and how many are open in all: null where GitHub did not say. */
const newestPrs = async (gh: Gh, cwd: string): Promise<Result<{ readonly prs: readonly Foreign[]; readonly of: number | null }, string>> => {
  const read = await readAs(gh(cwd, ['pr', 'list', '--state', 'open', '--limit', String(WATCHED), '--json', FIELDS]), z.array(pull), 'list of open pull requests');
  if (!read.ok) return read;
  const prs = read.value.filter((p) => !p.isDraft).map(foreignOf);
  if (read.value.length < WATCHED) return ok({ prs, of: read.value.length });
  const all = await readAs(gh(cwd, ['repo', 'view', '--json', 'pullRequests']), z.object({ pullRequests: z.object({ totalCount: z.number() }) }), 'count of open pull requests');
  return ok({ prs, of: all.ok ? all.value.pullRequests.totalCount : null });
};

const openPr = async (gh: Gh, cwd: string, n: number): Promise<Result<Foreign, string>> => {
  const read = await readAs(gh(cwd, ['pr', 'view', String(n), '--json', FIELDS]), pull, `answer about PR #${String(n)}`);
  if (!read.ok) return err(`PR #${String(n)} could not be read: ${read.error}`);
  return read.value.state === 'OPEN' && !read.value.isDraft ? ok(foreignOf(read.value)) : err(`PR #${String(n)} is not open for review here: it is ${read.value.isDraft ? 'a draft' : read.value.state.toLowerCase()}`);
};

const askable = (p: Foreign): Askable => ({ number: p.number, title: p.title, head: p.head, branch: p.branch ?? '', fork: p.fork ?? false });

/** One file of a pull request: its diff as text, and the new-side lines the diff shows — the lines a comment may sit on. */
export type FileDiff = { readonly path: string; readonly text: string; readonly lines: ReadonlySet<number> };

/** A pull request's files as GitHub lists them, 3,000 at most, a page at a time: each name a field, its hunks `patch`. */
const listedFiles = z.array(z.array(z.object({ filename: z.string(), status: z.string().default('changed'), patch: z.string().optional() })));
const LISTED_MOST = 3000;
const PAST_LISTED = `GitHub lists at most ${String(LISTED_MOST)} files of a pull request: any past these were not read`;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

const shownLines = (text: string): ReadonlySet<number> => {
  const shown = new Set<number>();
  let at = 0;
  for (const line of text.split('\n')) {
    const hunk = HUNK.exec(line);
    if (hunk !== null) at = Number(hunk[1]);
    else if (at > 0 && (line.startsWith('+') || line.startsWith(' '))) shown.add(at++);
  }
  return shown;
};

/** Every listed file under a line naming it. The name is never read off a diff's header, which writes an accent or a
 *  quote escaped and a space ambiguously; a file GitHub sent no hunks for is kept, and says so. */
export const filesIn = (listed: z.infer<typeof listedFiles>[number]): readonly FileDiff[] => [
  ...listed.map((f) => ({ path: f.filename, text: `diff of ${f.filename} (${f.status})\n${f.patch ?? 'GitHub sent no text diff of this file: it is binary, or its diff is too large for GitHub to send'}`, lines: shownLines(f.patch ?? '') })),
  ...(listed.length < LISTED_MOST ? [] : [{ path: '', text: PAST_LISTED, lines: new Set<number>() }]),
];

/** How much of the posted review the names of its unread files may take: GitHub refuses a review past 65,536 characters. */
const UNREAD_CHARS = 8000;
/** What the review did not read, in one line for the people on the PR; '' where it read everything. */
const unreadIn = (listed: z.infer<typeof listedFiles>[number]): string => {
  const names = listed.filter((f) => f.patch === undefined).map((f) => `\`${f.filename}\``);
  const [shown = []] = packed(names, UNREAD_CHARS, (name) => name.length);
  const rest = names.length - shown.length, undiffed = names.length === 0 ? [] : [`GitHub sent no text diff of ${shown.join(', ')}${rest === 0 ? '' : ` and ${String(rest)} more`}`];
  return [...undiffed, ...(listed.length < LISTED_MOST ? [] : [PAST_LISTED])].join('; ');
};

const HUNK_AT = /^@@ -(\d+)(?:,\d+)? \+(\d+)/u;
/** The old and new line numbers the line after `line` stands at. */
const stepped = (at: readonly [number, number], line: string): readonly [number, number] => {
  const hunk = HUNK_AT.exec(line);
  if (hunk !== null) return [Number(hunk[1]), Number(hunk[2])];
  if (line.startsWith('+')) return [at[0], at[1] + 1];
  if (line.startsWith('-')) return [at[0] + 1, at[1]];
  return line.startsWith(' ') ? [at[0] + 1, at[1] + 1] : at;
};

/** A file's diff in pieces of about `max` characters, cut between lines, each under the file's header; a piece that
 *  starts inside a hunk opens with a header naming where its lines are, so every line keeps its number. */
const piecesOf = (f: FileDiff, max: number): readonly FileDiff[] => {
  const lines = f.text.split('\n');
  const first = lines.findIndex((l) => HUNK.test(l));
  if (f.text.length <= max || first < 0) return [f];
  const head = lines.slice(0, first).join('\n');
  const out: string[][] = [];
  let piece: string[] = [], size = 0, at: readonly [number, number] = [0, 0];
  for (const line of lines.slice(first)) {
    if (piece.length > 0 && size + line.length > max - head.length) {
      out.push(piece);
      piece = HUNK_AT.test(line) ? [] : [`@@ -${String(at[0])} +${String(at[1])} @@ (the hunk goes on)`];
      size = piece[0]?.length ?? 0;
    }
    at = stepped(at, line);
    piece.push(line);
    size += line.length + 1;
  }
  out.push(piece);
  return out.map((p) => ({ ...f, text: `${head}\n${p.join('\n')}` }));
};

/** Files packed into calls of at most `max` characters; a file past it is read in pieces across calls. */
export const batches = (files: readonly FileDiff[], max: number): readonly (readonly FileDiff[])[] => packed(files.flatMap((file) => piecesOf(file, max)), max, (f) => f.text.length);

const finding = z.preprocess(placeRead, z.object({ path: z.string(), line: z.number().int(), severity: z.string().default('should-fix'), claim: z.string(), suggestion: z.string().default('') }));
const answer = z.object({ summary: z.string().default(''), files: z.array(z.object({ path: z.string(), change: z.string() })).default([]), findings: z.array(z.unknown()).default([]) });
type Finding = z.infer<typeof finding>;
type Part = { readonly summary: string; readonly files: readonly { readonly path: string; readonly change: string }[]; readonly findings: readonly Finding[]; readonly by?: string };

const PREFIX = [
  'You review a pull request as a senior engineer on the team would. Real defects first: bugs, broken behaviour, security, data loss, missing error handling, race conditions; then what would make it clearly better. No style opinions unless they hide a bug.',
  '`line` is the NEW file line number the finding is about. `suggestion` is the complete replacement for that one line — GitHub applies it as-is — or empty when the fix is not one line.',
  'Answer with this JSON object and nothing else: {"summary":"2-3 sentences: what this PR does and whether it is safe to merge","files":[{"path":"…","change":"one line"}],"findings":[{"path":"…","line":12,"severity":"must-fix|should-fix|nit","claim":"what is wrong and why","suggestion":""}]}',
].join('\n');

const TOKENS = 4000;
/** How much of a PR's own description the review reads. */
const BODY_CHARS = 2000;

/** What this repo's team told past reviews (`pr-talk.ts reviewNotes`), held to by every review after. */
const notesBlock = (notes: readonly string[]): readonly string[] => (notes.length === 0 ? [] : [['What this team has told past reviews here — hold to it:', ...notes.map((n) => `- ${n}`)].join('\n')]);

const askOn = async (pr: Foreign, o: { readonly part: readonly FileDiff[]; readonly notes: readonly string[]; readonly job?: ReviewerJob | undefined }): Promise<Part> => {
  const job = o.job === undefined ? undefined : { ...o.job, inputState: { ...o.job.inputState, head: pr.head } };
  const body = fitted(pr.body, BODY_CHARS, () => 'the rest of the description is not shown here');
  const said = await reviewerAsk(namedJob(job, `Review PR #${String(pr.number)}`, pr.title), [PREFIX, ...notesBlock(o.notes), `PR #${String(pr.number)} by ${pr.author}: ${pr.title}`, body, 'The diff:', ...o.part.map((f) => f.text)].join('\n\n'), TOKENS);
  const workers = o.job !== undefined;
  const schema = workers ? answer.extend({ summary: z.string(), files: answer.shape.files, findings: z.array(finding) }) : answer;
  const read = reviewerOutput(said, schema, { strict: workers, invalid: 'the reviewer answered something other than a PR review' });
  if (read === null) return { summary: '', files: [], findings: [] };
  return { ...read, by: said.ok ? said.value.by : '', findings: read.findings.flatMap((f) => { const one = finding.safeParse(f); return one.success ? [one.data] : []; }) };
};

const partsFor = (d: { readonly notes?: readonly string[]; readonly job?: ReviewerJob }, pr: Foreign, files: readonly FileDiff[]): Promise<Result<readonly Part[], string>> =>
  reviewerResult(Promise.all(batches(files, REVIEW.oneCallChars).map((part) => askOn(pr, { part, notes: d.notes ?? [], job: d.job }))), { strict: d.job !== undefined });

/** Marked as Briefy's, so a teammate's reply in its thread is known for one to answer (`pr-talk.ts`). A suggestion's
 *  trailing line breaks go from the first of them: tried from each, a long run of them costs its square. */
const commentOf = (f: Finding): string => [`**${f.severity}** — ${f.claim}`, ...(f.suggestion.trim() === '' ? [] : ['', '```suggestion', f.suggestion.replace(/(?<!\n)\n+$/u, ''), '```']), '', OWN_MARK].join('\n');

/** The review's own words: what the PR does, the walkthrough, the count, and what was found off the diff's lines. */
const bodyOf = (parts: readonly Part[], o: { readonly by: string; readonly inline: number; readonly outside: readonly Finding[]; readonly unread: string }): string =>
  [
    `${HEADING} · ${o.by}`,
    parts.map((p) => p.summary).filter((s) => s !== '').join(' '),
    ...(o.unread === '' ? [] : [`**Not read** — ${o.unread}`]),
    // One block: a blank line inside a table ends it, and GitHub drew the rows as loose text.
    ['| File | What changed |', '|---|---|', ...parts.flatMap((p) => p.files).map((f) => `| \`${f.path}\` | ${f.change.replace(/\|/gu, '/')} |`)].join('\n'),
    `**${String(o.inline + o.outside.length)} finding${o.inline + o.outside.length === 1 ? '' : 's'}** — ${String(o.inline)} on the lines below${o.outside.length === 0 ? '' : ':'}`,
    ...o.outside.map((f) => `- **${f.severity}** \`${placeOf(f)}\` — ${f.claim}`),
    '<sub>Reply `@briefy fix` and Briefy fixes these on this branch.</sub>',
  ].join('\n\n');

/** One review, posted on the PR's head. */
export const reviewPr = async (d: { readonly gh: Gh; readonly cwd: string; readonly notes?: readonly string[]; readonly job?: ReviewerJob }, pr: Foreign): Promise<Result<string, string>> => {
  if (d.job === undefined) return err('no model is signed in to review with');
  const pages = await readAs(d.gh(d.cwd, ['api', `repos/{owner}/{repo}/pulls/${String(pr.number)}/files`, '--paginate', '--slurp']), listedFiles, `list of the files of PR #${String(pr.number)}`);
  if (!pages.ok) return pages;
  const listing = pages.value.flat(), files = filesIn(listing);
  const read = await partsFor(d, pr, files);
  if (!read.ok) return read;
  const parts = read.value;
  const found = parts.flatMap((p) => p.findings);
  const onLine = (f: Finding): boolean => files.some((x) => x.path === f.path && x.lines.has(f.line));
  const inline = found.filter(onLine);
  const payload = { commit_id: pr.head, event: 'COMMENT', body: bodyOf(parts, { by: parts[0]?.by ?? '', inline: inline.length, outside: found.filter((f) => !onLine(f)), unread: unreadIn(listing) }), comments: inline.map((f) => ({ path: f.path, line: f.line, side: 'RIGHT', body: commentOf(f) })) };
  const dir = await mkdtemp(join(tmpdir(), 'briefy-review-'));
  try {
    const file = join(dir, 'review.json');
    await writeFile(file, postedJson(payload));
    const posted = await d.gh(d.cwd, ['api', '--method', 'POST', `repos/{owner}/{repo}/pulls/${String(pr.number)}/reviews`, '--input', file]);
    if (!posted.ok) return err(`the review of PR #${String(pr.number)} did not post: ${posted.error}`);
    return ok(`reviewed PR #${String(pr.number)} — ${String(found.length)} finding${found.length === 1 ? '' : 's'}, ${String(inline.length)} on its lines${await proved(d, { pr, musts: blockingIn(found) })}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** Each must-fix of a posted review written as a test and run on the PR's code, and the PR told which a test showed
 *  (`prove.ts`). Posted as its own comment once the tests have run, so the review itself is never kept waiting. */
const proved = async (d: { readonly gh: Gh; readonly cwd: string; readonly job?: ReviewerJob }, o: { readonly pr: Foreign; readonly musts: readonly Finding[] }): Promise<string> => {
  if (o.musts.length === 0) return '';
  await git(d.cwd, ['fetch', '--quiet', 'origin', `pull/${String(o.pr.number)}/head`]);
  const read = await reviewerResult(proveClaims({ cwd: d.cwd, job: namedJob(d.job, `Prove PR #${String(o.pr.number)}`, o.pr.title) }, { head: o.pr.head, claims: o.musts }), { strict: d.job !== undefined });
  if (!read.ok) return ` · proof failed: ${read.error}`;
  const proofs = read.value;
  // Nothing run is nothing to say on the PR: "not shown" for every one would read as a verdict no test gave.
  if (proofs.every((p) => p.verdict === 'none')) return ' · no must-fix could be written as a test';
  const posted = await d.gh(d.cwd, ['pr', 'comment', String(o.pr.number), '--body', proofBody(o.pr.head, proofs)]);
  return posted.ok ? proofLine(proofs) : ` · the proof did not post: ${posted.error.split('\n')[0] ?? ''}`;
};

const setReviews = async (folder: string, o: { readonly on: boolean }): Promise<Result<string, string>> => {
  const now = (await readConfig(paths.config)).prReviews.filter((f) => f !== folder);
  const saved = await writeConfig(paths.config, { prReviews: o.on ? [...now, folder] : now });
  return saved.ok ? ok(o.on ? `Briefy now reviews the newest ${String(WATCHED)} open PRs here, but its own and a bot's — on GitHub, once per push` : 'Briefy reviews PRs here only when asked: /review pr <n>') : saved;
};

/** **Already reviewed is on GitHub itself**: a Briefy review at this head, whichever daemon or store posted it — so a
 *  second machine, a lost log or a restart never posts one twice. */
const HEADING = '### Briefy review';
const onGitHub = async (gh: Gh, cwd: string, pr: Foreign): Promise<boolean> => {
  const said = await gh(cwd, ['api', `repos/{owner}/{repo}/pulls/${String(pr.number)}/reviews`, '--jq', `[.[] | select(.body | startswith("${HEADING}")) | .commit_id]`]);
  return said.ok && said.value.includes(pr.head);
};

const EVERY_MS = 120_000;
/** A look reviews at most this many heads: a burst of PRs is read over several looks, not all at once. */
const AT_A_LOOK = 2;

export type PrReviews = { readonly tick: () => Promise<void>; readonly stop: () => void };

/** **Every PR, once per head** — where the owner turned it on. PRs Briefy opened are its own watch's (`pr-watch.ts`). */
export const createPrReviews = (d: KeepDeps & { readonly gh: Gh; readonly cwd: string; readonly folder: string; readonly store: Store; readonly bus: EventBus; readonly repo: string; readonly start: StartTask; readonly everyMs?: number; readonly on?: () => Promise<boolean>; readonly config?: () => Config; readonly worker?: () => string }): PrReviews => {
  const fixes = reviewFixes({ ...d, open: async (n) => { const pr = await openPr(d.gh, d.cwd, n); return pr.ok ? askable(pr.value) : null; } });
  const job: ReviewerJob = { session: d };
  const talk = reviewTalk({ ...d, job, curator: createCurator(d.store, d.bus, d.repo) });
  const on = async (): Promise<boolean> => {
    if (d.on !== undefined) return d.on();
    return (d.config?.() ?? await readConfig(paths.config)).prReviews.includes(d.folder);
  };
  // A head tried is a head done, posted or failed: a review is paid, so one that failed is tried again on a new commit or
  // on `/review pr`, never on the timer. A log that cannot be read ends the look, so nothing is paid for twice.
  const seen = (pr: Pick<Foreign, 'number' | 'head'>): boolean => {
    const rows = d.store.aboutPr('pr.reviewed', pr.number);
    if (!rows.ok) throw rows.error;
    return rows.value.some((e) => e.type === 'pr.reviewed' && e.head === pr.head && (e.repo ?? '') === d.repo);
  };
  const ours = (): ReadonlySet<number> => {
    const rows = d.store.prsOf(d.repo);
    return new Set((rows.ok ? rows.value : []).map((p) => p.number));
  };
  /** This life's, beside the log's: a head is never reviewed twice while the log is still being written. */
  const reviewed = new Set<string>();
  /** What a look leaves out, said once for as long as it stands; null where it leaves nothing out. */
  const leftOut = (what: string, detail: string | null): void => {
    if (detail === null) d.store.unsay(`${d.folder} PRs ${what}`);
    else if (d.store.firstSaid(`${d.folder} PRs ${what}`, '', '')) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail });
  };
  const tried = (pr: Pick<Foreign, 'number' | 'head'>, said: Result<string, string>): void => {
    if (!said.ok) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `PR #${String(pr.number)} review failed: ${said.error} — a new commit on it is reviewed, and /review pr ${String(pr.number)} tries this one again` });
    d.bus.emit({ type: 'pr.reviewed', number: pr.number, head: pr.head, said: said.ok ? said.value : said.error, ...(said.ok ? {} : { failed: true as const }) });
  };
  const look = async (away: Away): Promise<void> => {
    if (!(await away(on()))) return;
    const mine = ours(), read = await away(newestPrs(d.gh, d.cwd));
    leftOut('list', read.ok ? null : `no pull request here is being reviewed: ${read.error}`);
    if (!read.ok) return;
    if (read.value.of !== null) leftOut('past the newest', read.value.of <= WATCHED ? null : `only the newest ${String(WATCHED)} of ${String(read.value.of)} open pull requests here are watched for a review or an @briefy fix: /review pr <n> reviews an older one`);
    const open = read.value.prs.filter((p) => !mine.has(p.number));
    // A teammate's `@briefy fix` on any of them (`pr-review-fix.ts`).
    for (const pr of open) {
      await away(fixes.look(askable(pr)));
      const talked = await reviewerResult(away(talk.look(pr)), { strict: true });
      if (!talked.ok) noteOnce(d, `${d.folder} PR #${String(pr.number)} threads`, pr.head, `PR #${String(pr.number)} thread reply failed: ${talked.error}`);
    }
    // A bot's PR is reviewed only when a person asks (`/review pr`); a person's words on it are read all the same.
    const due = open.filter((p) => p.bot !== true && !reviewed.has(`${String(p.number)}:${p.head}`) && !seen(p)).slice(0, AT_A_LOOK);
    for (const pr of due) {
      const key = `${String(pr.number)}:${pr.head}`;
      if (await away(onGitHub(d.gh, d.cwd, pr))) { reviewed.add(key); continue; }
      tried(pr, await away(reviewPr({ ...d, job, notes: reviewNotes(d.store, d.repo) }, pr)));
      reviewed.add(key);
    }
  };
  const looks = everyLook(look, d.everyMs ?? EVERY_MS, 'pr-review');
  return {
    tick: looks.tick,
    stop: () => {
      looks.stop();
      fixes.stop();
    },
  };
};

const USAGE = 'usage: /review pr <number> · /review prs on|off';

type Asked = { readonly gh?: Gh; readonly cwd: string; readonly bus: EventBus; readonly repo: string; readonly store: Store; readonly start: StartTask };
const reviewOne = async (d: Asked, n: number): Promise<Result<string, string>> => {
  const gh = d.gh ?? realGh, pr = await openPr(gh, d.cwd, n);
  if (!pr.ok) return pr;
  const reviewed = await reviewPr({ gh, cwd: d.cwd, job: { session: d }, notes: reviewNotes(d.store, d.repo) }, pr.value);
  // Kept as the watch keeps its own, so every-PR review never reads this head twice.
  if (reviewed.ok) d.bus.emit({ type: 'pr.reviewed', number: n, head: pr.value.head, said: reviewed.value });
  return reviewed;
};

/** `/review pr 12` and `/review prs on|off`: the typed line is the owner's word for what is posted on GitHub. */
export const githubReview = async (d: Asked, rest: readonly string[]): Promise<string> => {
  const [what = '', arg = ''] = rest;
  if (what === 'prs') return arg === 'on' || arg === 'off' ? said(await setReviews(repoKey(d.cwd), { on: arg === 'on' })) : USAGE;
  const n = Number(arg.replace(/^#/u, ''));
  return Number.isInteger(n) && n > 0 ? said(await reviewOne(d, n)) : USAGE;
};

const said = (r: Result<string, string>): string => (r.ok ? r.value : r.error);
