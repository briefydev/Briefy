// **`/drop` throws work away in one step** (wave 5): stopped as `/kill` stops it, its checkout and scratch removed, its
// last commit kept in `refs/briefy/dropped/<id>` (nothing of Briefy's reads it), its branch deleted here and on origin,
// its PR closed; a goal's tasks first, then its own branch and files. Your own word, so no card.
import { WORKER } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { forgetTaught, putBackLine } from '../memory/forget-task.js';
import { taskRows, type PrRow, type Store } from '../memory/store.js';
import { dropGoalFiles, dropScratch } from '../workers/scratch.js';
import { gh as realGh, type Gh } from './gh.js';
import { closedOutside, WATCHED } from './pr-outside.js';
import { queued } from './reclaim.js';
import { git, label, reclaim, rowOf, type Work } from './results.js';
import { setAside } from './set-aside.js';

const OVER: ReadonlySet<string> = new Set(['done', 'merged', 'failed', 'dropped']);
type DropDeps = { readonly store: Store; readonly bus: EventBus; readonly tasks?: { readonly kill: (id: string, door?: string) => Result<string, string> }; readonly gh?: Gh };

/** Whether a row is over, waiting on its bus up to `WORKER.dropWaitMs` for a worker already asked to stop. */
const over = (d: DropDeps, id: string): Promise<boolean> => new Promise((resolve) => {
  const now = (): boolean => { const r = rowOf(d.store, id); return !r.ok || OVER.has(r.value.state); };
  const settle = (): void => { clearTimeout(timer); off(); resolve(now()); };
  const off = d.bus.subscribe((e) => { if ('taskId' in e && e.taskId === id && now()) settle(); });
  const timer = setTimeout(settle, WORKER.dropWaitMs);
  if (now()) settle();
});

/** Its checkout given back in the repo's own line (`reclaim.ts queued`), read again there; uncommitted work refuses. */
const checkoutGone = (d: DropDeps, repo: string, id: string): Promise<Result<string, string>> => queued(repo, async () => {
  const now = rowOf(d.store, id);
  if (!now.ok) return now;
  const path = now.value.worktree ?? '';
  if (path === '') return ok('');
  const r = await reclaim(d.store, repo, now.value);
  if (r !== 'gone') return err(r === 'kept' ? `kept the checkout of ${label(now.value)} — ${path} holds uncommitted work; commit it or discard it there, then /drop ${id} again` : `could not remove the checkout of ${label(now.value)} — ${path} is still there; remove it yourself, then /drop ${id} again`);
  await dropScratch(path);
  return ok('checkout removed');
});

/** Its PR closed, and its branch deleted on origin only while origin's tip is the one Briefy pushed there. */
const prGone = async (d: DropDeps, repo: string, pr: PrRow): Promise<readonly string[]> => {
  const open = WATCHED.has(pr.state) || pr.state === 'stopped', closed = open ? await (d.gh ?? realGh)(repo, ['pr', 'close', pr.url]) : ok('');
  if (open && closed.ok) closedOutside(d, pr);
  const deleted = await git(repo, ['push', ...(pr.pushed === '' ? [] : [`--force-with-lease=refs/heads/${pr.branch}:${pr.pushed}`]), 'origin', `:refs/heads/${pr.branch}`]);
  return [open ? `PR #${String(pr.number)} ${closed.ok ? 'closed' : `left open: ${closed.error}`}` : '', `${pr.branch} ${deleted.ok ? 'deleted' : `not deleted: ${deleted.error}`} on origin`];
};

/** Work that never landed takes back the decisions its worker taught (`forget-task.ts`). */
const forgot = (d: DropDeps, row: Work): readonly string[] => {
  const { forgot: n, back } = row.kind === 'task' && row.state !== 'merged' ? forgetTaught(d, row.id) : { forgot: 0, back: 0 };
  return n === 0 ? [] : [`forgot the ${n === 1 ? 'decision' : `${String(n)} decisions`} it taught`, putBackLine(back)];
};

/** Its PR and its branch, the tip kept before the branch goes. */
const branchGone = async (d: DropDeps, row: Work): Promise<readonly string[]> => {
  const repo = row.repo ?? '', branch = row.branch ?? '', read = d.store.prOf(row.id), kept = `refs/briefy/dropped/${row.id}`;
  const prs = repo !== '' && read.ok && read.value !== null ? await prGone(d, repo, read.value) : [];
  const gone = repo !== '' && branch !== '' && (await setAside(git, repo, { id: row.id, branch }, kept));
  return [...prs, gone ? `${branch} deleted — \`git branch ${branch} ${kept}\` brings it back` : '', ...forgot(d, row)];
};

/** One task or goal thrown away, read again now — a goal's files too; one still stopping is refused, nothing of it removed. */
const dropRow = async (d: DropDeps, id: string): Promise<Result<string, string>> => {
  const found = rowOf(d.store, id);
  if (!found.ok) return found;
  const checkout = OVER.has(found.value.state) ? await checkoutGone(d, found.value.repo ?? '', id) : err(`${label(found.value)} is still stopping — /drop ${id} again once it has`);
  if (!checkout.ok) return checkout;
  const said = [checkout.value, ...(await branchGone(d, found.value))].filter((s) => s !== '');
  if (found.value.kind === 'goal') await dropGoalFiles(id);
  return ok(`dropped ${label(found.value)}${said.length === 0 ? ' — nothing of it was left to remove' : `: ${said.join(' · ')}`}`);
};

/** **`/drop <task|goal>`**: unfinished work — a goal's own, or a task of a goal already over — asked to stop and waited
 *  for first. A refusal says what went before it, and nothing after it goes. */
export const dropTask = async (d: DropDeps, id: string): Promise<Result<string, string>> => {
  const found = rowOf(d.store, id);
  if (!found.ok) return found;
  const tasks = found.value.kind === 'goal' ? taskRows(d.store).filter((t) => t.goalId === id) : [], ids = [...tasks.map((t) => t.id), id];
  for (const one of OVER.has(found.value.state) ? tasks.filter((t) => !OVER.has(t.state)).map((t) => t.id) : [id]) {
    const asked = d.tasks?.kill(one, '/drop') ?? err(`${label(found.value)} still has work at it, and nothing here can stop it`);
    if (!asked.ok) return asked;
  }
  await Promise.all(ids.map((one) => over(d, one)));
  const said: string[] = [];
  for (const one of ids) {
    const r = await dropRow(d, one);
    if (!r.ok) return err([...said, r.error].join('\n'));
    said.push(r.value);
  }
  return ok(said.join('\n'));
};
