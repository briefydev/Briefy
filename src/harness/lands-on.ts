// **Where work lands, said one way everywhere** (task row 123; the owner, 2026-10-10, over Codex room #162: "if i merge
// here which branch will it get merged to ? and from which branch and whats its own branch ?" → "isnt it sounding
// confusing ?"). A merge landed on whatever branch your checkout stood on at that moment, so the answer moved with every
// `git switch`, no screen said it, and your rule was read with no repo — one project's `always merge into dev` steered
// every repo. Now the branch work lands on is kept with it when it opens: your rule's for this repo, else the branch your
// checkout is on. It never follows your checkout after that; you change it (`/into`). The merge, the pull request's base,
// "landed outside Briefy", an undo and every screen read it here.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { preferencesFor } from '../memory/preferences.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { asksForPr } from '../core/words.js';
import { titleOf } from '../ui/work-title.js';
import { writeBranchFile } from '../workers/own-files.js';
import { checkoutBranch, git as repoGit } from './landed.js';
import { originPlace } from './pr-publication-remote.js';

/** Your rule's branch for this repo (`always merge into dev`, task row 93): its own rule first, then one held everywhere —
 *  never another project's. Null where none names one. */
export const ruleInto = (store: Pick<Store, 'byKind'>, repo: string): string | null => preferencesFor(store, repo).into?.value ?? null;

/** Where work that opens now lands: your rule's branch, else the one your checkout is on — '' on none. */
export const landingNow = async (store: Pick<Store, 'byKind'>, repo: string): Promise<string> => ruleInto(store, repo) ?? (await checkoutBranch(repo));

/** Where this work lands: the branch kept with it — or, for a goal and a row filed before it was kept, where work
 *  lands now. */
const landsOnOf = async (store: Pick<Store, 'byKind'>, repo: string, row: { readonly landsOn?: string | null }): Promise<string> => row.landsOn ?? (await landingNow(store, repo));

/** The branch a merge lands on, checked before anything is asked: one this repo has. `fix`: the way to name another. */
export const landingOf = async (o: { readonly store: Pick<Store, 'byKind' | 'task' | 'tasks' | 'goal'>; readonly repo: string }, row: { readonly id: string; readonly kind: 'task' | 'goal'; readonly landsOn?: string | null }): Promise<Result<string, string>> => {
  const landing = await landsOnOf(o.store, o.repo, row);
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
type Titled = Says & { readonly store: Pick<Store, 'tasks' | 'goal'> };

/** Work that lands on a branch of its own: not a goal's task, which lands with its goal, nor a review, which lands nothing. */
const landsAlone = (row: TaskRow): boolean => row.goalId === null && row.mode !== 'review';

/** **The work's landing said**: kept on its row the first time — your rule's, else your checkout's branch, and never again
 *  on its own — written where its room's CLI reads it, and told to every client. `at`: its checkout and its branch now. */
export const sayLanding = async (d: Says, taskId: string, at: { readonly path: string; readonly branch: string }): Promise<void> => {
  const row = taskIn(d.store, taskId);
  if (row === undefined || !landsAlone(row) || at.branch === '') return;
  const landsOn = row.landsOn ?? (await landingNow(d.store, d.repo));
  if (row.landsOn === null) d.store.updateTask(taskId, { landsOn });
  if (row.room !== '' && at.path !== '') await writeBranchFile(at.path, { branch: at.branch, landsOn });
  const origin = await repoGit(d.repo, ['remote', 'get-url', '--push', 'origin']);
  const publishes = origin.ok ? { publishes: originPlace(origin.value.trim()) === 'github' ? 'pr' as const : 'push' as const } : {};
  d.bus.emit({ type: 'task.landing', taskId, branch: at.branch, landsOn, ...publishes });
};

/** Where origin is, in the words a done line says it. */
const ORIGIN_WORDS: Readonly<Record<'folder' | 'host', string>> = { folder: 'a folder on this computer', host: 'a non-GitHub host' };
/** A worker's words that speak of a pull request, read only to know whether Briefy must say its own word on one. */
const SPEAKS_PR = /\bPR\b|pull request|\bgh\b/iu;

/** The branches on origin whose tip is `head`, by a read of origin's refs: [] where it holds none or cannot be read. */
const onOrigin = async (repo: string, head: string): Promise<readonly string[]> => {
  const refs = await repoGit(repo, ['ls-remote', '--heads', 'origin']);
  if (!refs.ok || head === '') return [];
  return refs.value.split('\n').flatMap((line) => {
    const [sha = '', ref = ''] = line.trim().split(/\s+/u);
    return sha === head && ref.startsWith('refs/heads/') ? [ref.slice('refs/heads/'.length)] : [];
  });
};

/** **Briefy's own word on the pull request, as the work finishes** (the third 17-job matrix, 2026-11-30): origin was a bare
 *  repo on this disk, the worker's `gh` failed in its jail, and the done line relayed "PR not opened (gh blocked in jail)
 *  … open the PR from it on the host" — no PR can open there from anywhere — then offered "Push the branch of #1 to
 *  origin?" over a head origin/json-flag already held. Where origin is no GitHub, origin's refs are read: `pushed` names
 *  the branch already holding the head, and where the request or the worker spoke of a pull request, `published` says
 *  why there is none and where the branch is, whatever the worker said. On GitHub nothing is said here: `/pr` opens it. */
/** Where origin is when it is no GitHub, or null where it is GitHub or there is none. */
const notGithub = async (repo: string): Promise<'folder' | 'host' | null> => {
  const origin = await repoGit(repo, ['remote', 'get-url', '--push', 'origin']);
  if (!origin.ok) return null;
  const place = originPlace(origin.value.trim());
  return place === 'github' ? null : place;
};
/** Briefy's line on the pull request: why none opens, and where the branch is. */
const publishedLine = (taskId: string, place: 'folder' | 'host', pushed: string | undefined): string =>
  `no pull request: origin is ${ORIGIN_WORDS[place]}; ${pushed === undefined ? `the branch is not on origin — /pr ${taskId} pushes it` : `the branch is pushed to origin/${pushed}`}`;
/** The work's branch and landing, where it lands alone on a branch of its own; null otherwise. */
const ownLanding = (store: Says['store'], taskId: string): { readonly branch: string; readonly landsOn: string } | null => {
  const row = taskIn(store, taskId);
  return row === undefined || !landsAlone(row) || row.branch === null || row.branch === '' ? null : { branch: row.branch, landsOn: row.landsOn ?? '' };
};
export const sayPublished = async (d: Says, taskId: string, at: { readonly head: string; readonly request: string; readonly said: string }): Promise<void> => {
  const own = ownLanding(d.store, taskId);
  const place = own === null ? null : await notGithub(d.repo);
  if (own === null || place === null) return;
  const pushed = (await onOrigin(d.repo, at.head))[0];
  const spoken = asksForPr(at.request) || SPEAKS_PR.test(at.said);
  if (pushed === undefined && !spoken) return;
  d.bus.emit({ type: 'task.landing', taskId, ...own, publishes: 'push', ...(pushed === undefined ? {} : { pushed }), ...(spoken ? { published: publishedLine(taskId, place, pushed) } : {}) });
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
  d.store.updateTask(taskId, { landsOn: want });
  await sayLanding(d, taskId, { path: row.worktree ?? '', branch: row.branch ?? '' });
  const was = row.landsOn === null || row.landsOn === want ? '' : ` — it was ${row.landsOn === '' ? 'none' : row.landsOn}`;
  return ok(`${titleOf(taskId, d.store) || 'planned work'} lands on ${want} now${was}${await alongWith(d.repo, row.base, want)}`);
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
  const landing = await landsOnOf(d.store, d.repo, row);
  return ok(`${titleOf(taskId, d.store) || 'planned work'} lands on ${landing === '' ? 'no branch yet' : landing} · /into ${taskId} <branch> lands it elsewhere`);
};

/** The branch work lands on, as a sentence names it: "your branch" where it is not known — a row filed before it was kept. */
export const landsWord = (landsOn: string | null | undefined): string => (landsOn === null || landsOn === undefined || landsOn === '' ? 'your branch' : landsOn);
