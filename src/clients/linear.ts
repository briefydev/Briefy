// Linear's GraphQL API as Briefy calls it: plain `fetch` with the key, no SDK. The issue intake that reads it is
// `harness/linear.ts`; `/linear connect` checks a key with `whoIs`.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';

const API = 'https://api.linear.app/graphql';
/** The team's open labelled issues, a page at a time, and the same narrowed to those a comment's words are on. */
const issuesQuery = (o: { readonly vars: string; readonly filter: string }): string => `query Open($team: String!, $label: String!, $after: String${o.vars}) { issues(first: 50, after: $after, filter: { team: { key: { eq: $team } }, labels: { name: { eqIgnoreCase: $label } }, state: { type: { nin: ["completed", "canceled"] } }${o.filter} }) { nodes { id identifier title description } pageInfo { hasNextPage endCursor } } }`;
const OPEN = issuesQuery({ vars: '', filter: '' });
const MARKED = issuesQuery({ vars: ', $mark: String!', filter: ', comments: { body: { contains: $mark } }' });
const COMMENT = 'mutation Say($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }';
const WHO = 'query Who { viewer { name } teams(first: 50) { nodes { key name } } }';

const issueShape = z.object({ id: z.string(), identifier: z.string(), title: z.string().default(''), description: z.string().nullable().default('') });
export type LinearIssue = z.infer<typeof issueShape>;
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
const everyIssue = async (d: { readonly key: string; readonly dial: Dial }, query: string, variables: Record<string, unknown>): Promise<Result<readonly LinearIssue[], string>> => {
  const all: LinearIssue[] = [];
  for (let after: string | null = null; ;) {
    const r = await call(d, query, { ...variables, after }), read = r.ok ? openShape.safeParse(r.value) : null;
    if (read?.success !== true) return r.ok ? err('Linear answered in a shape Briefy does not read') : r;
    const { nodes, pageInfo } = read.data.data.issues;
    all.push(...nodes);
    if (!pageInfo.hasNextPage || pageInfo.endCursor === null || pageInfo.endCursor === after) return ok(all);
    after = pageInfo.endCursor;
  }
};
type At = { readonly key: string; readonly dial: Dial };
type Team = { readonly team: string; readonly label: string };
/** The team's open issues under the label, every page. */
export const openIssues = (at: At, of: Team): Promise<Result<readonly LinearIssue[], string>> => everyIssue(at, OPEN, of);
/** The same, narrowed by Linear's own filter to those a comment with `mark` in it is on. */
export const markedIssues = (at: At, of: Team & { readonly mark: string }): Promise<Result<readonly LinearIssue[], string>> => everyIssue(at, MARKED, of);
/** A comment on an issue. */
export const sayOnIssue = (at: At, issueId: string, body: string): Promise<Result<unknown, string>> => call(at, COMMENT, { issueId, body });
