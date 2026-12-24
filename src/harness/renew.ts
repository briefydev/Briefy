// What an attach settles before the front is built: which repo this folder holds now, and what that means for
// the rows filed under its path.
//
// A path was the whole of a repo's identity. The owner deleted `~/Desktop/f_0` and made an empty folder there,
// and the folder inherited the old project's card, its done tasks and its conversation; a task typed into it then
// ran against a `.git` that was not there (2026-09-15). The mark (`repo_marks`, the `briefy.id` in the repo's
// own git config) is what tells one repo at a path from the next, and this is the one place it is read.
//
// Nothing here deletes. Rows that belong to a repo that is no longer at its path are **set aside** under
// `previousKey` — where `/repo` still lists them and `^Z` still brings them back — and a repo whose id turns up
// somewhere else takes its rows with it. The verdict is decided first, as a tag, and acted on in one switch, so
// the table of cases can be read in one place and tested one row at a time.
//
// `^Z` on a folder with no repo leaves one more thing: the set-aside's own mark, standing at its key over nothing.
// That is the **receipt** that the rows at the path are there by the person's word — without it the next attach
// read the mark `^Z` copied back as a repo the disk no longer carried, and set the rows aside a second time: at
// a re-open while still bare, and at the `git init` the first task is (R20 review of the lane, M1). The receipt
// is read by the two attaches that follow such an undo, and ends when either adopts the rows.
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { log } from '../core/log.js';
import { oneAtATime } from '../core/serialize.js';
import { asideFolder, asideLabel, basesPresent, headOf, previousKey, repoIdOf, rootsOf, type Renewed } from '../core/repo.js';
import type { Curator } from '../memory/curator.js';
import { refreshCard } from '../memory/scan.js';
import { repoKey } from '../core/same-path.js';
import { forRepo } from '../memory/store-repo.js';
import type { RepoMark, Store } from '../memory/store.js';
import { ensureRepoId } from '../workers/worktree.js';
import { heldCheckouts, sweepDangling } from './repo-holdings.js';

export type RenewDeps = {
  /** The whole store: marks and set-asides are read across repos. */
  readonly shared: Store;
  /** This attachment's view of it, for the card. */
  readonly store: Store;
  readonly curator: Curator;
  readonly bus: EventBus;
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
};

export type Renewal = {
  /** The `briefy.id` this attachment booted under; `''` for a folder with no repo, or one that could not be marked. */
  readonly mark: string;
};

/** Rows written before marks existed carry this as their id when they are set aside. */
const LEGACY = 'legacy';

type Verdict =
  | { readonly kind: 'same'; readonly id: string; readonly fillRoots: boolean }
  | { readonly kind: 'first' }
  | { readonly kind: 'arrived'; readonly id: string }
  | { readonly kind: 'reclone' }
  | { readonly kind: 'aside'; readonly oldId: string; readonly how: 'new' | 'legacy'; readonly then: string | null }
  | { readonly kind: 'kept'; readonly then: string | null; readonly receipt: string }
  | { readonly kind: 'moved'; readonly id: string; readonly from: RepoMark }
  | { readonly kind: 'back'; readonly id: string; readonly previous: string }
  | { readonly kind: 'unreadable' };

/** The newest moment anything under this path was touched: what the set-aside's label says it lasted until. */
const lastSeen = (store: Store, repo: string, fallback: number): number => {
  const rows = forRepo(store, repo).tasks();
  return rows.ok ? rows.value.reduce((at, r) => Math.max(at, r.updatedAt), 0) || fallback : fallback;
};

/** Where an id that is here already has rows: set aside under this very path (a folder put back from the
 *  Trash), or filed at a path that is no longer on disk (a folder moved). Anywhere else, the repo arrived from a
 *  place briefy still knows — a copy, a second checkout — and starts here with nothing. A mark at one of this
 *  id's own set-aside keys is not a place the repo was. */
const roomFor = (d: RenewDeps, repo: string, id: string): Verdict => {
  const previous = previousKey(repo, id);
  const setAside = d.shared.hasRows(previous);
  if (setAside.ok && setAside.value) return { kind: 'back', id, previous };
  const elsewhere = d.shared.marksById(id);
  const moved = elsewhere.ok ? elsewhere.value.find((m) => m.repo !== repo && asideFolder(m.repo, id) === null && !existsSync(m.repo)) : undefined;
  return moved === undefined ? { kind: 'arrived', id } : { kind: 'moved', id, from: moved };
};

/** Rows with no mark: the store's from before marks existed, or a store that was reset. They are this repo's
 *  only if the repo can still show a commit they were written about; a repo with no commits cannot, and a repo
 *  with notes but no task bases is given the benefit of the doubt (when in doubt, keep). */
const legacyVerdict = async (d: RenewDeps, repo: string, id: string | null): Promise<Verdict> => {
  const born = headOf(repo).born;
  const rows = forRepo(d.shared, repo).tasks();
  const bases = rows.ok ? rows.value.map((r) => r.base ?? '').filter((b) => b !== '') : [];
  const theirs = !born || (bases.length > 0 && !(await basesPresent(repo, bases)));
  if (theirs) return { kind: 'aside', oldId: LEGACY, how: 'legacy', then: id };
  return id === null ? { kind: 'first' } : { kind: 'arrived', id };
};

/** The half of the table where the path already carries a mark. */
const knownVerdict = async (repo: string, known: RepoMark, id: string | null): Promise<Verdict> => {
  if (id === known.id) return { kind: 'same', id, fillRoots: known.roots.length === 0 && headOf(repo).born };
  if (id !== null) return { kind: 'aside', oldId: known.id, how: 'new', then: id };
  const roots = await rootsOf(repo);
  return roots.some((r) => known.roots.includes(r)) ? { kind: 'reclone' } : { kind: 'aside', oldId: known.id, how: 'new', then: null };
};

/** Whether the rows at `repo` were brought back by `^Z` onto a folder with no repo: the set-aside's mark still
 *  stands at its key with nothing filed under it (see the header). */
const keptByHand = (d: RenewDeps, repo: string, id: string): boolean => {
  const key = previousKey(repo, id);
  const mark = d.shared.markOf(key);
  const rows = d.shared.hasRows(key);
  return mark.ok && mark.value !== null && rows.ok && !rows.value;
};

/** The table of cases, one row each (see the header). Rows kept by hand are whatever repo is here now — the one
 *  put back from the Trash, or the one the first task just made — and the mark is read no further. */
const verdictOf = async (d: RenewDeps, repo: string): Promise<Verdict> => {
  const known = d.shared.markOf(repo);
  const read = repoIdOf(repo);
  if (!known.ok || !read.ok) return { kind: 'unreadable' };
  if (known.value !== null && keptByHand(d, repo, known.value.id)) return { kind: 'kept', then: read.value, receipt: previousKey(repo, known.value.id) };
  if (known.value !== null) return knownVerdict(repo, known.value, read.value);
  const rows = d.shared.hasRows(repo);
  if (rows.ok && rows.value) return legacyVerdict(d, repo, read.value);
  return read.value === null ? { kind: 'first' } : roomFor(d, repo, read.value);
};

const minted = async (repo: string): Promise<string> => {
  const r = await ensureRepoId(repo);
  if (!r.ok) log(`${repo}: no id could be written into its git config — ${r.error.message}; attached without a mark`);
  return r.ok ? r.value : '';
};

/** The roots the history walk found, written onto the mark that is still there — and only that one. The walk runs
 *  behind the attach, and a move or a set-aside can drop the mark before it lands; writing regardless put a mark
 *  back at a path whose rows had just left it, and the next attach read that ghost as the same repo. */
const remembered = (d: RenewDeps, repo: string, id: string, roots: readonly string[]): void => {
  const still = d.shared.markOf(repo);
  if (roots.length > 0 && still.ok && still.value?.id === id) d.shared.setMark({ repo, id, roots }, Date.now());
};

/** Mint the id where there is none, and remember it beside the path. The history walk runs behind: the daemon's
 *  first attach must not wait on `rev-list --all` before the socket listens. */
const marked = async (d: RenewDeps, repo: string, id: string | null, roots: readonly string[] | null): Promise<string> => {
  const mark = id ?? (await minted(repo));
  if (mark === '') return '';
  d.shared.setMark({ repo, id: mark, roots: roots ?? [] }, Date.now());
  if (roots === null) {
    void rootsOf(repo).then((found) => {
      remembered(d, repo, mark, found);
    });
  }
  return mark;
};

const say = (d: Pick<RenewDeps, 'bus'>, e: Omit<Renewed, 'name'> & { readonly path: string; readonly previous: string }): void => {
  const name = basename(e.path) || e.path;
  d.bus.emit({ type: 'repo.renewed', path: e.path, previous: e.previous, name, label: e.label, tasks: e.tasks, facts: e.facts, how: e.how, ...(e.from === undefined ? {} : { from: e.from }) });
};

type Aside = { readonly repo: string; readonly oldId: string; readonly how: 'new' | 'legacy' | 'bare'; readonly now: number };

/** Every row under the path goes under its set-aside key, with a mark of its own so `/repo` can list it, and a
 *  full-auto confirmation the old repo earned, or a dial set for it at this machine, is not the new one's. Its checkouts are
 *  the attach's sweep to take (`settleMark`), and only the ones no row still points at, as the old repo may be alive one
 *  folder over. A bare folder's all stay: it may come back from the Trash with the `.git` they belong to. */
const setAside = async (d: RenewDeps, a: Aside): Promise<void> => {
  const previous = previousKey(a.repo, a.oldId);
  const label = asideLabel(a.repo, lastSeen(d.shared, a.repo, a.now));
  const old = d.shared.markOf(a.repo);
  const moved = d.shared.rekeyRepo(a.repo, previous, { eventsBefore: a.now });
  if (!moved.ok) {
    log(`${a.repo}: its rows could not be set aside — ${moved.error.message}; they are read as they are`);
    return;
  }
  d.shared.setMark({ repo: previous, id: a.oldId, roots: old.ok && old.value !== null ? old.value.roots : [] }, a.now);
  const c = d.config();
  if (c.fullAuto.includes(a.repo) || c.dialsHere[a.repo] !== undefined) await d.save({ fullAuto: c.fullAuto.filter((r) => r !== a.repo), dialsHere: Object.fromEntries(Object.entries(c.dialsHere).filter(([at]) => at !== a.repo)) });
  say(d, { path: a.repo, previous, label, tasks: moved.value.tasks, facts: moved.value.facts, how: a.how });
};

type Carry = { readonly repo: string; readonly from: string; readonly how: 'moved' | 'back'; readonly now: number };

/** Rows filed at `from` are this repo's, and come along; the mark at `from` goes with them. The folder they were
 *  filed about is the one they left (`moved`) or this very one (`back`: a set-aside is this path's own). */
const carried = (d: Pick<RenewDeps, 'shared' | 'bus'>, c: Carry): string => {
  const moved = d.shared.rekeyRepo(c.from, c.repo, { eventsBefore: c.now });
  if (!moved.ok) return `${c.from}: its rows could not follow the repo to ${c.repo} — ${moved.error.message}`;
  const folder = c.how === 'back' ? c.repo : c.from;
  say(d, { path: c.repo, previous: c.from, label: asideLabel(folder, c.now), tasks: moved.value.tasks, facts: moved.value.facts, how: c.how, from: basename(folder) });
  return c.how === 'moved' ? `moved here from ${c.from} — its rows came along` : 'back where its rows were set aside — they are back too';
};

type Acted = { readonly mark: string; readonly what: string };

/** The repo that was here last time is here now; a mark made while it was unborn learns its roots. */
const unchanged = (d: RenewDeps, repo: string, v: Extract<Verdict, { kind: 'same' }>): Acted => {
  if (v.fillRoots) {
    void rootsOf(repo).then((roots) => {
      remembered(d, repo, v.id, roots);
    });
  }
  return { mark: v.id, what: 'same repo' };
};

/** A different repo at a known path: the old rows are set aside, and the one here is marked. */
const replaced = async (d: RenewDeps, repo: string, v: Extract<Verdict, { kind: 'aside' }>, now: number): Promise<Acted> => {
  await setAside(d, { repo, oldId: v.oldId, how: v.how, now });
  return { mark: await marked(d, repo, v.then, null), what: v.how === 'legacy' ? 'rebuilt since its rows were written — they are set aside' : 'a different repo at a known path — the old rows are set aside' };
};

/** Rows `^Z` kept for this folder are whatever repo is here now: the receipt ends, and the repo is marked. */
const adopted = async (d: RenewDeps, repo: string, v: Extract<Verdict, { kind: 'kept' }>): Promise<Acted> => {
  const ended = d.shared.dropMark(v.receipt);
  if (!ended.ok) log(`${v.receipt}: the set-aside's mark could not be dropped — ${ended.error.message}`);
  return { mark: await marked(d, repo, v.then, null), what: 'its rows were kept for this folder by ^Z — marked as its own' };
};

/** The verdict acted on: what moves and what is minted, and what the log line says of it. */
const acted = async (d: RenewDeps, repo: string, v: Verdict, now: number): Promise<Acted> => {
  switch (v.kind) {
    case 'unreadable':
      return { mark: '', what: 'its git config could not be read — attached as it is' };
    case 'same':
      return unchanged(d, repo, v);
    case 'first':
      return { mark: await marked(d, repo, null, null), what: 'first seen, marked' };
    case 'arrived':
      return { mark: await marked(d, repo, v.id, null), what: 'known id at a new path, marked' };
    case 'reclone':
      return { mark: await marked(d, repo, null, null), what: 'a fresh clone of the repo that was here — its rows are kept' };
    case 'moved': {
      const what = carried(d, { repo, from: v.from.repo, how: 'moved', now });
      return { mark: await marked(d, repo, v.id, v.from.roots), what };
    }
    case 'back': {
      const what = carried(d, { repo, from: v.previous, how: 'back', now });
      return { mark: await marked(d, repo, v.id, null), what };
    }
    case 'aside':
      return replaced(d, repo, v, now);
    case 'kept':
      return adopted(d, repo, v);
  }
};

/** One line in the daemon's log per attach, naming the whole chain: the next "the sidebar is messed" is a grep.
 *  The sweep runs once the verdict has acted, so a repo put back from the Trash (`back`) is read with its `.git`
 *  where its checkouts point, and before the pool boots into the same directory. */
const settleMark = async (d: RenewDeps, repo: string, now: number): Promise<string> => {
  const done = await acted(d, repo, await verdictOf(d, repo), now);
  const swept = await sweepDangling(repo, heldCheckouts(d.shared));
  log(`attach ${repo} · id ${done.mark === '' ? 'none' : done.mark} · ${done.what}${swept === 0 ? '' : ` · ${String(swept)} stale checkouts swept`}`);
  return done.mark;
};

/** A folder with no repo whose path once held one: what was here is set aside now, at the open, not at the first
 *  task — otherwise the old conversation replays into the empty folder and the first task moves the person's own
 *  words along with it (red-team B5). The transcript alone is not a reason: a folder that was never a repo has a
 *  chat of its own stamped with its path. */
const bareFolder = async (d: RenewDeps, folder: string, now: number): Promise<void> => {
  const rows = d.shared.hasRows(folder);
  if (!rows.ok || !rows.value) return;
  const old = d.shared.markOf(folder);
  const oldId = old.ok && old.value !== null ? old.value.id : LEGACY;
  // Rows `^Z` brought back are here by the person's word; a re-open while still bare is no reason to move them.
  if (keptByHand(d, folder, oldId)) return;
  await setAside(d, { repo: folder, oldId, how: 'bare', now });
};

/** Settle what this folder holds, then sweep and scan — all before the front compiles its card, or the card is
 *  compiled from rows that are about to move. The scan is awaited too: fire-and-forget it never reached the
 *  session it was meant for, since a front's prefix is compiled once. `scan` is off for evals and tests, which
 *  scan on request so their briefs stay byte-identical.
 *
 *  A bare folder is asked about under the store's own spelling (`repoKey`), never the shell's: `cwd` is what the
 *  client typed — `/private/tmp/x` for the `/tmp/x` every row is keyed on (§23.4) — and `hasRows` is an exact
 *  match, so the old rows stayed on the empty folder and the first task carried the person's own chat off with
 *  them (R20 review, M2). `repo` already arrives keyed, by `attachRepo`. */
export const renewRepo = async (d: RenewDeps, o: { readonly cwd: string; readonly repo: string; readonly scan: boolean }): Promise<Renewal> => {
  const now = Date.now();
  const mark = o.repo === '' ? await bareFolder(d, repoKey(o.cwd), now).then(() => '') : await settleMark(d, o.repo, now);
  d.curator.sweep(now);
  if (o.scan && o.repo !== '') {
    await refreshCard({ store: d.store, curator: d.curator }, o.repo, o.repo); // The repo's top: `cwd` may be a folder below it.
    followLandings(d, o.repo);
  }
  return { mark };
};

/** What changes the files the card is read from, by Briefy's own hand: a merge it lands in the checkout, or one taken back. */
const LANDINGS: ReadonlySet<string> = new Set(['task.merged', 'goal.merged', 'task.reverted']);
/** The one listener each repo's card is read again by: an attachment booted again replaces its own. */
const following = new Map<string, () => void>();
/** **The card follows the checkout** (the third walk, 2026-11-28: after a merge converted the project to TypeScript,
 *  `/memory` still said "files by type: js 3, md 1, json 1", "npm scripts: test=`node --test`" with a typecheck script
 *  added, and "README says: … No dependencies"). It was scanned once, at attach, and nothing read it again. Every landing
 *  Briefy makes or takes back now runs the same scan (`refreshCard`), one at a time for the repo, which replaces only
 *  the facts the files no longer say: read from the repo's own files by software, never a worker's words (decision 26). */
const followLandings = (d: Pick<RenewDeps, 'store' | 'curator' | 'bus'>, repo: string): void => {
  following.get(repo)?.();
  following.set(repo, d.bus.subscribe((e) => {
    if (!LANDINGS.has(e.type)) return;
    void oneAtATime(`card:${repo}`, () => refreshCard({ store: d.store, curator: d.curator }, repo, repo)).catch((error: unknown) => {
      log(`the project card was not read again after ${e.type}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }));
};

/** `^Z` after a set-aside: the rows come back to this folder, and the mark with them. On a folder with no git
 *  config to read — no repo here — the set-aside's mark is left standing at its key as the receipt (see the
 *  header); a path that has a repo keeps the mark that repo minted, and needs none. The disk is asked, not the
 *  store: the mark a bare set-aside dropped can be back at the path already, re-written by the root walk the
 *  first attach left running behind it. */
export const renewUndo = (d: Pick<RenewDeps, 'shared' | 'bus'>, o: { readonly path: string; readonly previous: string }): string => {
  const now = Date.now();
  const aside = d.shared.markOf(o.previous);
  const said = carried(d, { repo: o.path, from: o.previous, how: 'back', now });
  const name = basename(o.path) || o.path;
  if (said.startsWith(o.previous)) return `could not bring them back — ${said}`;
  if (!repoIdOf(o.path).ok && aside.ok && aside.value !== null) d.shared.setMark({ repo: o.previous, id: aside.value.id, roots: aside.value.roots }, now);
  return `kept the old ${name}'s tasks and notes for this folder`;
};
