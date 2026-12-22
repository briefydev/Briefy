// **Linear issues in, merged PRs out**: the GitHub issue door (`issues.ts`) for a team that plans in Linear, on the
// same look. Off until connected: `/linear connect` keeps the key sealed (`memory/store-secrets.ts`), `/linear team ENG`
// binds this repo to a team, and only then is Linear asked anything — every two minutes, for the team's open issues
// labelled `briefy`. Plain `fetch` to its GraphQL API; no SDK. Each issue's line carries `Linear issue ENG-12`, and its
// PR body says `Fixes ENG-12` from the kept issue (`pr-body.ts`), so Linear's GitHub link names the PR on the issue and
// closes it at the merge. Another Briefy's answer is read by its words, not the HTML mark GitHub keeps (`OWN_MARK`):
// Linear's editor may drop an HTML comment.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { ON_IT, takeFrom, type FileIssue, type Tracker } from './issues.js';
import { everyLook, type Away, type Looks } from './looks.js';

const API = 'https://api.linear.app/graphql';
const LABEL = 'briefy';
const EVERY_MS = 120_000;
const BODY_CHARS = 4000;
/** The sealed store's name for the key. */
export const LINEAR_DOOR = 'linear';

/** The line a task filed from an issue carries, so its worker knows the issue; its PR closes it from the kept issue. */
export const linearRef = (identifier: string): string => `Linear issue ${identifier}`;

/** The team's open labelled issues, a page at a time, and the same narrowed to those a comment's words are on. */
const issuesQuery = (o: { readonly vars: string; readonly filter: string }): string => `query Open($team: String!, $label: String!, $after: String${o.vars}) { issues(first: 50, after: $after, filter: { team: { key: { eq: $team } }, labels: { name: { eqIgnoreCase: $label } }, state: { type: { nin: ["completed", "canceled"] } }${o.filter} }) { nodes { id identifier title description } pageInfo { hasNextPage endCursor } } }`;
const OPEN = issuesQuery({ vars: '', filter: '' });
const MARKED = issuesQuery({ vars: ', $mark: String!', filter: ', comments: { body: { contains: $mark } }' });
const COMMENT = 'mutation Say($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }';
const WHO = 'query Who { viewer { name } teams(first: 50) { nodes { key name } } }';

const issueShape = z.object({ id: z.string(), identifier: z.string(), title: z.string().default(''), description: z.string().nullable().default('') });
type Issue = z.infer<typeof issueShape>;
const openShape = z.object({ data: z.object({ issues: z.object({ nodes: z.array(issueShape), pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }) }) }) });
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

/** Every page of a list of issues, by Linear's own cursor, or why it cannot be read. */
const everyIssue = async (d: { readonly key: string; readonly dial: Dial }, query: string, variables: Record<string, unknown>): Promise<Result<readonly Issue[], string>> => {
  const all: Issue[] = [];
  for (let after: string | null = null; ;) {
    const r = await call(d, query, { ...variables, after }), read = r.ok ? openShape.safeParse(r.value) : null;
    if (read?.success !== true) return r.ok ? err('Linear answered in a shape Briefy does not read') : r;
    const { nodes, pageInfo } = read.data.data.issues;
    all.push(...nodes);
    if (!pageInfo.hasNextPage || pageInfo.endCursor === null || pageInfo.endCursor === after) return ok(all);
    after = pageInfo.endCursor;
  }
};

/** The line an issue is filed as: its title, its words, and the reference its PR fixes. */
const lineOf = (i: Issue): string => [i.title, '', (i.description ?? '').slice(0, BODY_CHARS), '', linearRef(i.identifier)].join('\n');

/** `key` and `team` are read at every look — a key forgotten or a team unbound a minute ago counts now; `file` is the
 *  front's door, and absent — no front up — nothing is taken. */
export type LinearDeps = Parameters<typeof takeFrom>[0] & { readonly key: () => string | null; readonly team: () => Promise<string | null>; readonly file: () => FileIssue | null; readonly dial?: Dial; readonly everyMs?: number };

/** The team's issues as the intake reads them. Which carry another Briefy's words is asked once a look, of Linear's own filter. */
const linear = (at: { readonly key: string; readonly dial: Dial }, team: string): Tracker<Issue> => {
  let marked: Promise<Result<ReadonlySet<string>, string>> | null = null;
  const everyMarked = async (): Promise<Result<ReadonlySet<string>, string>> => { const r = await everyIssue(at, MARKED, { team, label: LABEL, mark: ON_IT }); return r.ok ? ok(new Set(r.value.map((i) => i.id))) : r; };
  return {
    about: `Linear issues of ${team}`,
    open: () => everyIssue(at, OPEN, { team, label: LABEL }),
    ref: (i) => ({ tracker: 'linear', id: i.id, closes: `Fixes ${i.identifier}` }),
    name: (i) => i.identifier,
    line: lineOf,
    marked: async (i) => { const all = await (marked ??= everyMarked()); return all.ok ? ok(all.value.has(i.id)) : all; },
    say: (i, words) => call(at, COMMENT, { issueId: i.id, body: words }),
  };
};

export const takeLinear = (d: LinearDeps): Looks => {
  const dial = d.dial ?? fetch;
  const look = async (away: Away): Promise<void> => {
    const key = d.key();
    const team = key === null ? null : await away(d.team());
    const file = d.file();
    if (key !== null && team !== null && file !== null) await takeFrom(d, linear({ key, dial }, team), file, away);
  };
  return everyLook(look, d.everyMs ?? EVERY_MS, 'linear');
};
