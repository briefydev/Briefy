// **Where work lands, said one way everywhere**: the branch work lands on is kept with it when it opens, your `into`
// setting for this repo, else the branch your checkout is on. It never follows your checkout after that; you change it
// (`/into`). The merge, the pull request's base, "landed outside Briefy", an undo and every screen read it here.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { settingIn } from '../core/setting.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { asItIs, type Heard } from '../memory/work-origin.js';
import { titleOf } from '../ui/work-title.js';
import { writeBranchFile } from '../workers/own-files.js';
import { git as repoGit } from './landed.js';
import { checkoutBranch } from '../workers/branch-history.js';
import { placeOf } from '../core/git-host.js';
import { daemonGit } from '../workers/daemon-git.js';

/** The branch your setting lands this repo's work on: its own first, then one held everywhere. Null where none is set. */
export const intoSet = (repo: string): string | null => settingIn('into', repo)?.value ?? null;

/** Where work that opens now lands: your setting's branch, else the one your checkout is on — '' on none. */
export const landingNow = async (repo: string): Promise<string> => intoSet(repo) ?? (await checkoutBranch(repo));

/** Where this work lands: the branch kept with it — or, for a goal and a row filed before it was kept, where work
 *  lands now. */
const landsOnOf = async (repo: string, row: { readonly landsOn?: string | null }): Promise<string> => row.landsOn ?? (await landingNow(repo));

/** The branch a merge lands on, checked before anything is asked: one this repo has. `fix`: the way to name another. */
export const landingOf = async (o: { readonly store: Pick<Store, 'byKind' | 'task' | 'tasks' | 'goal'>; readonly repo: string }, row: { readonly id: string; readonly kind: 'task' | 'goal'; readonly landsOn?: string | null }): Promise<Result<string, string>> => {
  const landing = await landsOnOf(o.repo, row);
  const fix = row.kind === 'task' ? `/into ${row.id} <branch>` : '`git switch <branch>`';
  const title = titleOf(row.id, o.store) || 'planned work';
  if (landing === '') return err(`${title} lands on no branch — your checkout was on none — ${fix} names one`);
  const known = await repoGit(o.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${landing}`]);
  return known.ok ? ok(landing) : err(`${title} lands on ${landing}, and this repo has no branch ${landing} — make it, or ${fix} to land it elsewhere`);
};

/** The landing as a merge reads it: null where your checkout stands on it — the merge it always was — else the branch,
 *  landed past your checkout without touching it (`merge-into.ts landElsewhere`). */
export const pastCheckout = async (repo: string, landing: string): Promise<string | null> => ((await checkoutBranch(repo)) === landing ? null : landing);

/** What a room's CLI is told before a turn where its work lands, said as Briefy says it (`own-files.ts` keeps the same). */
const landingTold = (o: { readonly branch: string; readonly landsOn: string }): string =>
  `Briefy: your work in this checkout is on the branch \`${o.branch}\`, and it lands on ${o.landsOn === '' ? 'no branch yet — the developer picks one' : `\`${o.landsOn}\``} when the developer merges it. HEAD is detached on purpose and Briefy moves that branch to your commits: asked which branch you are on, name this one.`;

/** The words a room's CLI has yet to be told about where its work lands: none where they are what it was told last. */
const untold = (row: TaskRow | undefined, told: string | undefined): string | undefined => {
  const branch = row?.branch ?? '';
  if (row?.landsOn === null || row?.landsOn === undefined || branch === '') return undefined;
  const words = landingTold({ branch, landsOn: row.landsOn });
  return words === told ? undefined : words;
};

type Says = { readonly store: Pick<Store, 'task' | 'updateTask' | 'byKind'>; readonly bus: Pick<EventBus, 'emit'>; readonly repo: string };
type Titled = Says & { readonly store: Pick<Store, 'tasks' | 'goal'>; /** Who names the branch: a room's CLI is told it with its next prompt. */ readonly heard?: Heard | undefined };

/** Work that lands on a branch of its own: not a goal's task, which lands with its goal, nor a review, which lands nothing. */
const landsAlone = (row: TaskRow): boolean => row.goalId === null && row.mode !== 'review';

/** **The work's landing said**: kept on its row the first time — your setting's, else your checkout's branch, and never again
 *  on its own — written where its room's CLI reads it, and told to every client. `at`: its checkout and its branch now. */
export const sayLanding = async (d: Says, taskId: string, at: { readonly path: string; readonly branch: string }): Promise<void> => {
  const row = taskIn(d.store, taskId);
  if (row === undefined || !landsAlone(row) || at.branch === '') return;
  const landsOn = row.landsOn ?? (await landingNow(d.repo));
  if (row.landsOn === null) d.store.updateTask(taskId, { landsOn });
  if (row.room !== '' && at.path !== '') await writeBranchFile(at.path, { branch: at.branch, landsOn });
  const place = await placeOfOrigin(d.repo);
  d.bus.emit({ type: 'task.landing', taskId, branch: at.branch, landsOn, ...(place === null ? {} : { publishes: place === 'github' ? 'pr' : 'push' }) });
};

/** The branches on origin whose tip is `head`, by a read of origin's refs: [] where it holds none or cannot be read. */
const onOrigin = async (repo: string, head: string): Promise<readonly string[]> => {
  const refs = await repoGit(repo, ['ls-remote', '--heads', 'origin']);
  if (!refs.ok || head === '') return [];
  return refs.value.split('\n').flatMap((line) => {
    const [sha = '', ref = ''] = line.trim().split(/\s+/u);
    return sha === head && ref.startsWith('refs/heads/') ? [ref.slice('refs/heads/'.length)] : [];
  });
};

/** Where origin is, or null where there is none. */
export const placeOfOrigin = async (repo: string): Promise<Awaited<ReturnType<typeof placeOf>> | null> => {
  const origin = await repoGit(repo, ['remote', 'get-url', '--push', 'origin']);
  return origin.ok ? placeOf(origin.value.trim()) : null;
};
/** The work's branch and landing, where it lands alone on a branch of its own; null otherwise. */
const ownLanding = (store: Says['store'], taskId: string): { readonly branch: string; readonly landsOn: string } | null => {
  const row = taskIn(store, taskId);
  return row === undefined || !landsAlone(row) || row.branch === null || row.branch === '' ? null : { branch: row.branch, landsOn: row.landsOn ?? '' };
};
/** Where origin is no GitHub, the branch on origin that already holds the finished head, so no push is offered. */
export const sayPublished = async (d: Says, taskId: string, at: { readonly head: string }): Promise<void> => {
  const own = ownLanding(d.store, taskId);
  const place = own === null ? null : await placeOfOrigin(d.repo);
  if (own === null || place === null || place === 'github') return;
  const pushed = (await onOrigin(d.repo, at.head))[0];
  if (pushed !== undefined) d.bus.emit({ type: 'task.landing', taskId, ...own, publishes: 'push', pushed });
};

/** Why this work cannot be landed elsewhere, or null where it can. */
const keptWhere = (store: Titled['store'], row: TaskRow, taskId: string, want: string): string | null => {
  const title = titleOf(taskId, store) || 'planned work';
  if (row.goalId !== null) return `${title} lands with ${titleOf(row.goalId, store) || 'planned work'} — /merge ${row.goalId} lands them together`;
  if (row.mode === 'review') return `${title} is a review — it lands nothing`;
  if (row.state === 'merged') return `${title} landed on ${row.landsOn ?? 'your branch'} already — undo that merge first to land it elsewhere`;
  if (want === '') return `name the branch ${title} should land on — /into ${taskId} <branch>`;
  return want === row.branch ? `${want} is its own branch — name the branch ${title} should land on` : null;
};

/** **You land it elsewhere** (`/into`, the row menu — task row 123): a branch this repo has, kept on the row, written where
 *  its room's CLI reads it, told to every client — and to the CLI with your next prompt. */
export const landOn = async (d: Titled, taskId: string, branch: string): Promise<Result<string, string>> => {
  const row = taskIn(d.store, taskId);
  if (row === undefined) return err(`no planned work found for /into ${taskId}`);
  const want = branch.trim();
  const refused = keptWhere(d.store, row, taskId, want);
  if (refused !== null) return err(refused);
  const known = await repoGit(d.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${want}`]);
  if (!known.ok) return err(`this repo has no branch ${want} — \`git branch ${want}\` makes it, then /into ${taskId} ${want}`);
  return (d.heard ?? asItIs)(taskId, async () => {
    d.store.updateTask(taskId, { landsOn: want });
    await sayLanding(d, taskId, { path: row.worktree ?? '', branch: row.branch ?? '' });
    const was = row.landsOn === null || row.landsOn === want ? '' : ` — it was ${row.landsOn === '' ? 'none' : row.landsOn}`;
    return ok(`${titleOf(taskId, d.store) || 'planned work'} lands on ${want} now${was}${await alongWith(d.repo, row.base, want)}`);
  });
};

const filled = (v: string | null | undefined): v is string => v !== null && v !== undefined && v !== '';
const COUNT_MS = 5_000; // past this, the reply goes without its count
/** **What a resumed task goes on without**, asked once it has started from its checkpoint and only for a reply someone
 *  reads: the commits the branch it lands on has and its branch does not, and that `/merge` joins the two. Nothing
 *  where there are none, git cannot say in time, or the row keeps no landing. */
export const movedSince = async (repo: string, row: TaskRow | undefined, asked: { readonly from: 'checkpoint' | 'elsewhere'; readonly by?: 'briefy' | undefined }): Promise<string> => {
  const { id, branch, landsOn: onto } = row ?? { id: '' };
  if (asked.from !== 'checkpoint' || asked.by === 'briefy' || !filled(branch) || !filled(onto)) return '';
  const counted = await daemonGit(repo, ['rev-list', '--count', `refs/heads/${branch}..refs/heads/${onto}`], { timeout: COUNT_MS });
  const n = counted.ok ? Number(counted.value) : 0;
  return n > 0 ? ` · ${onto} has ${String(n)} commit${n === 1 ? '' : 's'} this branch does not; it goes on without them, and /merge ${id} joins the two` : '';
};

/** **What else a merge there brings** (task row 123): the work was cut from a commit; where the branch it now lands on
 *  lacks commits under that one, they land with it — said when you choose, never found out from the merge. */
const alongWith = async (repo: string, base: string | null, onto: string): Promise<string> => {
  const counted = base === null || base === '' ? null : await repoGit(repo, ['rev-list', '--count', `refs/heads/${onto}..${base}`]);
  const n = counted?.ok === true ? Number(counted.value.trim()) : 0;
  return n > 0 ? ` · it was cut where ${onto} has not been: ${String(n)} commit${n === 1 ? '' : 's'} ${onto} lacks will land with it` : '';
};

/** What a room's program is told with this prompt, kept as told — or nothing, where it was told it already. */
export const toldOf = (h: { told?: string | undefined } | undefined, row: TaskRow | undefined): string | undefined => {
  const words = untold(row, h?.told);
  if (h !== undefined && words !== undefined) h.told = words;
  return words;
};

/** A room that carries on another's work lands where that one does. */
export const carriedLanding = (from: TaskRow | undefined): { readonly landsOn?: string } => (from?.landsOn === null || from?.landsOn === undefined ? {} : { landsOn: from.landsOn });

/** `/into <task> [branch]`: with a branch, the work lands there; alone, where it lands now and how to change that. */
export const intoSaid = async (d: Titled, words: readonly string[]): Promise<Result<string, string>> => {
  const taskId = (words[0] ?? '').replace(/^#/u, '');
  if (taskId === '') return err('/into <task> <branch> — the branch a task lands on when you merge it');
  if ((words[1] ?? '') !== '') return landOn(d, taskId, words[1] ?? '');
  const row = taskIn(d.store, taskId);
  if (row === undefined) return err(`no planned work found for /into ${taskId}`);
  const landing = await landsOnOf(d.repo, row);
  return ok(`${titleOf(taskId, d.store) || 'planned work'} lands on ${landing === '' ? 'no branch yet' : landing} · /into ${taskId} <branch> lands it elsewhere`);
};

/** The branch work lands on, as a sentence names it: "your branch" where it is not known — a row filed before it was kept. */
export const landsWord = (landsOn: string | null | undefined): string => (landsOn === null || landsOn === undefined || landsOn === '' ? 'your branch' : landsOn);
