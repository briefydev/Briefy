// **Issues in, merged PRs out** (the owner, 2026-09-26: ahead of Agent Orchestrator). Briefy took work only from its
// chat. Now an open issue labelled `briefy` is work: filed through the one door every line takes (`delegated.ts`, the
// front's `file`), answered on the issue at once, and its PR carries `Closes #N` (`Said.closes`) — GitHub links the two,
// and the merge closes the issue. Applying a label takes triage rights, so the label is someone with a say asking.
// Taken is on GitHub itself — Briefy's own comment on the issue — so a restart or a second daemon never takes it twice.
import { z } from 'zod';
import { fitted } from '../core/fit.js';
import { attempt } from '../core/result.js';
import { featureOn, heldConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { repoKey } from '../core/same-path.js';
import type { Gh } from './gh.js';
import { OWN_MARK } from './pr-read.js';
import { everyLook, type Away, type Looks } from './looks.js';

const ISSUE_LABEL = 'briefy';
/** The line a task filed from an issue carries, so its worker knows the issue; its PR closes it from the filing's own field. */
export const issueRef = (n: number): string => `GitHub issue #${String(n)}`;

const EVERY_MS = 120_000;
/** Issues taken at one look: a burst is taken over several, not all at once. */
const AT_A_LOOK = 2;
const BODY_CHARS = 4000;

const listed = z.array(z.object({ number: z.number(), title: z.string().default(''), body: z.string().default('') }));
type Issue = z.infer<typeof listed>[number];

const openIssues = async (gh: Gh, cwd: string): Promise<readonly Issue[]> => {
  const said = await gh(cwd, ['issue', 'list', '--state', 'open', '--label', ISSUE_LABEL, '--limit', '30', '--json', 'number,title,body']);
  const json = said.ok ? attempt((): unknown => JSON.parse(said.value)) : null;
  const read = json?.ok === true ? listed.safeParse(json.value) : null;
  return read?.success === true ? read.data : [];
};

const pages = z.array(z.array(z.object({ body: z.string().default('') })));
/** Every comment's words on an issue or PR, every page of them, or null where they cannot be read. Read as JSON, never
 *  as text: `gh --jq` writes `<` as `\u003c`, and a text search for the mark never matched. One page held 30, so on a
 *  busy issue the mark was never found and the issue was taken again at every look. */
export const commentBodies = async (gh: Gh, cwd: string, n: number): Promise<readonly string[] | null> => {
  const said = await gh(cwd, ['api', `repos/{owner}/{repo}/issues/${String(n)}/comments`, '--paginate', '--slurp']);
  const json = said.ok ? attempt((): unknown => JSON.parse(said.value)) : null;
  const read = json?.ok === true ? pages.safeParse(json.value) : null;
  return read?.success === true ? read.data.flat().map((c) => c.body) : null;
};

/** Briefy has answered on it already: a comment under its mark. A read that fails is taken: the side to fail on. */
const taken = async (gh: Gh, cwd: string, n: number): Promise<boolean> => (await commentBodies(gh, cwd, n))?.some((b) => b.includes(OWN_MARK)) ?? true;

/** The line the issue is filed as: its title, its words, and the reference its PR closes. */
const lineOf = (i: Issue): string => [i.title, '', fitted(i.body, BODY_CHARS, () => `the rest: gh issue view ${String(i.number)}`), '', issueRef(i.number)].join('\n');

export type IssueTaker = Looks;

/** Whether the intake runs here: `/settings issues off` stops it everywhere, the folder in `issuesOff` here alone. */
const intakeOn = async (path: string, folder: string): Promise<boolean> => { const config = await heldConfig(path); return featureOn(config, 'issues') && !config.issuesOff.includes(folder); };

/** `file` is the front's door, in words it answers with (`→ implement #7 …`); absent — no front up — nothing is taken.
 *  The config is read at each look, so turning the intake off counts at the next one. */
export const takeIssues = (d: { readonly gh: Gh; readonly cwd: string; readonly file: (() => ((line: string, said: { readonly closes: string }) => Promise<string>) | null); readonly everyMs?: number; readonly config?: string }): IssueTaker => {
  const look = async (away: Away): Promise<void> => {
    const file = d.file();
    if (file === null || !(await away(intakeOn(d.config ?? paths.config, repoKey(d.cwd))))) return;
    let took = 0;
    for (const issue of await away(openIssues(d.gh, d.cwd))) {
      if (took >= AT_A_LOOK) return;
      if (await away(taken(d.gh, d.cwd, issue.number))) continue;
      took += 1;
      // Said first, so the issue is taken before the work is: a look that overlaps this one sees the mark. One that did not post files nothing.
      if (!(await away(d.gh(d.cwd, ['issue', 'comment', String(issue.number), '--body', `On it — Briefy is working on this; its pull request will close this issue. ${OWN_MARK}`]))).ok) continue;
      const ack = await away(file(lineOf(issue), { closes: `Closes #${String(issue.number)}` }));
      // The ack's head alone — `→ implement #28: <title>` — never the whole brief the line carried after it.
      await away(d.gh(d.cwd, ['issue', 'comment', String(issue.number), '--body', `${(ack.split('\n')[0] ?? ack).split('; ')[0] ?? ack} ${OWN_MARK}`]));
    }
  };
  return everyLook(look, d.everyMs ?? EVERY_MS, 'issues');
};
