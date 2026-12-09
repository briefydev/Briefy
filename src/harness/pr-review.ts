// **Briefy reviews anyone's pull request** (the owner, 2026-09-26: "i want briefy ahead of anyone … like superset,
// agent orchestrator, code rabbit"). Briefy's reviewer only ever read its own workers' work. A code-review product reads
// every PR in the repo — a person's too — and answers on GitHub: what the PR does, file by file, and each defect on its
// own line with the code that fixes it. This is that, on the models the owner already signs in with:
//   · every open PR Briefy did not open, once per head it is pushed to — `/review prs on` for the repo — or one PR on
//     demand, `/review pr 12`;
//   · a diff too big for one call is read whole, in parallel calls a batch of files each — never cut and called clean;
//   · each finding on a line the diff shows is a line comment, with a ```suggestion block GitHub applies in one click;
//     one on a line the diff does not show is listed in the summary, never dropped;
//   · the review says how to hand the fixing to Briefy (`@briefy fix`).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { REVIEW } from '../core/budgets.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { DEFAULT_CONFIG, ownCallsInWorkers, readConfig, writeConfig, type Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import type { Store } from '../memory/store.js';
import { gh as realGh, type Gh } from './gh.js';
import { repoKey } from '../core/same-path.js';
import type { Rung } from './ladder.js';
import type { StartTask } from '../tools/types.js';
import { reviewFixes } from './pr-review-fix.js';
import { filmerFor } from './pr-video.js';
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
export type Foreign = { readonly number: number; readonly title: string; readonly body: string; readonly author: string; readonly head: string; readonly branch?: string; readonly base?: string; readonly fork?: boolean };

const LIST = ['pr', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,body,author,headRefOid,headRefName,baseRefName,isCrossRepository,isDraft'];
const listed = z.array(z.object({ number: z.number(), title: z.string().default(''), body: z.string().default(''), author: z.object({ login: z.string().default('') }).default({ login: '' }), headRefOid: z.string(), headRefName: z.string().default(''), baseRefName: z.string().default('main'), isCrossRepository: z.boolean().default(false), isDraft: z.boolean().default(false) }));

/** Every open PR that is not a draft and not a bot's. */
const openPrs = async (gh: Gh, cwd: string): Promise<readonly Foreign[]> => {
  const said = await gh(cwd, LIST);
  const read = said.ok ? listed.safeParse(attempt((): unknown => JSON.parse(said.value)).ok ? JSON.parse(said.value) : null) : null;
  if (read?.success !== true) return [];
  return read.data.filter((p) => !p.isDraft && !p.author.login.endsWith('[bot]')).map((p) => ({ number: p.number, title: p.title, body: p.body, author: p.author.login, head: p.headRefOid, branch: p.headRefName, base: p.baseRefName, fork: p.isCrossRepository }));
};

/** One file of a unified diff: its text, and the new-side lines the diff shows — the lines a comment may sit on. */
export type FileDiff = { readonly path: string; readonly text: string; readonly lines: ReadonlySet<number> };

const HEADER = /^diff --git a\/.+? b\/(.+)$/mu;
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

export const filesIn = (diff: string): readonly FileDiff[] =>
  diff
    .split(/(?=^diff --git )/mu)
    .flatMap((text) => {
      const path = HEADER.exec(text)?.[1];
      return path === undefined ? [] : [{ path, text, lines: shownLines(text) }];
    });

/** Files packed into calls of at most `max` characters; a file past it alone is cut, and the call is told so. */
export const batches = (files: readonly FileDiff[], max: number): readonly (readonly FileDiff[])[] => {
  const out: FileDiff[][] = [];
  let size = 0;
  for (const f of files) {
    if (out.length === 0 || size + f.text.length > max) {
      out.push([]);
      size = 0;
    }
    out.at(-1)?.push(f.text.length > max ? { ...f, text: `${f.text.slice(0, max)}\n… this file's diff is cut here` } : f);
    size += Math.min(f.text.length, max);
  }
  return out;
};

const finding = z.object({ path: z.string(), line: z.number().int(), severity: z.string().default('should-fix'), claim: z.string(), suggestion: z.string().default('') });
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

const askOn = async (rung: Rung | null, pr: Foreign, o: { readonly part: readonly FileDiff[]; readonly notes: readonly string[]; readonly job?: ReviewerJob | undefined }): Promise<Part> => {
  const job = o.job === undefined ? undefined : { ...o.job, inputState: { ...o.job.inputState, head: pr.head } };
  const said = await reviewerAsk(namedJob(job, `Review PR #${String(pr.number)}`, pr.title), rung, [PREFIX, ...notesBlock(o.notes), `PR #${String(pr.number)} by ${pr.author}: ${pr.title}`, pr.body.slice(0, BODY_CHARS), 'The diff:', ...o.part.map((f) => f.text)].join('\n\n'), TOKENS);
  const workers = o.job !== undefined && ownCallsInWorkers(o.job.config(), o.job.folder);
  const schema = workers ? answer.extend({ summary: z.string(), files: answer.shape.files, findings: z.array(finding) }) : answer;
  const read = reviewerOutput(said, schema, { strict: workers, invalid: 'the reviewer answered something other than a PR review' });
  if (read === null) return { summary: '', files: [], findings: [] };
  return { ...read, by: said.ok ? said.value.by : '', findings: read.findings.flatMap((f) => { const one = finding.safeParse(f); return one.success ? [one.data] : []; }) };
};

const partsFor = (d: { readonly notes?: readonly string[]; readonly job?: ReviewerJob }, pr: Foreign, o: { readonly rung: Rung | null; readonly files: readonly FileDiff[] }): Promise<Result<readonly Part[], string>> =>
  reviewerResult(Promise.all(batches(o.files, REVIEW.oneCallChars).map((part) => askOn(o.rung, pr, { part, notes: d.notes ?? [], job: d.job }))), { strict: d.job !== undefined && ownCallsInWorkers(d.job.config(), d.job.folder) });

/** Marked as Briefy's, so a teammate's reply in its thread is known for one to answer (`pr-talk.ts`). A suggestion's
 *  trailing line breaks go from the first of them: tried from each, a model's run of them cost its square (row 41). */
const commentOf = (f: Finding): string => [`**${f.severity}** — ${f.claim}`, ...(f.suggestion.trim() === '' ? [] : ['', '```suggestion', f.suggestion.replace(/(?<!\n)\n+$/u, ''), '```']), '', OWN_MARK].join('\n');

/** The review's own words: what the PR does, the walkthrough, the count, and what was found off the diff's lines. */
const bodyOf = (parts: readonly Part[], o: { readonly by: string; readonly inline: number; readonly outside: readonly Finding[] }): string =>
  [
    `${HEADING} · ${o.by}`,
    parts.map((p) => p.summary).filter((s) => s !== '').join(' '),
    // One block: a blank line inside a table ends it, and GitHub drew the rows as loose text.
    ['| File | What changed |', '|---|---|', ...parts.flatMap((p) => p.files).map((f) => `| \`${f.path}\` | ${f.change.replace(/\|/gu, '/')} |`)].join('\n'),
    `**${String(o.inline + o.outside.length)} finding${o.inline + o.outside.length === 1 ? '' : 's'}** — ${String(o.inline)} on the lines below${o.outside.length === 0 ? '' : ':'}`,
    ...o.outside.map((f) => `- **${f.severity}** \`${f.path}:${String(f.line)}\` — ${f.claim}`),
    '<sub>Reply `@briefy fix` and Briefy fixes these on this branch, with a before/after video.</sub>',
  ].join('\n\n');

/** **A review that runs the code** (the owner, 2026-09-26: "think out of the box"). A review that reads a diff says what
 *  might go wrong; one that runs it shows what does. Where the PR's app can be run, its before and after are filmed —
 *  the film Briefy's own PRs carry (`pr-video.ts`) — and posted on the PR: the reviewer watches the change work, or not. */
const filmed = async (d: { readonly gh: Gh; readonly cwd: string; readonly repo?: string }, pr: Foreign): Promise<string> => {
  const f = d.repo === undefined ? null : filmerFor(d.repo);
  if (f === null) return '';
  const base = pr.base ?? 'main';
  await git(d.cwd, ['fetch', '--quiet', 'origin', `pull/${String(pr.number)}/head`, base]);
  const why = await f.why(pr.head, `origin/${base}`);
  if (why !== '') return why.startsWith('nothing to see') ? '' : ` · no video: ${why}`;
  const took = await f.take({ id: `pr-${String(pr.number)}`, branch: pr.head, base: `origin/${base}`, line: pr.title });
  if (!took.ok) return ` · no video: ${took.error}`;
  const posted = await d.gh(d.cwd, ['pr', 'comment', String(pr.number), '--body', [`Briefy ran this PR — the app before and after it.`, took.value.section, OWN_MARK].join('\n\n'), ...took.value.attach]);
  await took.value.drop();
  return posted.ok ? ` · ${took.value.line}` : ` · the video did not post: ${posted.error.split('\n')[0] ?? ''}`;
};

/** One review, posted on the PR's head — and the PR run and filmed where it can be. */
export const reviewPr = async (d: { readonly gh: Gh; readonly cwd: string; readonly rungs: () => readonly Rung[]; readonly repo?: string; readonly notes?: readonly string[]; readonly job?: ReviewerJob }, pr: Foreign): Promise<Result<string, string>> => {
  const read = await readPr(d, pr);
  return read.ok ? ok(`${read.value}${await filmed(d, pr)}`) : read;
};

const readPr = async (d: { readonly gh: Gh; readonly cwd: string; readonly rungs: () => readonly Rung[]; readonly notes?: readonly string[]; readonly job?: ReviewerJob }, pr: Foreign): Promise<Result<string, string>> => {
  const rung = d.rungs()[0] ?? null;
  if (rung === null && (d.job === undefined || !ownCallsInWorkers(d.job.config(), d.job.folder))) return err('no model is signed in to review with');
  const diff = await d.gh(d.cwd, ['pr', 'diff', String(pr.number)]);
  if (!diff.ok) return diff;
  const files = filesIn(diff.value);
  const read = await partsFor(d, pr, { rung, files });
  if (!read.ok) return read;
  const parts = read.value;
  const found = parts.flatMap((p) => p.findings);
  const onLine = (f: Finding): boolean => files.some((x) => x.path === f.path && x.lines.has(f.line));
  const inline = found.filter(onLine);
  const payload = { commit_id: pr.head, event: 'COMMENT', body: bodyOf(parts, { by: reviewedBy(parts, rung), inline: inline.length, outside: found.filter((f) => !onLine(f)) }), comments: inline.map((f) => ({ path: f.path, line: f.line, side: 'RIGHT', body: commentOf(f) })) };
  const dir = await mkdtemp(join(tmpdir(), 'briefy-review-'));
  try {
    const file = join(dir, 'review.json');
    await writeFile(file, JSON.stringify(payload));
    const posted = await d.gh(d.cwd, ['api', '--method', 'POST', `repos/{owner}/{repo}/pulls/${String(pr.number)}/reviews`, '--input', file]);
    if (!posted.ok) return err(`the review of PR #${String(pr.number)} did not post: ${posted.error}`);
    return ok(`reviewed PR #${String(pr.number)} — ${String(found.length)} finding${found.length === 1 ? '' : 's'}, ${String(inline.length)} on its lines${await proved(d, { pr, rung, musts: blockingIn(found) })}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const reviewedBy = (parts: readonly Part[], rung: Rung | null): string => parts[0]?.by ?? rung?.name ?? '';

/** Each must-fix of a posted review written as a test and run on the PR's code, and the PR told which a test showed
 *  (`prove.ts`). Posted as its own comment once the tests have run, so the review itself is never kept waiting. */
const proved = async (d: { readonly gh: Gh; readonly cwd: string; readonly job?: ReviewerJob }, o: { readonly pr: Foreign; readonly rung: Rung | null; readonly musts: readonly Finding[] }): Promise<string> => {
  if (o.musts.length === 0) return '';
  await git(d.cwd, ['fetch', '--quiet', 'origin', `pull/${String(o.pr.number)}/head`]);
  const read = await reviewerResult(proveClaims({ cwd: d.cwd, rung: o.rung, job: namedJob(d.job, `Prove PR #${String(o.pr.number)}`, o.pr.title) }, { head: o.pr.head, claims: o.musts }), { strict: d.job !== undefined && ownCallsInWorkers(d.job.config(), d.job.folder) });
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
  return saved.ok ? ok(o.on ? 'Briefy now reviews every PR here that it did not open — on GitHub, once per push' : 'Briefy reviews PRs here only when asked: /review pr <n>') : saved;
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
export const createPrReviews = (d: KeepDeps & { readonly gh: Gh; readonly cwd: string; readonly folder: string; readonly store: Store; readonly bus: EventBus; readonly repo: string; readonly rungs: () => readonly Rung[]; readonly start: StartTask; readonly everyMs?: number; readonly on?: () => Promise<boolean>; readonly config?: () => Config }): PrReviews => {
  const fixes = reviewFixes(d);
  let config = DEFAULT_CONFIG;
  const job: ReviewerJob = { folder: d.folder, config: () => config, session: d };
  const talk = reviewTalk({ ...d, job, curator: createCurator(d.store, d.bus, d.repo) });
  const on = async (): Promise<boolean> => {
    if (d.on !== undefined) { config = d.config?.() ?? DEFAULT_CONFIG; return d.on(); }
    config = d.config?.() ?? await readConfig(paths.config);
    return config.prReviews.includes(d.folder);
  };
  const seen = (): ReadonlySet<string> => {
    const rows = d.store.recent(['pr.reviewed'], REVIEWED_READ, d.repo);
    // Older watches also logged failed attempts here; only a posted review is complete.
    return new Set((rows.ok ? rows.value : []).flatMap((e) => (e.type === 'pr.reviewed' && e.said.startsWith(`reviewed PR #${String(e.number)} — `) ? [`${String(e.number)}:${e.head}`] : [])));
  };
  const ours = (): ReadonlySet<number> => {
    const rows = d.store.prsOf(d.repo);
    return new Set((rows.ok ? rows.value : []).map((p) => p.number));
  };
  /** This life's, beside the log's: a head is never reviewed twice while the log is still being written. */
  const reviewed = new Set<string>();
  const look = async (away: Away): Promise<void> => {
    if (!(await away(on()))) return;
    const done = new Set([...seen(), ...reviewed]);
    const mine = ours();
    const open = (await away(openPrs(d.gh, d.cwd))).filter((p) => !mine.has(p.number));
    // A teammate's `@briefy fix` on any of them (`pr-review-fix.ts`).
    for (const pr of open) {
      await away(fixes.look({ number: pr.number, title: pr.title, head: pr.head, branch: pr.branch ?? '', fork: pr.fork ?? false }));
      const talked = await reviewerResult(away(talk.look(pr)), { strict: ownCallsInWorkers(config, d.folder) });
      if (!talked.ok) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `PR #${String(pr.number)} thread reply failed: ${talked.error}` });
    }
    const due = open.filter((p) => !done.has(`${String(p.number)}:${p.head}`)).slice(0, AT_A_LOOK);
    for (const pr of due) {
      const key = `${String(pr.number)}:${pr.head}`;
      if (await away(onGitHub(d.gh, d.cwd, pr))) { reviewed.add(key); continue; }
      const said = await away(reviewPr({ ...d, job, notes: reviewNotes(d.store, d.repo) }, pr));
      if (!said.ok) {
        d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `PR #${String(pr.number)} review failed: ${said.error}` });
        continue;
      }
      reviewed.add(key);
      d.bus.emit({ type: 'pr.reviewed', number: pr.number, head: pr.head, said: said.value });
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

const REVIEWED_READ = 500;

const USAGE = 'usage: /review pr <number> · /review prs on|off';

/** `/review pr 12` — one PR, now — and `/review prs on|off` — every PR, once per push. The typed line is the owner's
 *  word for what is posted on GitHub. */
export const githubReview = async (d: { readonly cwd: string; readonly rungs: () => readonly Rung[]; readonly bus: EventBus; readonly repo: string; readonly store: Store; readonly start: StartTask }, rest: readonly string[]): Promise<string> => {
  const [what = '', arg = ''] = rest;
  if (what === 'prs') return arg === 'on' || arg === 'off' ? said(await setReviews(repoKey(d.cwd), { on: arg === 'on' })) : USAGE;
  const n = Number(arg.replace(/^#/u, ''));
  if (!Number.isInteger(n) || n <= 0) return USAGE;
  const [open, config] = await Promise.all([openPrs(realGh, d.cwd), readConfig(paths.config)]);
  const pr = open.find((p) => p.number === n);
  if (pr === undefined) return `PR #${String(n)} is not an open PR here`;
  const job: ReviewerJob = { folder: repoKey(d.cwd), config: () => config, session: d };
  const reviewed = await reviewPr({ gh: realGh, cwd: d.cwd, rungs: d.rungs, repo: d.repo, job, notes: reviewNotes(d.store, d.repo) }, pr);
  // Kept as the watch keeps its own, so every-PR review never reads this head twice.
  if (reviewed.ok) d.bus.emit({ type: 'pr.reviewed', number: pr.number, head: pr.head, said: reviewed.value });
  return said(reviewed);
};

const said = (r: Result<string, string>): string => (r.ok ? r.value : r.error);
