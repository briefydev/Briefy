// **Linear issues in, merged PRs out** (plan step 2c): the GitHub issue door (`issues.ts`) for a team that plans in
// Linear. Off until connected: `/linear connect` keeps the key sealed (`memory/store-secrets.ts`), `/linear team ENG`
// binds this repo to a team, and only then is Linear asked anything — every two minutes, for the team's open issues
// labelled `briefy`. Plain `fetch` to its GraphQL API; no SDK. Each issue is filed through the one door every line
// takes (the front's `file`) and answered on the issue at once; its line carries `Linear issue ENG-12`, which the PR
// body turns into `Fixes ENG-12` (`pr-body.ts`), so Linear's GitHub link names the PR on the issue and closes it at
// the merge. Taken is on Linear itself: Briefy's first words there, so a restart or a second daemon never takes one
// twice. Not the HTML mark GitHub keeps (`OWN_MARK`): Linear's editor may drop an HTML comment, and a mark that is
// gone is an issue taken again at every look.
import { z } from 'zod';
import { fitted } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import { everyLook, type Away, type Looks } from './looks.js';

const API = 'https://api.linear.app/graphql';
const LABEL = 'briefy';
const EVERY_MS = 120_000;
/** Issues taken at one look: a burst is taken over several, not all at once. */
const AT_A_LOOK = 2;
const BODY_CHARS = 4000;
/** The sealed store's name for the key. */
export const LINEAR_DOOR = 'linear';
/** Briefy's first words on an issue it takes — and how a later look knows it was taken. */
const ON_IT = 'On it — Briefy is working on this';

/** The line a task filed from an issue carries, so its worker knows the issue; its PR closes it from `Said.closes`. */
export const linearRef = (identifier: string): string => `Linear issue ${identifier}`;

const OPEN = 'query Open($team: String!, $label: String!) { issues(first: 30, filter: { team: { key: { eq: $team } }, labels: { name: { eqIgnoreCase: $label } }, state: { type: { nin: ["completed", "canceled"] } } }) { nodes { id identifier title description comments(first: 50) { nodes { body } } } } }';
const COMMENT = 'mutation Say($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }';
const WHO = 'query Who { viewer { name } teams(first: 50) { nodes { key name } } }';

const issueShape = z.object({ id: z.string(), identifier: z.string(), title: z.string().default(''), description: z.string().nullable().default(''), comments: z.object({ nodes: z.array(z.object({ body: z.string().default('') })) }).default({ nodes: [] }) });
type Issue = z.infer<typeof issueShape>;
const openShape = z.object({ data: z.object({ issues: z.object({ nodes: z.array(issueShape) }) }) });
const whoShape = z.object({ data: z.object({ viewer: z.object({ name: z.string() }), teams: z.object({ nodes: z.array(z.object({ key: z.string(), name: z.string() })) }) }) });
const errorsShape = z.object({ errors: z.array(z.object({ message: z.string() })).min(1) });

export type Dial = typeof fetch;

/** One GraphQL call with the key: the answer's JSON, or why not — the HTTP status, or the API's own first error. */
const call = async (d: { readonly key: string; readonly dial: Dial }, query: string, variables: Record<string, unknown>): Promise<Result<unknown, string>> => {
  try {
    const res = await d.dial(API, { method: 'POST', headers: { 'content-type': 'application/json', authorization: d.key }, body: JSON.stringify({ query, variables }) });
    const json: unknown = await res.json();
    const refused = errorsShape.safeParse(json);
    if (refused.success) return err(`Linear said: ${refused.data.errors[0]?.message ?? ''}`);
    return res.ok ? ok(json) : err(`Linear answered ${String(res.status)}`);
  } catch (e: unknown) {
    return err(`Linear did not answer — ${e instanceof Error ? e.message : String(e)}`);
  }
};

/** Who the key is, and the teams it sees: what `/linear connect` checks a key with before it keeps it. */
export const whoIs = async (d: { readonly key: string; readonly dial: Dial }): Promise<Result<z.infer<typeof whoShape>['data'], string>> => {
  const r = await call(d, WHO, {});
  if (!r.ok) return r;
  const read = whoShape.safeParse(r.value);
  return read.success ? ok(read.data.data) : err('Linear answered in a shape Briefy does not read');
};

const openIssues = async (d: { readonly key: string; readonly dial: Dial }, team: string): Promise<readonly Issue[]> => {
  const r = await call(d, OPEN, { team, label: LABEL });
  const read = r.ok ? openShape.safeParse(r.value) : null;
  return read?.success === true ? read.data.data.issues.nodes : [];
};

/** The line an issue is filed as: its title, its words, and the reference its PR fixes. */
const lineOf = (i: Issue): string => [i.title, '', fitted(i.description ?? '', BODY_CHARS, () => `the rest is on ${linearRef(i.identifier)}`), '', linearRef(i.identifier)].join('\n');

/** `key` and `team` are read at every look — a key forgotten or a team unbound a minute ago counts now; `file` is the
 *  front's door, and absent — no front up — nothing is taken. */
export type LinearDeps = { readonly key: () => string | null; readonly team: () => Promise<string | null>; readonly file: () => ((line: string, said: { readonly closes: string }) => Promise<string>) | null; readonly dial?: Dial; readonly everyMs?: number };

export const takeLinear = (d: LinearDeps): Looks => {
  const dial = d.dial ?? fetch;
  const look = async (away: Away): Promise<void> => {
    const key = d.key();
    const team = key === null ? null : await away(d.team());
    const file = d.file();
    if (key === null || team === null || file === null) return;
    const at = { key, dial };
    const say = (issueId: string, body: string): Promise<Result<unknown, string>> => away(call(at, COMMENT, { issueId, body }));
    const open = (await away(openIssues(at, team))).filter((i) => !i.comments.nodes.some((c) => c.body.includes(ON_IT)));
    for (const issue of open.slice(0, AT_A_LOOK)) {
      // Said first, so the issue is taken before the work is: a look that overlaps this one sees the words.
      await say(issue.id, `${ON_IT}; its pull request will close this issue.`);
      const ack = await away(file(lineOf(issue), { closes: `Fixes ${issue.identifier}` }));
      await say(issue.id, (ack.split('\n')[0] ?? ack).split('; ')[0] ?? ack);
    }
  };
  return everyLook(look, d.everyMs ?? EVERY_MS, 'linear');
};
