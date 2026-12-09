// GitHub is the receipt for a reply: a lost response or local receipt must not post the same answer twice.
import { z } from 'zod';
import type { PrRow } from '../memory/store.js';
import type { PrFixDeps } from './pr-fix.js';
import { OWN_MARK } from './pr-read.js';
import { RepairRefused } from './pr-repair-error.js';

const bodies = z.array(z.object({ body: z.string() }));
const threadPages = z.array(z.object({
  errors: z.never().optional(),
  data: z.object({ node: z.object({ comments: z.object({ nodes: bodies }) }) }),
}));
const commentPages = z.array(bodies);
const SHORT = 8;
const QUERY = 'query($thread:ID!,$endCursor:String){node(id:$thread){... on PullRequestReviewThread{comments(first:100,after:$endCursor){nodes{body} pageInfo{hasNextPage endCursor}}}}}';
type Answering = PrRow['answering'][number];

const replies = async (d: PrFixDeps, pr: PrRow, thread: string): Promise<readonly string[]> => {
  const args = thread === ''
    ? [`repos/{owner}/{repo}/issues/${String(pr.number)}/comments?per_page=100`]
    : ['graphql', '-F', `thread=${thread}`, '-f', `query=${QUERY}`];
  const read = await d.gh(d.cwd, ['api', '--paginate', '--slurp', ...args]);
  if (!read.ok) throw new RepairRefused(read.error);
  const json: unknown = JSON.parse(read.value);
  return thread === ''
    ? commentPages.parse(json).flatMap((page) => page.map((comment) => comment.body))
    : threadPages.parse(json).flatMap((page) => page.data.node.comments.nodes.map((comment) => comment.body));
};

/** Read every page before posting. Replies are best-effort; unreadable readback skips the answer. */
export const repairReply = async (d: PrFixDeps, pr: PrRow, a: Answering, fix: { readonly id: string; readonly sha: string }): Promise<boolean> => {
  try {
    const legacy = `Fixed in ${fix.sha.slice(0, SHORT)}. ${OWN_MARK}`;
    const mark = `<!-- briefy:repair:${fix.id}:${encodeURIComponent(a.key)} -->`;
    if ((await replies(d, pr, a.thread)).some((body) => body.includes(mark) || body === legacy)) return true;
    const body = `${legacy}\n${mark}`;
    const posted = a.thread === ''
      ? await d.gh(d.cwd, ['pr', 'comment', String(pr.number), '--body', body])
      : await d.gh(d.cwd, ['api', 'graphql', '-F', `t=${a.thread}`, '-f', `b=${body}`, '-f', 'query=mutation($t:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$t,body:$b}){comment{id}}}']);
    if (!posted.ok) throw new RepairRefused(posted.error);
    return true;
  } catch {
    return false;
  }
};
