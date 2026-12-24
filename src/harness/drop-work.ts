// **`/drop` throws work away in one step**: stopped, its checkout, scratch, branch (here and on origin) and PR gone, its
// last commit kept in `refs/briefy/dropped/<id>`, which nothing of Briefy's reads, its row off the board. Your own word, so no card.
import { WORKER } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { forgetTaught, putBackLine } from '../memory/forget-task.js';
import { WORK_OVER, taskRows, type PrRow, type Store } from '../memory/store.js';
import { dropGoalFiles, dropScratch } from '../workers/scratch.js';
import { leaveCrew } from './crew.js';
import { gh as realGh, type Gh } from './gh.js';
import { closedOutside, WATCHED } from './pr-outside.js';
import { queued } from './reclaim.js';
import { git, label, reclaim, rowOf, withRow, type Work } from './results.js';
import { setAside } from './set-aside.js';

type DropDeps = { readonly store: Store; readonly bus: EventBus; readonly tasks?: { readonly kill: (id: string, door?: string) => Result<string, string> }; readonly gh?: Gh };

/** Whether a row is over, waiting on its bus up to `WORKER.dropWaitMs` for a worker already asked to stop. */
const over = (d: DropDeps, id: string): Promise<boolean> => new Promise((resolve) => {
  const now = (): boolean => { const r = rowOf(d.store, id); return !r.ok || WORK_OVER.has(r.value.state); };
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
  const r = await reclaim(d.store, repo, now.value, { bus: d.bus });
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
const dropRow = async (d: DropDeps, row: Work): Promise<Result<string, string>> => {
  const checkout = WORK_OVER.has(row.state) ? await checkoutGone(d, row.repo ?? '', row.id) : err(`${label(row)} is still stopping — /drop ${row.id} again once it has`);
  if (!checkout.ok) return checkout;
  const gone = await branchGone(d, row), left = row.kind === 'goal' ? ok('') : leaveCrew(d, row.id); // a goal has no row in the crew
  if (!left.ok) return err([checkout.value, ...gone, left.error].filter((s) => s !== '').join(' · '));
  const said = [checkout.value, ...gone, left.value === '' ? '' : `left the crew${left.value}`].filter((s) => s !== '');
  if (row.kind === 'goal') await dropGoalFiles(row.id);
  return ok(`dropped ${label(row)}${said.length === 0 ? ' — nothing of it was left to remove' : `: ${said.join(' · ')}`}`);
};

/** **`/drop <task|goal>`**: unfinished work — a goal's own, or a task of a goal already over — asked to stop and waited
 *  for first. A refusal says what went before it, and nothing after it goes. */
export const dropTask = (d: DropDeps, id: string): Promise<Result<string, string>> => withRow(d.store, id, async (found) => {
  const tasks = found.kind === 'goal' ? taskRows(d.store).filter((t) => t.goalId === id) : [], ids = [...tasks.map((t) => t.id), id];
  for (const one of WORK_OVER.has(found.state) ? tasks.filter((t) => !WORK_OVER.has(t.state)).map((t) => t.id) : [id]) {
    const asked = d.tasks?.kill(one, '/drop') ?? err(`${label(found)} still has work at it, and nothing here can stop it`);
    if (!asked.ok) return asked;
  }
  await Promise.all(ids.map((one) => over(d, one)));
  const said: string[] = [];
  for (const one of ids) {
    const r = await withRow(d.store, one, (row) => dropRow(d, row));
    if (!r.ok) return err([...said, r.error].join('\n'));
    said.push(r.value);
  }
  return ok(said.join('\n'));
});
