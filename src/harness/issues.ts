// **Issues in, merged PRs out.** An open issue labelled `briefy` is work: filed through the one door every line takes
// (`delegated.ts`, the front's `file`), and its PR closes it. Applying a label takes triage rights, so the label is
// someone with a say asking. Taken is in Briefy's own store (`memory/store-issues.ts`), kept in the write that files the
// task: a comment can be edited or deleted, and an issue read as free again is paid work filed twice. The comment Briefy
// leaves tells people, and tells a Briefy on another machine, whose store this one cannot read.
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import type { IssueRef, Store } from '../memory/store.js';
import { featureOn, heldConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { repoKey } from '../core/same-path.js';
import type { Gh } from './gh.js';
import { OWN_MARK } from './pr-read.js';
import { noteOnce } from '../memory/store-notices.js';
import { everyLook, type Away, type Looks } from './looks.js';

const ISSUE_LABEL = 'briefy';
/** The line a task filed from an issue carries, so its worker knows the issue; its PR closes it from the kept issue. */
export const issueRef = (n: number): string => `GitHub issue #${String(n)}`;

const EVERY_MS = 120_000;
/** Issues taken at one look: a burst is taken over several, not all at once. */
const AT_A_LOOK = 2;
const BODY_CHARS = 4000;

/** Every page of one of GitHub's lists, as `gh` follows them, or why it cannot be read. Read as JSON, never as text:
 *  `gh --jq` writes `<` as `\u003c`, and a text search for the mark never matched. */
const everyPage = async <T>(gh: Gh, cwd: string, path: string, item: z.ZodType<T>): Promise<Result<readonly T[], string>> => {
  const said = await gh(cwd, ['api', path, '--paginate', '--slurp']);
  if (!said.ok) return said;
  const json = attempt((): unknown => JSON.parse(said.value)), read = json.ok ? z.array(z.array(item)).safeParse(json.value) : null;
  return read?.success === true ? ok(read.data.flat()) : err('GitHub answered in a shape Briefy does not read');
};

/** GitHub lists a pull request among the issues, under a `pull_request` key: that one is no issue. */
const listed = z.object({ node_id: z.string(), number: z.number(), title: z.string().default(''), body: z.string().nullable().default('').transform((b) => b ?? ''), pull_request: z.unknown().optional() });
type Issue = z.infer<typeof listed>;
/** Every comment's words on an issue or PR. */
export const commentBodies = async (gh: Gh, cwd: string, n: number): Promise<Result<readonly string[], string>> => { const all = await everyPage(gh, cwd, `repos/{owner}/{repo}/issues/${String(n)}/comments?per_page=100`, z.object({ body: z.string().default('') })); return all.ok ? ok(all.value.map((c) => c.body)) : all; };
/** The line the issue is filed as: its title, its words, and the reference its PR closes. */
const lineOf = (i: Issue): string => [i.title, '', i.body.slice(0, BODY_CHARS), '', issueRef(i.number)].join('\n');

/** One tracker as the intake reads it. `about`: what its notices are about, the tracker and the place it is read for;
 *  `name`: the issue as a person names it; `line`: what it is filed as; `marked`: a Briefy this store knows nothing of
 *  answered on it already, on another machine or before the store kept issues. */
export type Tracker<I> = { readonly about: string; readonly open: () => Promise<Result<readonly I[], string>>; readonly ref: (issue: I) => IssueRef; readonly name: (issue: I) => string; readonly line: (issue: I) => string; readonly marked: (issue: I) => Promise<Result<boolean, string>>; readonly say: (issue: I, words: string) => Promise<Result<unknown, string>> };
export type FileIssue = (line: string, said: { readonly issue: IssueRef }) => Promise<string>;
type Intake = { readonly store: Pick<Store, 'issueTask' | 'firstSaid' | 'unsay'>; readonly bus: EventBus };
/** Briefy's first words on an issue it takes. */
export const ON_IT = 'On it — Briefy is working on this';

/** Whether an issue is taken: by a task of this store, or by a Briefy this store knows nothing of. */
const taken = async <I>(d: Intake, t: Tracker<I>, issue: I): Promise<Result<boolean, string>> => {
  const held = d.store.issueTask(t.ref(issue));
  if (!held.ok) return err(held.error.message);
  return held.value === null ? t.marked(issue) : ok(true);
};

/** One open issue: left where it is taken, else filed and then said on the issue; true where it was this look's to take.
 *  Whether it was filed is read back from the store, never from the door's words. */
const takeOne = async <I>({ d, t, file, away }: { readonly d: Intake; readonly t: Tracker<I>; readonly file: FileIssue; readonly away: Away }, issue: I): Promise<boolean> => {
  const ref = t.ref(issue), had = await away(taken(d, t, issue)), note = (detail: string): void => { noteOnce(d, `${t.about}:${ref.id}`, '', `${t.name(issue)} ${detail}`); };
  if (!had.ok) note(`is not taken: whether it is taken already could not be read — ${had.error}`);
  if (!had.ok || had.value) return false;
  const ack = await away(file(t.line(issue), { issue: ref })), filed = d.store.issueTask(ref), id = filed.ok ? filed.value : null;
  const posted = id === null ? err(`was not filed: ${ack}`) : await away(t.say(issue, `${ON_IT}, as its task ${id}; its pull request will close this issue.`));
  if (!posted.ok) note(id === null ? posted.error : `is task #${id} here, and Briefy could not say so on the issue: ${posted.error}`);
  return true;
};

/** **One look at a tracker**: each open issue no task was filed for is filed, a few at a look. What could not be read,
 *  filed or answered is said once, as what it is, and the next look tries it again. */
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
  marked: async (i) => { const said = await commentBodies(gh, cwd, i.number); return said.ok ? ok(said.value.some((b) => b.includes(OWN_MARK))) : said; },
  say: (i, words) => gh(cwd, ['issue', 'comment', String(i.number), '--body', `${words} ${OWN_MARK}`]),
});

/** Whether the intake runs here: `/settings issues off` stops it everywhere, the folder in `issuesOff` here alone. */
const intakeOn = async (path: string, folder: string): Promise<boolean> => { const config = await heldConfig(path); return featureOn(config, 'issues') && !config.issuesOff.includes(folder); };

/** `file` is the front's door; absent — no front up — nothing is taken. The config is read at each look, so turning
 *  the intake off counts at the next one. */
export const takeIssues = (d: Intake & { readonly gh: Gh; readonly cwd: string; readonly file: () => FileIssue | null; readonly everyMs?: number; readonly config?: string }): Looks => {
  const look = async (away: Away): Promise<void> => {
    const file = d.file();
    if (file !== null && (await away(intakeOn(d.config ?? paths.config, repoKey(d.cwd))))) await takeFrom(d, github(d.gh, d.cwd), file, away);
  };
  return everyLook(look, d.everyMs ?? EVERY_MS, 'issues');
};
