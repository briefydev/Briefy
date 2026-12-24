// What the daemon says about **every** repo it knows, rather than about the one an attachment holds: the rows
// `repos.list` answers with, and the ones it deliberately does not.
//
// It lives apart from `repos.ts` because `repos.ts` is the attachment map and imports `boot.ts`, and the front
// that answers `/repo` is built inside `boot.ts` — one file for the live attachments, one for the rows read off
// the store and the config, and no cycle between them.
//
// **A folder that is gone is not a row** (§P4). From the second pass until now it was one, labelled `missing`:
// the owner watched three of them stack up in the sidebar and clicked one, which is the one thing a row promises
// you can do, and got an errno back. A row is a place you can go. What is gone has not been lost — `goneSummary`
// is where it is, `/repo` lists it, and `/repo forget` is how it stops being anywhere.
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { asideFolder, asideLabel, commonDirOf, headOf, underHome } from '../core/repo.js';
import { pathId, repoKey, sameKey } from '../core/same-path.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { columnOf, type BoardColumn } from '../core/board.js';
import type { Store } from '../memory/store.js';
import type { Config } from '../core/config.js';
import { heldCheckouts, type Held } from './repo-holdings.js';
import { chatStart } from './chat-start.js';
import { remotesRead } from './checkout-now.js';

/** One repo's crew at a glance: how many tasks sit in each column (a card that is up counts under the state it
 *  interrupted — the asker does not know tasks), and whether a client is attached to it now. */
type Git = 'repo' | 'unborn' | 'none';
export type RepoSummary = { readonly repo: string; readonly name: string; readonly attached: boolean; readonly tasks: number; readonly counts: Readonly<Record<BoardColumn, number>>; /** The branch its checkout is on — the rail's second line for a repo (31.2). */ readonly branch: string; /** The folder it sits in, home-shortened: what the second line adds when two repos share a name (§P4). */ readonly parent: string; /** What git makes of the folder (§4b), so the second line can say which of the three it is. */ readonly git: Git; /** Whether it has a remote named origin (`withOrigin`). */ readonly origin?: boolean };

/** A repo whose folder is no longer on disk: what `/repo` lists under its own heading. */
/** What a set-aside still holds and when (`renew.ts`): its rows were the earlier project at this path. */
type Aside = { readonly label: string; readonly replaced: number; readonly facts: number };
export type GoneRepo = { readonly repo: string; readonly name: string; readonly parent: string; readonly tasks: number; /** Set when the key is a set-aside rather than a folder that is gone. */ readonly aside: Aside | null };

/** The same row for **every** repo the daemon knows, on disk or not — what leaving a project names (E7), since
 *  whether the folder is still there decides nothing about whether you want the row. `live` is the tasks that
 *  still hold a worker: running, verifying, or stopped at a card of yours — none where the folder is gone and nothing
 *  is attached to it, or a deleted folder's kept rows (`gone-away.ts`) could be neither stopped nor archived. */
export type KnownRepo = GoneRepo & { readonly gone: boolean; readonly live: number };

/** What the daemon answers about repos other than the one you are in (§P4). `FrontOptions.store` is scoped to a
 *  single repo, so `/repo` cannot reach the rest through it. */
export type Elsewhere = {
  readonly gone: () => Result<readonly GoneRepo[], string>;
  readonly known: () => Result<readonly KnownRepo[], string>;
  /** The row leaves and the path joins `archived`. **No path on disk is opened, moved or removed** — giving a
   *  repo's worktrees back is the caller's own second step (`repo-holdings.ts`), never this one's. */
  readonly archive: (repo: string) => Promise<void>;
  /** `^Z`, `/repo add`, the picker: the row comes back exactly as it was. Archiving wrote two fields of one
   *  file, so putting it back is writing those two fields the other way round — there is nothing else to restore.
   *  Whether the row was out at all: `^Z` brings a chat back only with a row that really left (task row 104). */
  readonly restore: (repo: string) => Promise<boolean>;
  /** Every attach remembers the repo (17.1) — appended to `repos`, most recent last, so a restart still lists it
   *  and `/repo <name>` still finds it. **Passive**: a repo you archived stays archived through a boot, a
   *  reconnect and a click on its old row; only `restore` un-archives. It used to un-archive on every attach, and
   *  `briefy` started in the folder — the same attach a freshen reconnect makes — brought the row straight back
   *  (the owner, 2026-09-15). Nothing is written where nothing would change: this runs on every attach. */
  readonly remember: (repo: string) => Promise<void>;
  /** **The folders the user has chatted in, newest first** (task row 99), still on disk and not archived. A folder with
   *  no git is never remembered (`remember` keeps repos), and it is where notes like a growth plan live: the owner's
   *  `cv` was in the sidebar and in no list the chat could read. */
  readonly chatted: () => readonly string[];
  /** Every checkout a row still points at, in any repo: what `/repo remove` reads the unsaved work of. */
  readonly held: () => readonly Held[];
  /** Where a folder's conversation starts now (task row 104): what leaving writes into `repo.left`, for `^Z`. */
  readonly chatFrom: (repo: string) => number;
};

/** The shared store and the live config, which is everything these answers are made of. `home` is only ever
 *  passed by a test, so `~/Desktop` in an expectation is a string and not the machine the test happens to run on. */
export type ElsewhereDeps = { readonly store: Store; readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void>; readonly home?: string; /** The folders attached right now (`Shared.attached`): a bare folder is a sidebar row only while it is attached, and is in no config list (§4b). */ readonly attached?: () => readonly string[] };

const knownOf = (d: ElsewhereDeps): Known => ({ known: d.config().repos, archived: d.config().archived, attached: d.attached?.() ?? [] });

/** Leaving is two fields of one file and nothing else: the config entry goes, and the path joins `archived` so a
 *  task row naming it cannot make the row again. Every task ever run stays exactly where it is. */
/** A list less one place, however that place was spelled: `/repo remove ~/x/` and the row's own `~/x` are one. */
const without = (list: readonly string[], repo: string): string[] => list.filter((r) => !sameKey(r, repo));

export const createElsewhere = (d: ElsewhereDeps): Elsewhere => ({
  gone: () => goneSummary(d.store, knownOf(d), d.home ?? homedir()),
  known: () => knownSummary(d.store, knownOf(d), d.home ?? homedir()),
  archive: (left) => d.save({ repos: without(d.config().repos, left), archived: [...without(d.config().archived, left), left] }),
  restore: async (back) => {
    const out = d.config().archived.some((a) => sameKey(a, back));
    await d.save({ repos: [...without(d.config().repos, back), back], archived: without(d.config().archived, back) });
    return out;
  },
  remember: (repo) => {
    const c = d.config();
    if (repo === '' || c.archived.some((a) => sameKey(a, repo)) || c.repos.at(-1) === repo) return Promise.resolve();
    return d.save({ repos: [...without(c.repos, repo), repo] });
  },
  held: () => heldCheckouts(d.store),
  chatted: () => chattedIn(d),
  chatFrom: (repo) => chatStart(d.store, repoKey(repo)),
});

/** How many of the newest chat lines the folders are read off: weeks of use, in one bounded read. */
const CHATTED_TURNS = 400;

const chattedIn = (d: ElsewhereDeps): readonly string[] => {
  const read = d.store.recent(['turn.started'], CHATTED_TURNS);
  if (!read.ok) return [];
  const { archived } = d.config();
  const folders: string[] = [];
  for (const e of [...read.value].reverse()) {
    const folder = e.type === 'turn.started' && e.kind === 'chat' ? (e.repo ?? '') : '';
    if (folder !== '' && !folders.some((f) => sameKey(f, folder)) && !archived.some((a) => sameKey(a, folder))) folders.push(folder);
  }
  return folders.filter((f) => existsSync(f));
};

/** Which of the three a folder is, from two file reads and a `statSync` — no spawn, because this runs once a
 *  row every time the board moves. Only ever asked about a folder that is there; a folder that is not is not a
 *  row at all, which is why there is no fourth word here. */
const gitOf = (folder: string): { readonly git: Git; readonly branch: string } => {
  if (!existsSync(join(folder, '.git'))) return { git: 'none', branch: '' };
  const head = headOf(folder);
  return { git: head.born ? 'repo' : 'unborn', branch: head.branch };
};

const zero = (): Record<BoardColumn, number> => ({ inbox: 0, running: 0, 'needs you': 0, ready: 0, done: 0, failed: 0 });

/** What the daemon knows about repos however the answer is sliced: the ones it remembers from a past boot
 *  (17.1), the ones that have left the sidebar (§P4, E7), and the folders attached right now.
 *
 *  `attached` is read live (`Shared.attached`), since the attachments are built after the daemon's own boot and
 *  the front that answers `/repo` is built inside one of them. Leaving it out lost a row: an attached git repo is
 *  remembered in the config by the call that attached it, but a bare folder never is — the owner's `cv` was in
 *  the sidebar and `/repo remove` answered "no repo named" about it (2026-10-08). */
export type Known = { readonly known: readonly string[]; readonly archived: readonly string[]; readonly attached?: readonly string[] };

/** Every repo this daemon knows, with its columns counted — less the ones `/repo forget` dropped. Whether the
 *  folder is still on disk is **not** asked here: the two callers want opposite halves of that answer, and the
 *  counting has one owner (R7).
 *
 *  Dropping the config entry alone never sufficed. A task row names the repo it ran in for ever, and this loop
 *  makes a repo out of any name it finds — so a folder deleted three weeks ago came back as a row on the next
 *  `repos.list` whatever the config said. `archived` is what makes leaving stick. */
type Counted = { readonly repo: string; readonly counts: Record<BoardColumn, number>; /** The newest moment a task under this key was touched — what a set-aside's label says it lasted until. */ until: number };

/** Keyed by `pathId`, so `/path/` and `/path`, `/tmp/x` and `/private/tmp/x` are one row; the spelling kept is the
 *  first seen, and the live attachments are seeded first so a row wears the spelling its own client attached
 *  under. Case twins are not folded here: the reconcile at boot spells them alike on disk, and a client has no
 *  disk to ask (`same-path.ts`). */
const countsFor = (store: Store, o: Known): Result<ReadonlyMap<string, Counted>, string> => {
  const rows = store.taskCounts();
  if (!rows.ok) return err(rows.error.message);
  const dropped = new Set(o.archived.map(pathId));
  const seeds = [...(o.attached ?? []), ...o.known].filter((r) => r !== '' && !dropped.has(pathId(r)));
  const byRepo = new Map<string, Counted>();
  const at = (repo: string): Counted => {
    const found = byRepo.get(pathId(repo)) ?? { repo, counts: zero(), until: 0 };
    byRepo.set(pathId(repo), found);
    return found;
  };
  for (const seed of seeds) at(seed);
  for (const row of rows.value) {
    if (row.repo === '' || dropped.has(pathId(row.repo))) continue;
    const counted = at(row.repo);
    counted.counts[columnOf(row.state, { waiting: false, review: row.review })] += row.n;
    counted.until = Math.max(counted.until, row.until);
  }
  return ok(byRepo);
};

const totalOf = (counts: Readonly<Record<BoardColumn, number>>): number => Object.values(counts).reduce((n, c) => n + c, 0);

/** The two answers are one question asked twice: count every repo the daemon knows, split on whether its folder
 *  is still there, and let each side make its own row out of its half. One owner of the counting **and** of the
 *  split (R7) — two copies of `existsSync` here is exactly how the sidebar and `/repo` would come to disagree
 *  about which repos are gone. */
const rowsFor = <T>(store: Store, o: Known, where: 'on disk' | 'gone' | 'either', row: (c: Counted) => T): Result<readonly T[], string> => {
  const counted = countsFor(store, o);
  if (!counted.ok) return err(counted.error);
  const half = (repo: string): boolean => where === 'either' || existsSync(repo) === (where === 'on disk');
  return ok([...counted.value.values()].filter((c) => half(c.repo)).map(row));
};

/** A set-aside (`previousKey`): the rows of the earlier project at a path, filed under a key no folder can have —
 *  the path with the tail of its own mark's id. It wears the project's name and when it lasted until, never the
 *  key (Part G). A key with an `@` in it that is not that is a folder (`~/code/@acme/tools`), and answers `null`. */
const asideOf = (store: Store, c: Counted): { readonly folder: string; readonly aside: Aside } | null => {
  const mark = store.markOf(c.repo);
  if (!mark.ok || mark.value === null) return null;
  const folder = asideFolder(c.repo, mark.value.id);
  if (folder === null) return null;
  const facts = store.factsUnder(c.repo);
  return { folder, aside: { label: asideLabel(folder, c.until || mark.value.at), replaced: mark.value.at, facts: facts.ok ? facts.value : 0 } };
};

/** The fields every one of these rows carries, whichever half it belongs to (R7). */
const named = (store: Store, c: Counted, home: string): GoneRepo => {
  const aside = asideOf(store, c);
  const folder = aside?.folder ?? c.repo;
  return { repo: c.repo, name: basename(folder) || c.repo, parent: underHome(dirname(folder), home), tasks: totalOf(c.counts), aside: aside?.aside ?? null };
};

const byName = (a: GoneRepo, b: GoneRepo): number => a.name.localeCompare(b.name) || a.repo.localeCompare(b.repo);

/** Every repo this daemon knows **whose folder is still there** — `repos.list` (§0e 13.8), and every row the
 *  sidebar draws. Needs-you first (17.1: the rail lists repos by what waits on the developer), then the name.
 *
 *  **Never attached-first.** Attaching is what a click on a row does, so sorting the attached repo to the top
 *  moved the row you had just clicked out from under the pointer — pick the third repo and it jumps to the
 *  first (the owner, 2026-09-17: "it changes its place in the column"). The focused ground already says where
 *  you are; the order stays put. */
export const reposSummary = (store: Store, o: Known, home: string = homedir()): Result<readonly RepoSummary[], string> => {
  const attached = new Set((o.attached ?? []).map(pathId));
  const rows = rowsFor(store, o, 'on disk', (c): RepoSummary => ({ repo: c.repo, name: basename(c.repo) || c.repo, attached: attached.has(pathId(c.repo)), tasks: totalOf(c.counts), counts: c.counts, parent: underHome(dirname(c.repo), home), ...gitOf(c.repo) }));
  return rows.ok ? ok([...rows.value].sort((a, b) => b.counts['needs you'] - a.counts['needs you'] || a.name.localeCompare(b.name))) : rows;
};

/** Whether each attached repo has an origin, as git last said, and the config file it said it of. The rows are asked for
 *  often and a remote is written in that file: git runs again only once the file is another one. */
const origins = new Map<string, { readonly config: string; readonly origin: boolean }>();
const originOf = async (repo: string): Promise<{ readonly origin?: boolean }> => {
  const store = commonDirOf(repo);
  const file = store.ok ? await tryCatch(() => stat(join(store.value, 'config'))) : store;
  if (!file.ok) return {};
  const config = [file.value.ino, file.value.size, file.value.mtimeMs].join(':'), held = origins.get(repo);
  if (held?.config === config) return { origin: held.origin };
  // A read that failed says nothing and is not kept, so the next one asks again.
  const read = await remotesRead(repo);
  if (!read.ok) return {};
  const origin = read.value.includes('origin');
  origins.set(repo, { config, origin });
  return { origin };
};
/** The rows as `repos.list` answers them: an attached repo, the only kind whose board is open, also says whether it has
 *  an origin a pull request could go to. */
export const withOrigin = async (rows: Result<readonly RepoSummary[], string>): Promise<Result<readonly RepoSummary[], string>> =>
  rows.ok ? ok(await Promise.all(rows.value.map(async (r) => (r.attached ? { ...r, ...(await originOf(r.repo)) } : r)))) : rows;

/** The other half: the repos whose folder is no longer on disk, with what they still hold. `/repo` lists them
 *  under their own heading, so the history stays reachable while the sidebar stays a list of places (§P4). */
export const goneSummary = (store: Store, o: Known, home: string = homedir()): Result<readonly GoneRepo[], string> => {
  const rows = rowsFor(store, o, 'gone', (c): GoneRepo => named(store, c, home));
  return rows.ok ? ok([...rows.value].sort(byName)) : rows;
};

/** Both halves at once, with the two facts leaving a project turns on: whether the folder is still there, and
 *  whether a worker is still in it. `/repo archive` and `/repo remove` read this, because a project you want out
 *  of the sidebar is a project you want out of the sidebar whether or not its folder survived (E7). */
export const knownSummary = (store: Store, o: Known, home: string = homedir()): Result<readonly KnownRepo[], string> => {
  const attached = new Set((o.attached ?? []).map(pathId));
  const rows = rowsFor(store, o, 'either', (c): KnownRepo => {
    const gone = !existsSync(c.repo);
    return { ...named(store, c, home), gone, live: gone && !attached.has(pathId(c.repo)) ? 0 : c.counts.running + c.counts['needs you'] };
  });
  return rows.ok ? ok([...rows.value].sort(byName)) : rows;
};
