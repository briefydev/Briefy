// One daemon, every repo (A8, pain 5 — one inbox): a client says where it is, and that repo is attached once,
// however many clients ask. Everything a repo owns — its front, its pool, its worktrees, its card — lives in its
// attachment; the store, the bus and the card that asks you a question are shared by all of them.
import { basename } from 'node:path';
import { attachRepo, type Booted, type BootOptions, type Shared } from './boot.js';
import type { Offer, Prepare } from './offer-init.js';
import { goneFromDisk, repoIdOf, repoRoot } from '../core/repo.js';
import { folderKey, insidePath, repoKey, sameKey } from '../core/same-path.js';
import { err, ok, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import { reposSummary, type RepoSummary } from './repo-rows.js';
import { idleRepos, type IdleOptions, type IdleRepos, type RepoHolds, type Wake } from './idle.js';
import { workMoved } from './awake.js';
import { dueWithin, schedulesKept } from './every.js';
import { forRepo } from '../memory/store-repo.js';
import { watchCpu } from './cpu-budget.js';
import { laterRunning } from './front-actions.js';
import { retireBareAttachment } from './work-owner.js';
import { closeInOrder } from './booted.js';

export type Repos = {
  /** Attach the repo a client is in (by its git toplevel); the same repo attaches once, concurrent asks included.
   *  `adopt` is the explicit act — `/repo add`, the picker — that brings an archived row back (`core/rpc.ts`). */
  /** `reread`: the router reading a bare folder again around a call (`serve.ts`), which tries a failed growth again only
   *  after its wait — an attach of a client's own asks at once. */
  readonly attach: (cwd: string, a?: { readonly adopt?: boolean; readonly reread?: boolean }) => Promise<Result<Booted, string>>;
  /** Whether the folder — or the repo it is inside — is one the developer archived: what the attach note reads. */
  readonly archived: (path: string) => boolean;
  /** An attachment by repo path, or the one the daemon started in when the name is empty or unknown. */
  readonly of: (repo: string) => Booted | null;
  /** The successor of an attachment being replaced right now — dropped as stale, the next one not yet booted —
   *  or `null` when nothing at this folder is in that window. `''` is the daemon's own folder, as for `of`. */
  readonly rebooting: (folder: string) => Promise<Result<Booted, string>> | null;
  /** Lines on a clock due within `afterMs` in folders that can run them now: attached, or released here and to be woken. */
  readonly scheduled: (afterMs: number) => Promise<number>;
  readonly all: () => readonly Booted[]; /** The folders whose attachment is on its way in or out now, each with its end: `all` names none of them. */ readonly moving: () => readonly { readonly at: string; readonly ends: Promise<unknown> }[];
  /** Stop a folder's attachment and forget it for good — the dry run's repo when it ends (task row 54): no call naming
   *  it boots it again, only an explicit attach. Nothing at that folder is a no-op. */
  readonly release: (folder: string) => Promise<void>;
  /** Every repo the daemon knows whose folder is still there — `repos.list`, and every row the sidebar draws (§P4). */
  readonly rows: () => Result<readonly RepoSummary[], string>;
  /** The offer to make a folder a repo, for the callers that meet one before it has an attachment (§27.1 1.33). */
  readonly offer: Offer;
  /** What a pick does before the attach (§4b): refuse a place no project lives, and otherwise say what joining
   *  the room means — an empty folder included, since row 12 left the git question to the first task line. */
  readonly prepare: Prepare;
  /** A client left this folder, or moved off it: its idle clock starts over. Nothing for a folder not attached. */
  readonly touch: (folder: string) => void;
  readonly stop: () => Promise<void>;
};

export type ReposOptions = {
  readonly shared: Shared;
  readonly boot: Omit<BootOptions, 'cwd'>;
  readonly first: Booted;
  /** Where the daemon itself started. `first` is built before this exists (`daemon.ts`), so its folder cannot be
   *  read back off it — and a folder that is no repo has no path on `Booted` at all, which is the case that
   *  needs it. */
  readonly cwd: string;
  /** What one folder attaches with beyond `boot`: the dry run's repo gets its scripted worker and no model
   *  (task row 54). Nothing for every other folder. */
  readonly bootFor?: (cwd: string) => Partial<BootOptions>;
  /** The daemon's: each attachment with nothing holding it for `afterMs` is released, and its next attach boots it
   *  again (`idle.ts idleRepos`), as does a schedule of its falling due. Nothing, and every attachment stays until the
   *  daemon stops — a test's, an eval's.
   *  `holds` is what only the daemon knows (its clients, its work); the slots are read from `shared`, the
   *  schedules from the config file. */
  readonly idle?: Pick<IdleOptions, 'afterMs' | 'after'> & { readonly holds: (folder: string) => Pick<RepoHolds, 'clients' | 'working' | 'timers'> };
};

/** An attachment on its way out: the stale one, and its stop — which runs after its front's turn. `final` is one
 *  released for good (`Repos.release`): no call naming its folder boots a successor while it stops. */
type Retiring = { readonly stale: Booted; readonly done: Promise<void>; readonly final?: true };

/** What a successor waits for before it boots. A stop, where the two share rows: a repo's successor boots
 *  `afterRestart` over the same tasks, and would pause one the stale pool is still running. A bare attachment's
 *  rows are keyed `''` and hold no task, so its successor boots at once while its front finishes the sentence —
 *  the drive's `repo.attach` and `repo.state` waited 2000 ms on exactly that sentence (2026-09-22, row 19). */
const gate = (r: Retiring): Promise<void> => (r.stale.repo === '' ? Promise.resolve() : r.done);

/** Settle attachment stops, close shared storage, then report every failure. */
export const closeRepos = (repos: Pick<Repos, 'stop'>, shared: Pick<Shared, 'close'>): Promise<void> =>
  closeInOrder([() => repos.stop(), () => shared.close()], 'daemon shutdown failed');

export const createRepos = (o: ReposOptions): Repos => {
  // **Keyed by the folder**, not by the repo (§4b): every folder git has never seen used to attach under `''`,
  // one per daemon, so a second one could not be attached at all and a connection already attached could not be
  // moved onto one. For a git folder the two keys are the same string.
  const attached = new Map<string, Booted>([[o.first.folder, o.first]]);
  const folders = (): string[] => [...attached.values()].map((b) => b.folder);
  // The rows a person can see, for `/repo remove` too (`boot.ts Shared.attached`): a bare folder is in no config list.
  // A host reads the daemon's copy, which has every host's.
  if (o.shared.attached !== undefined) o.shared.attached.current = folders;
  // Two clients starting in the same repo at the same moment must wait on one attach, not race two pools.
  const inFlight = new Map<string, Promise<Result<Booted, string>>>();
  const attaching = new Map<Promise<Result<Booted, string>>, string>();
  let halted = false;
  let shutdown: Promise<void> | undefined;
  // …and one stop: a stale attachment dropped while two clients ask for its folder is stopped once, and neither
  // boots its replacement under a pool that is still closing.
  const stopping = new Map<string, Retiring>();
  const retiringFronts = new Set<Promise<void>>();
  // The folders released for want of use, until one boots again: a call naming one boots it, as a re-attach would.
  const asleep = new Set<string>();
  // The folder each attachment booted in: its clock also runs lines an earlier build kept there (`every.ts mine`).
  const bootedIn = new Map<string, string>([[o.first.folder, repoKey(o.cwd)]]);
  // The attachment the daemon started in, for every call that carries no repo (the relay, the phone, Telegram):
  // `null` once it has been dropped as stale, until `start` boots the same folder again — a dead attachment must
  // never be served silently (R20 review), and a re-booted first must be served rather than nothing.
  let first: Booted | null = o.first;

  // A repo the daemon attached is a repo it knows (17.1): remembered in the config, most recent last (repo-rows.ts
  // `remember`, and why it never un-archives). The first one the daemon started in counts too.
  const elsewhere = o.first.elsewhere;
  void elsewhere.remember(o.first.repo);

  /** What an attach writes about the repo: an adoption puts an archived row back; anything else only remembers. A bare
   *  folder is never remembered (§4b) — but one you removed comes back on `/repo add` as a repo does, or the line its
   *  removal said "puts it back" would bring back nothing. **Every client hears a row the sidebar did not have**, so a
   *  folder added in one window reaches another's sidebar and its chat follows (`engine/repo-events.ts followed`). */
  const noted = async (booted: Booted, a: { readonly adopt?: boolean }): Promise<void> => {
    const key = booted.repo === '' ? booted.folder : booted.repo;
    const adopt = a.adopt === true;
    const wasArchived = o.shared.config().archived.some((x) => sameKey(x, key));
    if (booted.repo === '' && !(adopt && wasArchived)) return;
    const wasListed = listed(key);
    await (adopt ? elsewhere.restore : elsewhere.remember)(key);
    if (!wasListed && listed(key)) o.shared.bus.emit({ type: 'repo.joined', path: key, name: basename(key) || key });
  };
  /** Whether the sidebar lists the folder: known, and not archived. */
  const listed = (key: string): boolean => o.shared.config().repos.some((x) => sameKey(x, key)) && !o.shared.config().archived.some((x) => sameKey(x, key));

  /** **The offer is no longer raised at attach time** (§4b). A folder joining the room is not a question: chat
   *  works there, and the git question belongs to the first task line, which is the only moment where the answer
   *  changes anything. `delegated()` raises it; `/init` still raises it on request. */
  /** How the last daemon went is said at a folder's first attach only: work cut after that was cut by its release. */
  const wentAt = (cwd: string): Pick<BootOptions, 'went'> => ([...bootedIn.values()].includes(repoKey(cwd)) ? { went: undefined } : {});
  const start = async (cwd: string): Promise<Result<Booted, string>> => {
    const booted = await attachRepo(o.shared, { ...o.boot, ...o.bootFor?.(cwd), cwd, ...wentAt(cwd) });
    if (booted.ok) attached.set(booted.value.folder, booted.value);
    if (booted.ok) bootedIn.set(booted.value.folder, repoKey(cwd));
    if (booted.ok) asleep.delete(booted.value.folder);
    if (booted.ok && booted.value.folder === o.first.folder) first = booted.value;
    return booted;
  };

  /** A cached attachment answers for the folder it booted in only while the folder is that folder: still a repo
   *  (or still not one), and the same repo — one can be deleted and a new folder made at its path while a pane stays
   *  attached, and the pane must not keep the old repo's pool, board and card. An id that cannot be
   *  read right after `repoRoot` succeeded is "cannot tell" and keeps the attachment: a transient failure must
   *  never kill live workers — and `root` is only ever git's own answer here, `attach` having stopped on
   *  anything else. `''` is an attachment that could not mint a mark, and is taken at its word. */
  const stillHere = (b: Booted, root: string): boolean => {
    // A folder the offer is making a repo of is still the bare folder it was, for now: `.git` is there and the
    // first commit is not, and the card's own event drops this attachment the moment it lands (T32).
    if (b.repo === '' && o.shared.offer.making(b.folder)) return true;
    if (b.repo !== root) return false;
    if (root === '' || b.mark === '') return true;
    const read = repoIdOf(root);
    return read.ok ? read.value === b.mark : true;
  };

  /** Drop an attachment whose folder is no longer what it booted in, once however many ask. Its front finishes
   *  the turn it is on first (`front.idle`, T32): the birth that makes an attachment stale can happen inside that
   *  very turn, and stopping at once cut the turn off mid-sentence. What its successor waits for is `gate`. */
  const drop = (key: string, stale: Booted): Promise<void> => {
    const was = stopping.get(key);
    if (was?.stale === stale) return gate(was);
    attached.delete(key);
    idle?.forget(key);
    if (stale === first) first = null;
    if (stale.repo === '') retireBareAttachment(o.shared.store, stale.folder);
    const done = stale.front.idle().then(() => stale.stop()).finally(() => {
      retiringFronts.delete(done);
      if (stopping.get(key)?.stale === stale) stopping.delete(key);
    });
    retiringFronts.add(done);
    // A bare one's stop is waited on by nobody: its failure must not surface as an unhandled rejection.
    void done.catch(() => undefined);
    const retiring = { stale, done };
    stopping.set(key, retiring);
    return gate(retiring);
  };

  // **The folder became a repo while this daemon was attached to it** (item 17). Everything decided at attach time —
  // `absentReason`, the pool, the store scope, the project card — was decided about a folder that is no longer that
  // folder, so the attachment grows: the repo's body is booted and swapped in under the same front (`boot.ts grow`),
  // and the turn that asked files its line on it — nothing cut off, nothing sent again, and `of('')` is still the one
  // attachment the relay and the phone reach. Dropped only where the folder's key moved — `git init` in a folder above
  // it — and then as before: its turn cancelled, its cards down with it (`ask.ts stopsWithTurn`), the client's next
  // `repo.attach` booting the attachment its key names now.
  const REBORN = 'this folder is a repo now — the line goes on there';
  o.shared.bus.subscribe((e) => {
    if (e.type !== 'repo.initialised') return;
    const here = attached.get(e.folder);
    if (here === undefined) return;
    // The sidebar hears the repo when a client attaches to it again (`noted`), as it always has.
    void here.grow().then((grown) => {
      if (!grown.ok || grown.value !== 'elsewhere' || attached.get(e.folder) !== here) return;
      here.front.cancel({ moved: REBORN });
      void drop(e.folder, here);
    });
  });

  // **Work is the most explicit act there is**: a task line typed in a repo you archived puts its row back,
  // or a worker runs in a repo no screen can name (red-team, 2026-09-15). Heard here, where the config is.
  o.shared.bus.subscribe((e) => {
    if (e.type !== 'task.created' || e.repo === undefined || e.repo === '') return;
    if (!o.shared.config().archived.some((a) => sameKey(a, e.repo ?? ''))) return;
    void elsewhere.restore(e.repo).then(() => {
      o.shared.bus.emit({ type: 'repo.joined', path: e.repo ?? '', name: basename(e.repo ?? '') || (e.repo ?? ''), why: 'work' });
    });
  });

  // **A repo that left briefy starts its conversation again** (task row 104). `/repo archive|remove` is typed in whichever
  // repo you stand in and said on that repo's bus, so it is heard here, where every attachment is. The attachment itself
  // is not stopped: a client may still stand in the repo it archived.
  o.shared.bus.subscribe((e) => {
    if (e.type !== 'repo.left') return;
    const here = [...attached.values()].filter((b) => sameKey(b.repo, e.path));
    // A folder out of the sidebar opens on a fresh chat, the old
    // one kept for `^Z`. Where someone stands in it, its front marks the start after a new thread; where nobody does,
    // the mark goes into the folder's own stream. A set-aside is a line of `/repo`, a chat nobody can stand in.
    if (e.label !== undefined) return;
    if (here.length === 0) o.shared.bus.forRepo(repoKey(e.path)).emit({ type: 'chat.cleared' });
    for (const booted of here) void booted.front.clear().catch((cause: unknown) => { log(`${booted.folder}: its chat could not start again — ${String(cause)}`); });
  });
  // `^Z` after leaving put the conversation back: a front still standing in it reads it back, as a boot's does.
  o.shared.bus.subscribe((e) => {
    if (e.type !== 'chat.restored') return;
    for (const booted of attached.values()) if (sameKey(booted.folder, e.repo ?? '')) void booted.front.reread(e.from).catch((cause: unknown) => { log(`${booted.folder}: its chat could not be read back — ${String(cause)}`); });
  });

  /** The attachment at a folder, by the key it is held under. */
  const heldAt = (folder: string): { readonly key: string; readonly b: Booted } | null => {
    const [key, b] = [...attached].find(([k]) => sameKey(k, folder)) ?? [];
    return key === undefined || b === undefined ? null : { key, b };
  };
  /** **A repo nobody uses lets go of what it keeps**: its front and its looks, through the drop above, once nothing has
   *  held it for the wait; the next attach boots it again. A stop that fails is said. */
  const letGo = async (folder: string): Promise<void> => {
    const held = heldAt(folder);
    if (held !== null) await drop(held.key, held.b);
  };
  /** **Released for good is final** (walk 6, 2026-11-29): the dry run releases its repo and deletes the folder, and a
   *  call still naming it while it stopped booted a whole new attachment there, on the real login. So the stop is marked
   *  final, which `rebooting` never wakes, and the folder is no longer asleep; an explicit attach still boots it while
   *  it is there, and fails at `repoRoot` once it is gone. A stop already under way — an idle let-go, a stale drop — is
   *  marked and waited on the same. */
  const release = async (folder: string): Promise<void> => {
    for (const k of asleep) if (sameKey(k, folder)) asleep.delete(k);
    const held = heldAt(folder);
    if (held !== null) void drop(held.key, held.b);
    const [key, retiring] = [...stopping].find(([k]) => sameKey(k, folder)) ?? [];
    if (key === undefined || retiring === undefined) return;
    stopping.set(key, { ...retiring, final: true });
    await gate(retiring);
  };
  /** A folder's tasks queued for a slot, and its schedules due before its clock next runs out. */
  const queued = async (folder: string, afterMs: number): Promise<Pick<RepoHolds, 'waiting' | 'schedules'>> => {
    const schedules = dueWithin((await schedulesKept(folder))?.running ?? [], afterMs, Date.now());
    const { slots } = o.shared;
    const rows = slots.state().waiting + slots.reviews().waiting === 0 ? null : forRepo(o.shared.store, folder).tasks();
    const waiting = rows?.ok === true ? rows.value.filter((r) => slots.positionOf(r.id) > 0).length : 0;
    return { waiting, schedules };
  };
  /** A released folder's schedule still runs: its look went with its attachment, so the folder is booted again once one
   *  is due within the wait — as the schedule hold would have kept it — and that attachment's own look files it. A
   *  folder with no schedule, or attached again since, has nothing to wake for; one out of the sidebar sleeps on, as does one whose lines are unread. */
  const wake = (afterMs: number): Wake => ({
    due: async (folder) => {
      const kept = await schedulesKept(folder);
      if (!asleep.has(folder) || kept?.all.length === 0) return null;
      // Gone, as on a drive unplugged for a while: asked again after the wait, and woken once it is back.
      return !(await goneFromDisk(folder)) && dueWithin(kept?.running ?? [], afterMs, Date.now()) > 0;
    },
    boot: async (folder) => {
      const woken = await attach(folder);
      if (!woken.ok) throw new Error(woken.error);
    },
  });
  /** What holds a folder's attachment: the daemon's own holds, its queued tasks and schedules — and a command answered
   *  as taken still running there, a `/merge` (`front-actions.ts laterRunning`), which its release would cut. */
  const heldIn = async (folder: string, w: NonNullable<ReposOptions['idle']>): Promise<RepoHolds> => {
    const waits = await queued(folder, w.afterMs);
    const daemon = w.holds(folder);
    return { ...waits, ...daemon, working: daemon.working || laterRunning(folder).length > 0 };
  };
  const idleOf = (w: NonNullable<ReposOptions['idle']>): Result<IdleRepos, string> => idleRepos({ ...w, log, holds: (folder) => heldIn(folder, w), wake: wake(w.afterMs), release: async (folder) => {
    asleep.add(folder);
    await letGo(folder);
  } });
  const idled = o.idle === undefined ? null : idleOf(o.idle);
  if (idled?.ok === false) log(`attachments stay until the daemon stops: ${idled.error}`);
  const idle = idled?.ok === true ? idled.value : null;
  /** Something moved in a folder: its clock starts over — only while it is attached, so nothing re-arms a gone one. */
  const touch = (folder: string): void => {
    const key = [...attached.keys()].find((k) => sameKey(k, folder));
    if (key !== undefined) idle?.touch(key);
  };
  touch(o.first.folder);
  // Work starting or ending in a folder — a goal, a task's worker, a room's CLI — starts its clock over: it idles
  // from the moment its work ends, never sooner.
  o.shared.bus.subscribe((e) => {
    if (workMoved(e)) touch(e.repo ?? '');
  });

  /** **A folder git had never seen is one now, and not on the card**: after a `!git init`, no turn may still say "not a
   *  git repo". The bare attachment at the folder's own key was decided about a folder that is no longer that folder —
   *  exactly the card's case — so the same event goes out, marked as found rather than made, and the same subscriber
   *  above drops it: the client hears it, re-attaches, and its rail row turns from `no git` into the branch. Looked up
   *  by the folder, not by the attach's key: `git init` in a parent puts this folder inside a repo above it, and the
   *  bare one is stale all the same. Said only for a folder git now calls a repo. */
  /** The attachments a birth by hand was said of. */
  const toldBorn = new WeakSet<Booted>();
  const bornByHand = (folder: string, root: string): void => {
    const bare = attached.get(folder);
    if (root === '' || bare?.repo !== '' || bare.growing() !== null || o.shared.offer.making(folder) || toldBorn.has(bare)) return;
    // Said once per attachment: a growth that failed is asked again by the next attach, never said again — each birth
    // said sends every client standing there to attach again, and the attach would say it once more (item 17).
    toldBorn.add(bare);
    // `kept`: the attachment grows in place (`grow`), so a client sends no line again — only where the repo is the folder.
    o.shared.bus.emit({ type: 'repo.initialised', folder: bare.folder, files: 0, ignored: false, how: 'hand', ...(sameKey(root, bare.folder) ? { kept: true } : {}) });
  };
  /** A bare attachment whose folder git now calls a repo at its own key grows rather than drops (item 17); one whose
   *  growth failed still serves, bare, and the next attach asks again. False where the key moved: it is dropped. */
  const grewHere = async (b: Booted, root: string, a: { readonly reread?: boolean }): Promise<boolean> => {
    if (b.repo !== '' || !sameKey(root, b.folder)) return false;
    const grown = await b.grow({ again: a.reread !== true });
    return !grown.ok || grown.value !== 'elsewhere';
  };

  const available = <T>(result: Result<T, string>): Result<T, string> => halted ? err('the daemon is stopping') : result;
  const bootPending = (cwd: string, key: string): Promise<Result<Booted, string>> => {
    if (halted) return Promise.resolve(err('the daemon is stopping'));
    const pending = inFlight.get(key) ?? start(cwd).finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
    return pending;
  };
  const attachOnce: Repos['attach'] = async (cwd, a = {}) => {
    // git's silence is not git's answer: read as `''` it would drop the live attachment and boot the folder bare, so the attach stops and says so.
    const asked = available(await repoRoot(cwd));
    if (!asked.ok) return asked;
    const root = repoKey(asked.value);
    const key = folderKey(cwd, root);
    bornByHand(repoKey(cwd), root);
    const halting = stopping.get(key);
    if (halting) await gate(halting);
    const current = available(ok(attached.get(key)));
    if (!current.ok) return current;
    const existing = current.value;
    // **Every attach is noted**, not only the one that boots an attachment. A repo re-added while its
    // attachment was still in the map came back with no row at all: the re-add found the attachment, returned
    // it, and never reached the config — so leaving a project had a way back that did not work, which is the
    // dead end R29 is about (found by driving it, R27).
    if (existing && (stillHere(existing, root) || (await grewHere(existing, root, a)))) {
      touch(existing.folder);
      await noted(existing, a);
      return available(ok(existing));
    }
    if (existing) await drop(key, existing);
    const booted = available(await bootPending(cwd, key));
    if (!booted.ok) return err(booted.error);
    touch(booted.value.folder);
    await noted(booted.value, a);
    return available(booted);
  };
  const attach: Repos['attach'] = (cwd, a) => {
    if (halted) return Promise.resolve(err('the daemon is stopping'));
    const pending = attachOnce(cwd, a).finally(() => { attaching.delete(pending); });
    attaching.set(pending, cwd);
    return pending;
  };
  // The daemon's door into any folder (`boot.ts Shared.fileIn`): its attachment's own filing, in the same call.
  if (o.shared.fileIn !== undefined) o.shared.fileIn.current = async (folder, line, said) => {
    const at = await attach(folder);
    return at.ok ? at.value.front.file(line, said) : `not filed there: ${at.error}`;
  };
  // …and no task's processes hold the machine for long, in any repo attached (`cpu-budget.ts`).
  const cpu = watchCpu({ all: () => [...attached.values()], cores: (repo) => o.shared.limits.of(repo).workerCores, weigh: (adapter, cores) => { o.shared.limits.weighCpu(adapter, cores); o.shared.slots.admit(); } });

  return {
    attach,
    // A dropped attachment leaves the map at once (a dead one must never be served), and its successor is not there
    // until git has answered and the pool has booted: a call in that window waits on the memoised attach instead.
    // …and a folder released for want of use boots again on the call that names it — the daemon's own on a call that
    // names none (the relay, the phone, Telegram), while it is released.
    rebooting: (folder) => {
      const key = folder === '' ? repoKey(o.cwd) : folder;
      // Kept by the attachment's key: a toplevel spelled with `/private` names the same folder.
      const woken = folder === '' ? first === null && asleep.has(o.first.folder) : asleep.has(repoKey(folder));
      // A folder released for good boots nothing while it stops (`release`): an explicit attach is the only way back.
      const halting = stopping.get(key);
      const replacing = halting !== undefined && halting.final !== true;
      return replacing || inFlight.has(key) || woken ? attach(folder === '' ? o.cwd : folder) : null;
    },
    archived: (path) => path !== '' && o.shared.config().archived.some((a) => sameKey(a, path) || insidePath(path, a)),
    of: (repo) => attached.get(repo) ?? (repo === '' ? first : null),
    offer: o.shared.offer,
    prepare: o.shared.prepare,
    // A released folder gone from disk holds nothing. Waits before lists: one released meanwhile counts as there.
    scheduled: async (afterMs) => {
      const [kept, gone] = await Promise.all([schedulesKept(), Promise.all([...asleep].map(async (f) => ((await goneFromDisk(f)) ? [f] : [])))]);
      return dueWithin((kept?.running ?? []).filter((s) => [...attached.keys(), ...[...asleep].filter((f) => !gone.flat().includes(f)), ...[...attached.keys()].map((k) => bootedIn.get(k) ?? k)].some((k) => sameKey(k, s.folder))), afterMs, Date.now());
    },
    all: () => [...attached.values()], moving: () => [...[...attaching].map(([ends, at]) => ({ at, ends })), ...[...stopping].map(([at, { done: ends }]) => ({ at, ends }))],
    release,
    touch,
    rows: () => reposSummary(o.shared.store, { known: o.shared.config().repos, archived: o.shared.config().archived, attached: folders() }),
    stop: () => shutdown ??= (async () => {
      halted = true;
      idle?.stop();
      cpu.stop();
      // An admitted boot or a retired front can still reach the shared store. Settle both before closing it.
      const retired = await Promise.allSettled([...attaching.keys(), ...retiringFronts]);
      const stopped = await Promise.allSettled([...attached.values()].map((booted) => booted.stop()));
      attached.clear();
      const failures: unknown[] = [];
      for (const result of [...retired, ...stopped]) if (result.status === 'rejected') failures.push(result.reason);
      if (failures.length > 0) throw new AggregateError(failures, 'attachment shutdown failed');
    })(),
  };
};
