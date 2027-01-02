// **`/drop` throws work away in one step**: stopped, its checkout, scratch, branch (here and on origin) and PR gone, its
// last commit kept in `refs/briefy/dropped/<id>`, which nothing of Briefy's reads, its row off the board. Your own word, so
// no card — but for files no commit has, which nothing could bring back: those are named and asked about first.
import { WORKER } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import type { TaskControls } from '../tools/types.js';
import { err, mapErr, ok, orError, type Result } from '../core/result.js'; import { unlessCut, type Asked, type Off } from '../core/cut-off.js';
import { filesNamed } from '../core/changes.js'; import { plural } from '../core/words.js';
import { forgetTaught, putBackLine } from '../memory/forget-task.js';
import { WORK_OVER, taskRows, type PrRow, type Store } from '../memory/store.js';
import { dropGoalFiles, dropScratch } from '../workers/scratch.js'; import { heldFiles } from '../workers/worktree.js'; import { followedOr } from '../workers/head.js';
import { leaveCrew } from './crew.js';
import { gh as realGh, type Gh } from './gh.js';
import { closedOutside, WATCHED } from './pr-outside.js';
import { cardId, type Asker } from './ask.js';
import { queued, saidDelete } from './reclaim.js';
import { git, label, reclaim, rowOf, withRow, type Work } from './results.js';
import { setAside } from './set-aside.js';

type DropDeps = { readonly store: Store; readonly bus: EventBus; readonly tasks?: { readonly kill: TaskControls['kill'] }; readonly gh?: Gh; /** Why its checkout stays, asked as its turn comes. */ readonly off?: Off | undefined; /** Absent, nobody can say yes: uncommitted work refuses. */ readonly asker?: Pick<Asker, 'ask'> };

/** Whether a row is over, waiting on its bus up to `WORKER.dropWaitMs` for a worker already asked to stop. */
const over = (d: DropDeps, id: string): Promise<boolean> => new Promise((resolve) => {
  const now = (): boolean => { const r = rowOf(d.store, id); return !r.ok || WORK_OVER.has(r.value.state); };
  const settle = (): void => { clearTimeout(timer); off(); resolve(now()); };
  const off = d.bus.subscribe((e) => { if ('taskId' in e && e.taskId === id && now()) settle(); });
  const timer = setTimeout(settle, WORKER.dropWaitMs);
  if (now()) settle();
});

/** Its checkout given back in the repo's own line (`reclaim.ts queued`), read again there. Uncommitted work refuses, named
 *  in `holds`, but where it is the very files `agreed` to be deleted. */
const checkoutGone = (d: DropDeps, repo: string, id: string, agreed: readonly string[] = []): Promise<Result<string, { readonly said: string; readonly holds: readonly string[] }>> => queued(repo, async () => {
  const now = await unlessCut(d.off, () => Promise.resolve(rowOf(d.store, id)));
  if (!now.ok) return err({ said: now.error, holds: [] });
  const path = now.value.worktree ?? '';
  if (path === '') return ok('');
  const held = await heldFiles(path), holds = held.ok ? held.value : [];
  const yes = holds.length > 0 && holds.join('\0') === agreed.join('\0');
  const r = await reclaim(d.store, repo, { ...now.value, ...(yes ? { uncommitted: 'discard' as const } : {}) }, { bus: d.bus });
  if (r === 'kept') return err({ said: `kept the checkout of ${label(now.value)} — ${path} holds uncommitted work: ${filesNamed(holds)}; commit it or discard it there, then /drop ${id} again`, holds });
  if (r !== 'gone') return err({ said: orError(mapErr(await followedOr({ path, branch: now.value.branch ?? '', repo }, `could not remove the checkout of ${label(now.value)} — ${path} is still there; remove it yourself, then /drop ${id} again`), (why) => `kept the checkout of ${label(now.value)} — ${why}; once git can move the branch there, /drop ${id} again`)), holds: [] });
  await dropScratch(path);
  return ok('checkout removed');
});

/** …asking first where it holds files no commit has: nothing is deleted but on your `delete`, on any dial. */
const checkoutDropped = async (d: DropDeps, row: Work): Promise<Result<string, string>> => {
  const repo = row.repo ?? '', first = await checkoutGone(d, repo, row.id);
  if (first.ok) return first;
  const { said, holds } = first.error, by: Asked = {};
  if (holds.length === 0 || d.asker === undefined) return err(said);
  const answer = await d.asker.ask(`${label(row)} holds ${plural(holds.length, 'file')} no commit has: ${filesNamed(holds)}\nKeep or delete?`, ['keep', 'delete'], { id: cardId('drop', row.id), kind: 'question', answeredOff: (off) => { by.off = off; }, consequences: { keep: 'drops nothing: the task, its branch and these files stay', delete: 'deletes these files for good, and drops the task' } });
  return saidDelete(answer) ? mapErr(await checkoutGone({ ...d, off: by.off }, repo, row.id, holds), (e) => e.said) : err(said);
};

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

/** One task or goal thrown away, read again now — its goal files and installs too; one still stopping is refused, nothing of it removed. */
const dropRow = async (d: DropDeps, row: Work): Promise<Result<string, string>> => {
  const checkout = WORK_OVER.has(row.state) ? await checkoutDropped(d, row) : err(`${label(row)} is still stopping — /drop ${row.id} again once it has`);
  if (!checkout.ok) return checkout;
  const gone = await branchGone(d, row), left = row.kind === 'goal' ? ok('') : leaveCrew(d, row.id); // a goal has no row in the crew
  if (!left.ok) return err([checkout.value, ...gone, left.error].filter((s) => s !== '').join(' · '));
  const said = [checkout.value, ...gone, left.value === '' ? '' : `left the crew${left.value}`].filter((s) => s !== '');
  await dropGoalFiles(row.id);
  return ok(`dropped ${label(row)}${said.length === 0 ? ' — nothing of it was left to remove' : `: ${said.join(' · ')}`}`);
};

/** **`/drop <task|goal>`**: unfinished work — a goal's own, or a task of a goal already over — asked to stop and waited
 *  for first. A refusal says what went before it, and nothing after it goes. */
export const dropTask = (d: DropDeps, id: string): Promise<Result<string, string>> => withRow(d.store, id, async (found) => {
  const tasks = found.kind === 'goal' ? taskRows(d.store).filter((t) => t.goalId === id) : [], ids = [...tasks.map((t) => t.id), id];
  for (const one of WORK_OVER.has(found.state) ? tasks.filter((t) => !WORK_OVER.has(t.state)).map((t) => t.id) : [id]) {
    const asked = d.tasks?.kill(one, 'user', '/drop') ?? err(`${label(found)} still has work at it, and nothing here can stop it`);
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
