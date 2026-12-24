// **Issues in, merged PRs out.** An open issue labelled `briefy` is work: filed through the one door every line takes
// (`delegated.ts`, the front's `file`), and its PR closes it. Applying a label takes triage rights, so the label is
// someone with a say asking. Taken is the store's (`memory/store-issues.ts`), kept in the write that files the task: a
// comment can be edited or deleted. The comment tells people, and a Briefy on another machine, whose store is its own.
import { z } from 'zod';
import { fitted } from '../core/fit.js';
import { featureOn, heldConfig } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { IssueRef, Store } from '../memory/store.js';
import { paths } from '../core/paths.js';
import { repoRoot } from '../core/repo.js';
import { repoKey } from '../core/same-path.js';
import type { Gh } from './gh.js';
import { git } from './landed.js';
import { githubAt } from '../core/git-host.js';
import { OWN_MARK } from './pr-read.js';
import { noteOnce } from '../memory/store-notices.js';
import { everyLook, type Away, type Looks } from './looks.js';

export const ISSUE_LABEL = 'briefy';
/** The line a task filed from an issue carries, so its worker knows the issue; its PR closes it from the kept issue. */
export const issueRef = (n: number): string => `GitHub issue #${String(n)}`;

export const EVERY_MS = 120_000;
/** Issues taken at one look: a burst is taken over several, not all at once. */
const AT_A_LOOK = 2;
export const BODY_CHARS = 4000;
/** Every page of one of GitHub's lists, or why it cannot be read. As JSON: `gh --jq` writes `<` as `\u003c`, which no text search for the mark matches. */
export const everyPage = async <T>(gh: Gh, cwd: string, path: string, item: z.ZodType<T>): Promise<Result<readonly T[], string>> => {
  const said = await gh(cwd, ['api', path, '--paginate', '--slurp']);
  if (!said.ok) return said;
  const json = attempt((): unknown => JSON.parse(said.value)), read = json.ok ? z.array(z.array(item)).safeParse(json.value) : null;
  return read?.success === true ? ok(read.data.flat()) : err('GitHub answered in a shape Briefy does not read');
};
/** GitHub lists a pull request among the issues, under a `pull_request` key: that one is no issue. */
const listed = z.object({ node_id: z.string(), number: z.number(), title: z.string().default(''), body: z.string().nullable().default('').transform((b) => b ?? ''), pull_request: z.unknown().optional() });
type Issue = z.infer<typeof listed>;
/** The line the issue is filed as: its title, its words, and the reference its PR closes. */
const lineOf = (i: Issue): string => [i.title, '', fitted(i.body, BODY_CHARS, () => `the rest: gh issue view ${String(i.number)}`), '', issueRef(i.number)].join('\n');

/** One tracker as the intake reads it. `about`: what its notices are about; `name`: the issue as a person names it;
 *  `marked`: a Briefy this store knows nothing of answered on it, on another machine or before the store kept issues. */
export type Tracker<I> = { readonly about: string; readonly open: () => Promise<Result<readonly I[], string>>; readonly ref: (issue: I) => IssueRef; readonly name: (issue: I) => string; readonly line: (issue: I) => string; readonly marked: (issue: I) => Promise<Result<boolean, string>>; readonly say: (issue: I, words: string) => Promise<Result<unknown, string>> };
export type FileIssue = (line: string, said: { readonly issue: IssueRef }) => Promise<string>;
type Intake = { readonly store: Pick<Store, 'issueTask' | 'firstSaid' | 'unsay'>; readonly bus: EventBus };
/** Briefy's first words on an issue it takes. */
export const ON_IT = 'On it — Briefy is working on this';

/** Whether an issue is taken: by a task of this store, or by a Briefy this store knows nothing of. */
const taken = <I>(d: Intake, t: Tracker<I>, issue: I): Promise<Result<boolean, string>> => {
  const held = d.store.issueTask(t.ref(issue));
  return held.ok && held.value === null ? t.marked(issue) : Promise.resolve(held.ok ? ok(true) : err(held.error.message));
};
/** One open issue: left where taken, else filed, then said on the issue; true where it was this look's to take. Whether it was filed is the store's to say, never the door's words. */
const takeOne = async <I>({ d, t, file, away }: { readonly d: Intake; readonly t: Tracker<I>; readonly file: FileIssue; readonly away: Away }, issue: I): Promise<boolean> => {
  const ref = t.ref(issue), had = await away(taken(d, t, issue)), note = (detail: string): void => { noteOnce(d, `${t.about}:${ref.id}`, '', `${t.name(issue)} ${detail}`); };
  if (!had.ok) note(`is not taken: whether it is taken already could not be read — ${had.error}`);
  if (!had.ok || had.value) return false;
  const ack = await away(file(t.line(issue), { issue: ref })), filed = d.store.issueTask(ref), id = filed.ok ? filed.value : null;
  const posted = id === null ? err(`was not filed: ${ack}`) : await away(t.say(issue, `${ON_IT}, as its task ${id}; its pull request will close this issue.`));
  if (!posted.ok) note(id === null ? posted.error : `is task #${id} here, and Briefy could not say so on the issue: ${posted.error}`);
  return true;
};
/** **One look at a tracker**: each open issue no task was filed for is filed, a few at a look. What could not be read, filed or answered is said once, and tried again at the next look. */
export const takeFrom = async <I>(d: Intake, t: Tracker<I>, file: FileIssue, away: Away): Promise<void> => {
  const open = await away(t.open());
  if (!open.ok) { noteOnce(d, t.about, '', `${t.about}: the open issues could not be read, so none is taken — ${open.error}`); return; }
  d.store.unsay(t.about);
  let took = 0;
  for (const issue of open.value) if (took < AT_A_LOOK && (await takeOne({ d, t, file, away }, issue))) took += 1;
};
const github = (gh: Gh, cwd: string): Tracker<Issue> => ({
  about: `GitHub issues of ${repoKey(cwd)}`,
  open: async () => { const all = await everyPage(gh, cwd, `repos/{owner}/{repo}/issues?state=open&labels=${ISSUE_LABEL}&per_page=100`, listed); return all.ok ? ok(all.value.filter((i) => i.pull_request === undefined)) : all; },
  ref: (i) => ({ tracker: 'github', id: i.node_id, closes: `Closes #${String(i.number)}` }),
  name: (i) => `issue #${String(i.number)}`,
  line: lineOf,
  marked: async (i) => { const said = await everyPage(gh, cwd, `repos/{owner}/{repo}/issues/${String(i.number)}/comments?per_page=100`, z.object({ body: z.string().default('') })); return said.ok ? ok(said.value.some((c) => c.body.includes(OWN_MARK))) : said; },
  say: (i, words) => gh(cwd, ['issue', 'comment', String(i.number), '--body', `${words} ${OWN_MARK}`]),
});

/** Whether the intake runs here: `/settings issues off` stops it everywhere, the folder in `issuesOff` here alone. */
const intakeOn = async (path: string, folder: string): Promise<boolean> => { const config = await heldConfig(path); return featureOn(config, 'issues') && !config.issuesOff.includes(folder); };

/** Whether git names a place that may be GitHub: a folder that is no repo, or one with no remote but folders of this
 *  computer or other hosts, has no issues to read. Read at each look, so a remote added later is found; where git cannot tell, GitHub is asked.
 *  `known`: what each address was found to be, asked once, since the answer starts `ssh` and `gh`. */
const mayBeOnGithub = async (gh: Gh, cwd: string, known: Map<string, Promise<boolean>>): Promise<boolean> => {
  const remotes = await git(cwd, ['remote', '-v']);
  if (!remotes.ok) { const root = await repoRoot(cwd); return !root.ok || root.value !== ''; }
  const addresses = new Set(remotes.value.split('\n').filter((line) => line !== '').map((line) => line.split('\t')[1]?.split(' (')[0] ?? ''));
  return (await Promise.all([...addresses].map((at) => { const found = known.get(at) ?? githubAt((args) => gh(cwd, args), at); known.set(at, found); return found; }))).includes(true);
};

/** `file` is the front's door; absent — no front up — nothing is taken. The config is read at each look. */
export const takeIssues = (d: Intake & { readonly gh: Gh; readonly cwd: string; readonly file: () => FileIssue | null; readonly everyMs?: number; readonly config?: string }, known = new Map<string, Promise<boolean>>()): Looks => everyLook(async (away) => {
  const file = d.file();
  if (file !== null && (await away(intakeOn(d.config ?? paths.config, repoKey(d.cwd)))) && (await away(mayBeOnGithub(d.gh, d.cwd, known)))) await takeFrom(d, github(d.gh, d.cwd), file, away);
}, d.everyMs ?? EVERY_MS, 'issues');
