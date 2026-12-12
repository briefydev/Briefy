// **The PR body is the proof** (row 1, step 3; Symphony's "proof of work", learnt, not copied). A reader of the
// PR should not have to trust that Briefy checked anything: the body says what changed, what ran on this machine
// and whether it passed, and what the review found and what the fix did with it; which models wrote it and what it
// cost is one small line at the foot. Every line comes off a row or an event Briefy already wrote.
//
// **As a senior engineer writes one** (the owner, 2026-09-26: the body "is looking like giant"): the summary, the
// changes that matter, how it was tested, the video. The brief a worker was handed — its Accept, Omission and
// Evidence lines — is Briefy's contract with the worker, not the reviewer's reading, and `/report` keeps the rest.
import type { Store, TaskRow } from '../memory/store.js';
import { taskRows } from '../memory/store.js';
import { NOT_TAKEN } from '../memory/goal-completion.js';
import { identityOf } from '../workers/adapter.js';
import { parseWorkerOutput } from '../workers/report.js';
import type { Finding } from '../core/hunks.js';
import { findingsOf, foundLines } from './findings.js';
import { fixesOf } from './review.js';
import { ISSUE_REF } from './issues.js';
import { LINEAR_REF } from './linear.js';
import { namesWork } from '../ui/links.js';
import { spentOnTask } from './spend.js';
import { REVIEW_UNREAD } from './reviewed.js';
import { ASSERTIONS, SUITE_HELD } from './hollow.js';
import { CONSTRAINTS } from './constraints-kept.js';
import { titledText, wholeTitleOf } from '../ui/work-title.js';

const USD_DECIMALS = 2;
const EVENTS = 400;
/** The changes a body lists; the rest are a count. */
const CHANGES_SHOWN = 5;
/** Enough of the log's fingerprint to match it by eye against `/report`. */
const HASH_SHOWN = 12;
/** GitHub refuses a body past 65,536 characters; the tail is what gets cut. */
const BODY_MAX = 60_000;
/** Splitting on a captured Markdown span alternates prose and a protected span. */
const MARKDOWN_PAIR = 2;

/** The verifier's own checks (`verify.ts`): Briefy's contract with its worker, not the repo's — a reviewer reads
 *  `test ✓ · lint ✓`, never `brief ✓ · committed ✓`. */
const OWN_CHECKS: ReadonlySet<string> = new Set(['brief', 'committed', 'summary', 'checks', SUITE_HELD, ASSERTIONS, CONSTRAINTS]);

/** What ran on this machine, from the last verdict the verifier gave: `test ✓ · lint ✓`. */
const checksRan = (store: Store, id: string): string => {
  const trail = store.events(id, EVENTS);
  const verdicts = trail.ok ? trail.value.filter((e) => e.type === 'task.verified') : [];
  const last = verdicts.at(-1);
  const ran = last?.type === 'task.verified' ? last.checks.filter((c) => !OWN_CHECKS.has(c.name)) : [];
  if (ran.length === 0) return 'none declared — this repo names no checks';
  return ran.map((c) => `${c.name} ${c.ok ? '✓' : '✗'}`).join(' · ');
};

/** The worker's log as it was sealed (2026-09-25): the start of the SHA-256 of what its tape holds — the fingerprint
 *  Briefy checks the tape against on every read. Nothing until the task's stream is sealed. */
const sealed = (store: Store, id: string): readonly string[] => {
  const tape = store.tapeOf(id);
  return tape.ok && tape.value !== null ? [`log \`${tape.value.hash.slice(0, HASH_SHOWN)}\``] : [];
};

/** A change's note to its first clause, and never past a line's worth — cut on a word. */
const NOTE_CHARS = 90;
const shortNote = (note: string): string => {
  const clause = (note.split(';')[0] ?? note).trim();
  if (clause.length <= NOTE_CHARS) return clause;
  const cut = clause.slice(0, NOTE_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/(?<![,:—\s-])[,:—\s-]+$/u, '')}…`;
};

/** What the worker said it changed, a line a file: the few that say most, and a count of the rest. */
const changesOf = (row: TaskRow): readonly string[] => {
  const output = row.report === null ? null : parseWorkerOutput(row.report);
  const changes = output?.kind === 'report' ? output.changes : [];
  const shown = changes.slice(0, CHANGES_SHOWN).map((c) => `- \`${c.path}\`${c.note === '' ? '' : ` — ${shortNote(c.note)}`}`);
  const more = changes.length - shown.length;
  return more > 0 ? [...shown, `- and ${String(more)} more file${more === 1 ? '' : 's'}`] : shown;
};

/** What a worker says of its own process is not the reviewer's news: the HEAD it worked on, and that it committed.
 *  The blanks before "on HEAD" are matched from the first (row 41): from each, a summary's run cost its square. */
const ON_HEAD = /(?<!\s)\s+on (?:the )?(?:existing |current )?(?:detached )?HEAD\b/giu;
const COMMITTED = /(?:^|(?<=[.!?]))\s*(?:(?:All )?(?:changes|work) (?:were |are )?committed|Committed)\b[^.!?]*[.!?]?/gu;
/** A hold on finished planned work is written on its row after the summary (`dispose-goal.ts holdGoal`): Briefy's own
 *  later word about landing — a review verdict, a merge's error, a command — and never the pull request's news. */
const HOLD_NOTE = new RegExp(`(?:^| · )${NOT_TAKEN}.*$`, 'su');
export const plainSummary = (summary: string): string => summary.replace(HOLD_NOTE, '').replace(ON_HEAD, '').replace(COMMITTED, '').trim();

/** `4 nits`, `1 must-fix, 2 nits`: the review in one count. */
const counted = (found: readonly Finding[]): string => {
  const by = new Map<string, number>();
  for (const f of found) by.set(f.severity, (by.get(f.severity) ?? 0) + 1);
  return [...by].map(([severity, n]) => `${String(n)} ${severity}${n === 1 || severity === 'must-fix' ? '' : 's'}`).join(', ');
};

/** What the review found, as a count, and what the one fix round did with it. */
const reviewed = (store: Store, row: TaskRow): readonly string[] => {
  if (row.review?.state === 'failed') return [`review: ${REVIEW_UNREAD}`];
  const found = findingsOf(store, row.id);
  const fixes = fixesOf(store, row.id);
  // A fix taken after its re-check leaves nothing standing: the PR still says what was fixed (`recheck.ts`).
  if (found.length === 0 && fixes.length > 0) return ['review: its must-fix were fixed and re-checked clean', ...fixes.map((f) => `  - fix #${f.id}${f.summary === '' ? '' : ` — ${f.summary}`}`)];
  if (found.length === 0) return [row.reviewFindings === null ? 'review: none ran' : 'review: nothing found'];
  const blocking = found.some((f) => f.severity !== 'nit');
  return [`review: ${counted(found)}${blocking ? '' : ', none blocking'}`, ...fixes.map((f) => `  - fix #${f.id}: ${f.state}${f.summary === '' ? '' : ` — ${f.summary}`}`)];
};

/** The review's own words, folded: the count is the reading, the notes are there for whoever opens them. */
const reviewNotes = (store: Store, row: TaskRow): readonly string[] => {
  const found = findingsOf(store, row.id);
  return found.length === 0 ? [] : ['', '<details><summary>Review notes</summary>', '', ...foundLines(found).map((l) => `- ${l}`), '', '</details>'];
};

/** Which models wrote it: the task's own, and each fix's. */
const models = (store: Store, row: TaskRow): string => {
  const rows = [row, ...fixesOf(store, row.id)];
  const named = [...new Set(rows.flatMap((r) => (r.adapter === null ? [] : [identityOf(r.adapter, r.model)])))];
  return named.length === 0 ? 'not recorded' : named.join(', ');
};

/** The before/after's own lines in a body (step 10), fenced so a later body can carry them: once GitHub has the
 *  files, the lines hold its players, and a body written again without them would drop the video. */
const VIDEO_OPEN = '<!-- briefy:video -->';
const VIDEO_CLOSE = '<!-- /briefy:video -->';
export const videoBlock = (lines: readonly string[]): string => [VIDEO_OPEN, ...lines, VIDEO_CLOSE].join('\n\n');
/** Why the PR has no video, in the PR itself: the reviewer reads the PR, not Briefy's notice. */
export const noVideo = (why: string): string => videoBlock([`_No before/after video: ${why}._`]);
/** The before/after a body already carries, or ''. */
export const videoIn = (body: string): string => {
  const from = body.indexOf(VIDEO_OPEN);
  const to = from < 0 ? -1 : body.indexOf(VIDEO_CLOSE, from);
  return to < 0 ? '' : body.slice(from, to + VIDEO_CLOSE.length);
};

/** The same limit as a commit subject: say what changed in a short line. */
const TITLE_CHARS = 60;
/** Where a line's head clause ends: what was built, before the detail of how. */
const TITLE_CLAUSE = /\s\(|[:;,]\s|\s[—–]\s/u;
/** A head clause names the work when it keeps this many words; `Fix: the login …` keeps its whole line. */
const TITLE_WORDS = 3;
/** A reference's label and the word before it. */
const TITLE_PAIR_WORDS = 2;
const TITLE_POINTERS = new Set(['task', 'goal', 'pr', 'request', 'branch', 'commit']);
const TITLE_NUMBERED = new Set(['task', 'goal', 'pr', 'review', 'request']);
const TITLE_ARTICLES = new Set(['a', 'an', 'the', 'its', 'their', 'this', 'our']);
const TITLE_RELATIONS = new Set(['of', 'on', 'onto', 'from', 'to', 'into', 'in', 'for', 'with', 'by', 'against']);
const TITLE_CLAUSE_STARTS = new Set(['that', 'which', 'who', 'whose', 'where', 'when', 'and', 'or']);
const TITLE_TRANSFERS = new Set(['merge', 'merging', 'cherry-pick', 'cherry-picking']);
const TITLE_LOOSE = new Set([...TITLE_ARTICLES, ...TITLE_RELATIONS, 'that', 'and', 'or']);

/** Compare words without their surrounding punctuation; keep the original spelling for the title. */
const titleWord = (word: string): string => word.replace(/^[^\p{L}\p{N}#]+/u, '').replace(/(?<![^\p{L}\p{N}])[^\p{L}\p{N}]+$/u, '').toLowerCase();

const titleRef = (word: string, previous: string): boolean =>
  namesWork(word) || (/^[a-f\d]{7,40}$/u.test(titleWord(word)) && (previous === 'commit' || /\d/u.test(word))) ||
  (TITLE_NUMBERED.has(previous) && /^\d+$/u.test(titleWord(word))) || (previous === 'branch' && word.includes('/'));

const hasTitleWord = (set: ReadonlySet<string>, words: readonly string[], at: number): boolean => set.has(words[at] ?? '');

/** "that PR is missing" is a relative clause; "onto that branch" is only a destination. */
const referenceArticle = (keys: readonly string[], at: number): boolean =>
  hasTitleWord(TITLE_ARTICLES, keys, at) || (keys[at] === 'that' && hasTitleWord(TITLE_RELATIONS, keys, at - 1));

/** A relative clause or another relation ends the reference's object; a noun can continue it ("PR comments"). */
const referenceEndsObject = (keys: readonly string[], at: number): boolean =>
  (keys[at + 1] ?? '') === '' || hasTitleWord(TITLE_RELATIONS, keys, at + 1) || hasTitleWord(TITLE_CLAUSE_STARTS, keys, at + 1);

const transferRelation = (keys: readonly string[], at: number): boolean =>
  hasTitleWord(TITLE_TRANSFERS, keys, at) && hasTitleWord(TITLE_RELATIONS, keys, at - 1);

const referenceRelationStart = (keys: readonly string[], at: number, from: number): number => {
  const transfer = transferRelation(keys, from - 1);
  const relation = from - (transfer ? TITLE_PAIR_WORDS : 1);
  const followsReference = titleRef(keys[relation - 1] ?? '', keys[relation - TITLE_PAIR_WORDS] ?? '');
  return hasTitleWord(TITLE_RELATIONS, keys, relation) && (transfer || followsReference || referenceEndsObject(keys, at)) ? relation : from;
};

/** Remove relations that only locate a reference; keep those whose object continues after it ("for PR comments").
 *  A transfer verb belongs to the reference only behind a relation, as in "by merging commit". */
const referenceStart = (keys: readonly string[], at: number): number => {
  let from = at;
  const label = keys[at - 1] ?? '';
  if (TITLE_POINTERS.has(label)) {
    from -= 1;
    if (label === 'request' && keys[from - 1] === 'pull') from -= 1;
    if (referenceArticle(keys, from - 1)) from -= 1;
  }
  return referenceRelationStart(keys, at, from);
};

const reviewSubject = (words: string[], keys: readonly string[], at: number): void => {
  if (keys[at - 1] === 'review' && at > 1 && !referenceArticle(keys, at - TITLE_PAIR_WORDS) && !/[:;,]$/u.test(words[at - TITLE_PAIR_WORDS] ?? '')) {
    words[at - 1] = 'a review';
  }
};

/** Remove reference phrases, not substitutions such as "PR the task" or "its the branch". The review itself can
 *  still be the subject of a sentence; its task ownership and number are only directions to find it. */
const titleText = (line: string): { readonly text: string; readonly mostlyRefs: boolean } => {
  const words = line.trim().split(/\s+/u);
  const keys = words.map(titleWord);
  for (let i = 0; i < words.length; i += 1) {
    if (!titleRef(words[i] ?? '', keys[i - 1] ?? '')) continue;
    reviewSubject(words, keys, i);
    words.fill('', referenceStart(keys, i), i + 1);
  }
  const kept = words.filter((word) => titleWord(word) !== '');
  const removed = words.length - kept.length;
  const mostlyRefs = removed > 0 && removed >= kept.length;
  const distinct = kept.filter((word, i) => titleWord(word) !== titleWord(kept[i - 1] ?? ''));
  return { text: distinct.join(' '), mostlyRefs };
};

const titleHead = (line: string): string => {
  const [opening = '', ...details] = line.split(TITLE_CLAUSE);
  const clause = titleText(opening);
  if (clause.text.split(/\s+/u).length >= TITLE_WORDS) return clause.text;
  if (clause.mostlyRefs && details.length > 0) return titleText(details.join(' ')).text;
  if (namesWork(opening) && !clause.mostlyRefs) return clause.text;
  return titleText(line).text;
};

/** Trim after shortening too: a word boundary can still leave "with a" or "by merging" at the end. */
const titleEnd = (text: string): string => {
  const words = text.split(/\s+/u);
  const keys = words.map(titleWord);
  while (TITLE_LOOSE.has(keys[words.length - 1] ?? '') || transferRelation(keys, words.length - 1)) words.pop();
  return words.join(' ').replace(/(?<![\s,;:.!?—–…-])[\s,;:.!?—–…-]+$/u, '');
};

const titleOpening = (line: string): string => {
  const asked = (line.split('\n')[0] ?? '').trim();
  const work = asked.replace(/^Starting from branch carry\/.*?,\s*finish this goal:\s*/u, '');
  // Remove explicit framing before choosing a clause, including branches outside the usual prefixes.
  const frame = /^(?:Start(?:ing)? from|Task|Goal)\b[^:;,]*[:,]\s+/iu.exec(work)?.[0];
  const unframed = frame !== undefined && (namesWork(frame) || titleText(frame).mostlyRefs) ? work.slice(frame.length) : work;
  return unframed === work ? work : unframed.charAt(0).toUpperCase() + unframed.slice(1);
};

/** A summary can be a title or prose. Keep the whole first line so clause selection cannot disguise its length. */
const summaryTitle = (summary: string): { readonly text: string; readonly plain: boolean } => {
  const line = (plainSummary(summary).split('\n')[0] ?? '').trim();
  const text = titleEnd(titleText(line).text);
  return { text, plain: text !== '' && text.length <= TITLE_CHARS && !/^(?:[#>*`-]|\d+\.)\s*|[.!?]\s+\S/u.test(line) };
};

/** Prefer the change summary when it fits as a plain title, then the branch's commit subject, then a shortened
 *  summary. The ask is only a last resort. All candidates share reference cleanup and word-boundary shortening. */
export const prTitle = (line: string, summary = '', subject = ''): string => {
  const change = summaryTitle(summary);
  const commit = titleEnd(titleText(subject.split('\n')[0] ?? '').text);
  const head = change.plain ? change.text : commit || change.text || titleEnd(titleHead(titleOpening(line)));
  const readable = head.charAt(0).toUpperCase() + head.slice(1);
  if (readable.length <= TITLE_CHARS) return readable || 'Update work';
  const cut = readable.slice(0, TITLE_CHARS + 1);
  return titleEnd(cut.slice(0, Math.max(cut.lastIndexOf(' '), 0))) || 'Update work';
};

export type BodyInput = { readonly id: string; readonly brief: string; readonly summary: string; readonly video?: string };

/** A section: its title and lines, or nothing where it has none. */
const section = (title: string, lines: readonly string[]): readonly string[] => (lines.length === 0 ? [] : ['', `**${title}**`, ...lines]);

/** How it was tested: what ran on this machine, and what the review found. */
const testing = (store: Store, row: TaskRow): readonly string[] => [`- checks: ${checksRan(store, row.id)}`, ...reviewed(store, row).map((l) => (l.startsWith('  ') ? l : `- ${l}`))];

/** Who wrote it, what it cost, and the log it came from — small, at the foot. */
const footer = (store: Store, row: TaskRow): string => `<sub>${['Opened by Briefy', models(store, row), `$${spentOnTask(store, row.id).costUsd.toFixed(USD_DECIMALS)}`, ...sealed(store, row.id)].join(' · ')}</sub>`;

/** The issue the work closes, as its tracker reads it: a task filed from a GitHub issue says `Closes #7` (`issues.ts`)
 *  and GitHub closes it at the merge; one filed from Linear says `Fixes ENG-12` (`linear.ts`), which Linear's GitHub
 *  link closes the same way. */
const closing = (brief: string): readonly string[] => {
  const issue = ISSUE_REF.exec(brief)?.[1];
  const linear = LINEAR_REF.exec(brief)?.[1];
  return [...(issue === undefined ? [] : [`Closes #${issue}`, '']), ...(linear === undefined ? [] : [`Fixes ${linear}`, ''])];
};

/** The whole body: the summary, the changes, the testing, the video, and one line at the foot. */
export const proofBody = (store: Store, work: BodyInput): string => {
  const row = taskRows(store).find((r) => r.id === work.id);
  const body = [
    ...closing(work.brief),
    plainSummary(work.summary) || wholeTitleOf(work.id, store) || 'Planned work',
    ...(row === undefined ? [] : [...section('Changes', changesOf(row)), ...section('Testing', testing(store, row)), ...reviewNotes(store, row)]),
    ...((work.video ?? '') === '' ? [] : ['', work.video ?? '']),
    ...(row === undefined ? ['', '<sub>Opened by Briefy</sub>'] : ['', footer(store, row)]),
  ].join('\n');
  // GitHub owns bare #numbers here, and links them to its own issues: an explicit `task #N` or `gN` that Briefy holds a
  // title for is said by that title, so GitHub links nothing wrong. Every other word stays as written — "goal" is never
  // "planned work", and an id Briefy holds no title for stays an id (the owner's pick, 2026-12-12). Code, paths,
  // destinations, commands and the board's hidden markers keep their spelling.
  const said = body.split(/(```[\s\S]*?```|`[^`]*`|<!--[\s\S]*?-->|\]\([^)]*\)|https?:\/\/\S+|\/[a-z]+ g\d+\b|\b(?:[\w.-]+\/)*[\w-]+\.\w+\b|(?<!\btask )#\d+\b)/giu).map((part, i) => i % MARKDOWN_PAIR === 1 ? part : titledText(part, (id) => wholeTitleOf(id, store)).text).join('');
  return said.length <= BODY_MAX ? said : `${said.slice(0, BODY_MAX)}\n…`;
};
