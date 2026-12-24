// Everything a front needs, built once (R7): store, bus, asker, curator, tools, workers. Daemon, evals and tests boot here.
// A folder's attachment is two layers: what lives while it is attached — this file's front, bus and dial — and what
// depends on it being a repo, booted again when a bare folder grows into one (`attach-body.ts`).
import { reconcileReservations } from './spend-reservations.js';
import { closeLeftCards } from './cards-left.js';
import { rowFacts, rowNews } from './row-news.js';
import { themeOf, type Theme } from '../core/theme.js';
import { groundOf } from '../ui/paint/paint.js';
import { rolesIn, type Config } from '../core/config.js'; import { dialledHere } from '../core/profile.js';
import { homedir } from 'node:os';
import { createBus, type EventBus, type RootBus } from '../core/events.js';
import { recordRequestLog } from './request-diagnostics.js';
import { createSemaphore, type Semaphore } from '../core/semaphore.js';
import { checkQueue } from './check-lane.js'; import { receiptsIn } from './receipts.js';
import { checkpointsOff } from './checkpoints.js';
import { asLimitPatch } from '../core/limits.js';
import { createFleet, type Fleet } from './limits.js';
import { CALM_LOAD, createPressure, type Pressure } from './pressure.js';
import { err, mapOk, ok, toError, type Result } from '../core/result.js'; import { paths } from '../core/paths.js';
import { withoutCancellation } from '../core/abort.js'; import { log } from '../core/log.js';
import { openStore, type Store } from '../memory/store.js';
import { folderState } from '../core/repo.js';
import { folderKey } from '../core/same-path.js';
import { detectAuth, type AuthStatus } from '../providers/auth.js'; import { answers } from '../providers/answers.js';
import { registeredNativeLogin } from './native-login.js';
import { toolsFor } from '../tools/index.js';
import { loginMasksReady, signedOutWorkers, weighBy } from '../workers/index.js';
import { holdsPlan, planOn } from '../providers/chatgpt-plan.js';
import { regroundAll } from '../workers/room-vt.js';
import { createWarmth, type Warmth } from '../workers/warmth.js';
import { WORKER } from '../core/budgets.js';

import { createAsker, type Answers, type Asker } from './ask.js';
import { createOffer, createPrepare, type Prepare, type SharedOffer } from './offer-init.js'; import { lineMade, netUndone } from './made-project.js';
import { createFront, type Front } from './front.js';
import { recoverMergeCheckout } from './merge-stash.js';
import { createElsewhere } from './repo-rows.js';
import { carriedFrom, chatChoice, choices, movedFirst, roleChooser, sizeKeeper, type ConfigPatch } from './choices.js';
import { catalogPath, keepEndpoint } from './discovery.js';
import { keyDoor, ownRing } from './key-door.js';
import { effortOf } from './effort-dial.js';
import { suggestModeOf, type SuggestMode } from './suggest-mode.js';
import type { Role } from './roles.js';
import { workerModelOf } from './worker-model.js';
import { asProfile, type Profile } from './modes.js';
import type { Policy } from './assign.js';
import { NO_DOOR, type FileIn } from './delegated.js';
import { DEFAULT_PROFILE, shadowState, switchedOn, type ShadowState } from './shadow.js';
import type { Tellers } from './tell-anywhere.js';
import { closeInOrder, fromWorkers, type BootOptions, type Booted, type Growth, type RoleDeps } from './booted.js';
import type { Handler } from './taking.js';
import type { UndoAsk, UndoBy } from '../tools/types.js';
import { bootBody, type Body, type Shell } from './attach-body.js';
import type { Dial } from './task-controls.js'; import { moveAll, type Mover } from '../workers/sandbox-move.js';

export type { BootOptions, Booted } from './booted.js';

/** The dial as this folder last had it (`config.dials`): a bare folder and the repo it becomes share the key, and
 *  so do a daemon and the one that replaces it. `DEFAULT_PROFILE` (full-auto) where nothing was ever asked for. */
const dialOf = (config: Config, folder: string, given?: Profile): Profile => asProfile(config.dials[folder] ?? '') ?? given ?? DEFAULT_PROFILE;



/** What every repo on this machine shares: the one store, the one bus, the one place a card is answered, and the
 *  logins. One daemon can attach many repos to it (A8); an eval boots one and closes it again. */
export type Shared = {
  readonly store: Store;
  readonly bus: RootBus;
  /** How many workers may run at once across every repo this daemon serves (§13). */
  readonly slots: Semaphore;
  /** The machine's one queue for heavy checks, every host's (`check-lane.ts`): the daemon's semaphore, a host's link
   *  to it. A fixture that runs no check leaves it out. */
  readonly checks?: Semaphore;
  /** Holds that queue while an update waits on its safe point (S107, `safe-update.ts`). */
  readonly hold: Pressure['hold'];
  /** The six limits, folded from the config, each repo's declaration and the owner's rules, under the ceiling
   *  this machine imposes (P14). One per daemon, because `workers` and the day's spend are the daemon's. */
  readonly limits: Fleet;
  /** Which one repo may hold warm spares (P15): the daemon's, so idle spares are counted once, not per repo. */
  readonly warmth: Warmth;
  readonly asker: Asker;
  /** Each attached repo's own asker, so a card is answered from any repo's client in the repo it lives in (`ask.ts alsoAnswers`). */
  readonly askers: Set<Answers>;
  /** Each attached repo's `/tell`, by repo, so one typed in any project reaches its task (`tell-anywhere.ts`). */
  readonly tellers: Tellers; /** Each pool's move of its open workers, for work another repo's front hears words for. */ readonly movers: Set<Mover>;
  /** The offer to make a folder a repo (§27.1 row 1.33). It lives here, not on an attachment: the folder it is
   *  about does not have an attachment yet, and every client of this daemon answers the same card. */
  readonly offer: SharedOffer;
  /** What a pick does before a folder is attached (§4b): refuse a place no project lives, and otherwise say
   *  what joining means — never `git init`: the git question is the first task line's, whatever the folder holds. */
  readonly prepare: Prepare;
  readonly auth: AuthStatus; readonly native?: ReturnType<typeof registeredNativeLogin>;
  /** Live, not a snapshot: `save` merges into it, so a reader after boot sees what was chosen since (R20). `changed`
   *  hears each save. */
  readonly config: () => Config; readonly save: (patch: ConfigPatch) => Promise<void>; readonly changed?: (listener: () => void) => () => void;
  readonly saved: { readonly policy: Policy; readonly pin: string };
  /** The folders attached right now, repos and bare folders alike (§4b), for what is built before `repos.ts` owns
   *  them: `/repo remove` names every row the sidebar draws (2026-10-08). `repos.ts` fills it; a fixture that never
   *  attaches leaves it out. */
  readonly attached?: { current: () => readonly string[] };
  /** **The daemon's door into any folder** (the owner, 2026-11-30): its attachment, and that attachment's own filing door —
   *  where a line made a project, it is filed there in the same call (`delegated.ts`). `repos.ts` fills it. */
  readonly fileIn?: { current: FileIn };
  readonly close: () => Promise<void>;
};

export const bootShared = async (o: BootOptions): Promise<Result<Shared, string>> => {
  // The store loses a write nobody branches on quietly by design; it says so once, and the daemon puts that one
  // sentence where a person will see it — its own log, and the room — and once more when writes land again. The bus does not exist when the store opens,
  // so the sink reads it when it fires rather than when it is made (bugs.md open 10, R29, 2026-09-05).
  let live: EventBus | null = null;
  // Delivered though it cannot be kept: the store this is about is the one that would keep it.
  const degraded = (over: { readonly over?: true }) => (detail: string): void => { live?.emit({ type: 'store.degraded', detail, ...over }, { onPersistError: 'deliver' }); }; const store = openStore(o.db, degraded({}), { onBack: degraded({ over: true }) });
  if (!store.ok) return err(store.error.message);
  // Once a process, before any repo attaches: the claims of the work an attached repo runs are live, not left.
  reconcileReservations(store.value);
  // Every store-backed emit uses the store's counter and closure guard, including a store in memory.
  // Files persist before publishing; memory keeps its transcript listener and store.degraded on write failure.
  const bus = createBus((event) => store.value.nextSeq(event, { persist: o.db !== ':memory:' }), undefined, { told: store.value.lastSeq() }); live = bus;
  // The transcript is the product's memory of what happened, not the daemon's plumbing: every boot records it,
  // so what a client replays and what an eval reads are the same rows (R16, R20 review) — and keeps it small.
  const transcript = recordRequestLog(store.value, bus, { persisted: o.db !== ':memory:' });
  // The WAL is copied back into the file from a thread of its own, never on a commit of this loop (scale step 1).
  const checkpoints = o.db === ':memory:' ? null : checkpointsOff(store.value, o.db);
  // A worker holds a placeholder for a key, never the key (keyless rooms, task row 26): the forwarders that swap it
  // listen before any repo attaches or a worker spawns — once per daemon, an eval's and a test's alike. Codex's comes
  // from Briefy's own ChatGPT plan when you gave Briefy one, else your key (task row 106, `openai-plan.ts`). The jail's wall
  // for a CLI outside it listens with them: a room's tool calls are held to it from its first one (`wall-hook.ts`). The
  // forwarders and the jail's proxies run on a thread of their own where the config says (scale step 2).
  // A startup preference must not prevent boot; later setters still reject writes they could not keep.
  await movedFirst(o, store.value);
  const { config, save, saved, changed } = await choices(o, store.value); if (o.nativeCodex !== undefined) await save({ nativeCodex: { ...config().nativeCodex, enabled: o.nativeCodex } }).catch((cause: unknown) => process.stderr.write(`could not save the boot preference in ${paths.config}: ${toError(cause).message}\n`));
  await loginMasksReady(planOn(store.value), { thread: config().scale.egressThread, doors: config().scale.pinLocal }); weighBy({ by: config().scale.weighFootprint ? 'footprint' : 'resident' });
  // The cards a daemon before this one left up are closed for real (scale step 6d, `cards-left.ts`).
  const asker = createAsker(bus); if (config().scale.keptCards) closeLeftCards(store.value, bus, asker);
  // Read live, never snapshotted: a limit raised in `config.json` holds from the next spawn (P14).
  // The plan's pace and this machine's load and free memory slow new starts, never a running worker nor an owner's
  // answer (`harness/pressure.ts`). Only the daemon reads this host's; any other boot is calm unless it states one.
  const pressure = createPressure({ bus, load: o.load ?? (() => CALM_LOAD), ...(o.memory === undefined ? {} : { memory: o.memory }) });
  // The owner's rules are read for the daemon's own cap too, live and from the store, so a count said in chat holds
  // from the next start and again after a restart (S198).
  const limits = createFleet({ global: () => asLimitPatch(config().limits), count: () => (config().scale.countFollowsMemory ? 'memory' : 'fixed'), ...(o.machine === undefined ? {} : { machine: o.machine }), pressure: pressure.admission, login: pressure.login, budget: pressure.budget, cpuBudget: pressure.cpuBudget });
  const slots = createSemaphore(limits.caps);
  // Every row change said to the clients that read rows (scale step 6b, `row-news.ts`), and each row's change and plan
  // counted when it moves, every repo's off its own row (board data, 2026-10-24).
  // **Every boot keeps its receipts** (2026-11-16), the bench's doors and a test's as the daemon's: a check that passed on
  // a tree is not run again on it within the boot (`receipts.ts`), and the progress watch's run of the gate is what the
  // verifier finds (`gate-run.ts`). Until then only the daemon had a book, so no bench run could show either.
  const unwatch = pressure.watch(slots.admit); const unrow = rowNews(store.value, bus, () => config().scale.subscriptions); const unfacts = rowFacts(store.value, bus); const unbook = receiptsIn(store.value); let closing: Promise<void> | undefined;
  return ok({
    store: store.value, bus, native: registeredNativeLogin({ config, save, store: store.value, asker }),
    slots, checks: checkQueue(() => (o.load?.() ?? CALM_LOAD).cores), hold: pressure.hold,
    limits,
    warmth: createWarmth({ idleMs: WORKER.idleSpareMs }),
    asker, askers: new Set(), tellers: new Map(), movers: new Set(),
    // A project made for a line keeps the settings of the folder it was typed in; a later call of the line finds it by its key.
    offer: createOffer({ asker, bus, home: homedir(), stateOf: folderState, carry: (from, to, by) => save(carriedFrom(from, to, by)).catch((e: unknown) => { process.stderr.write(`could not keep the settings of ${from} for ${to}: ${toError(e).message}\n`); }), lineMade: (line) => lineMade(store.value, line), undoneIn: (folder) => netUndone(store.value, folder), disk: o.disk }),
    prepare: createPrepare({ asker, bus, home: homedir(), stateOf: folderState }),
    // The daemon's own logins read the key ring where they are used (task row 109): a key given while it runs needs no restart.
    auth: o.auth ?? (await detectAuth(config().endpoints, { plan: holdsPlan(store.value), live: ownRing(o, store.value, config, save), nativeCodex: config().nativeCodex.enabled })),
    config, save, saved, changed, attached: { current: () => [] }, fileIn: { current: () => Promise.resolve(NO_DOOR) },
    // The load's clock stops, then the store's checkpoints come back to it, then the transcript's upkeep, then the
    // store's own (R6): `transcript.close` closes the store.
    close: () => closing ??= (async () => { unwatch(); unrow(); unfacts(); unbook(); await checkpoints?.stop(); await transcript.drain(); transcript.close(); })(),
  });
};

/** The logins one folder attaches on: the daemon's — or fewer, where the folder asks for fewer. The dry run's repo
 *  asks for none (task row 54), so nothing typed or reported there can reach a model. */
const authOf = (shared: Shared, o: BootOptions): AuthStatus => o.auth ?? shared.auth;

/** What a growth says when the daemon stopped under it: the body it booted is stopped, never swapped in. */
const STOPPING = 'the daemon is stopping';
/** How long a failed growth waits before a call that only reads the folder may try it again (`growOn`). */
const GROW_AGAIN_MS = 5_000;

/** One folder on a shared boot (A8): its front, its bus and its dial for as long as it is attached, and the body its
 *  folder holds now — pool, worktrees, curator scope, goals and review loop (`attach-body.ts`). */
export const attachRepo = async (shared: Shared, o: BootOptions): Promise<Result<Booted, string>> => {
  // Project facts and decisions belong to this repo; rules, feedback and who you are stay global (A7).
  // Only on git's own word: a git that could not answer used to boot a bare attachment here, and `renewRepo`
  // then set the repo's rows aside as "empty now" (R20 review, row 4). The boot fails closed instead.
  const asked = await recoverMergeCheckout(o.cwd); if (!asked.ok) return asked;
  const folder = folderKey(o.cwd, asked.value.repo);
  // Every attachment is scoped, the repo-less one included — **by its folder**, not by `repo`. Scoped by `repo`
  // a bare folder's events were emitted with no stamp at all, so every client on the daemon received them
  // (17.1's own blocker, "the wire hearing every repo at once"). A bare folder and the repo it grows into are one key.
  const bus = shared.bus.forRepo(folder);
  const { config, save } = shared;
  const auth = authOf(shared, o);
  const profile = dialOf(shared.config(), folder, o.dial), dial: Dial = { profile, here: dialledHere(shared.config(), folder, profile), moves: 0, effort: effortOf(shared.config(), folder), goals: null, review: null, disposition: null, loop: null };
  // The front is not built until below (it needs `tasks`, which needs the workers the body is booting) — read
  // through a box filled in once it exists, the same way `dial` already stands in for a not-yet-final review (R27).
  const frontRef: { current: Front | null } = { current: null };
  // Per-role choices survive a restart (16.5b): saved beside the pins, in the same file, read back through the same
  // config the pin is — and **kept by folder, like the dial**. Keyed on `repo`, a choice made before the folder was a
  // repo went under `''`, shared by every bare folder at once, and `git init` lost it: proof run 12's
  // `/role worker …` came back as the chat's own model on every task while the table had named the pick (T55's
  // open point). A repo's folder is its root, so every choice a repo already holds reads as before.
  const roles = (): Readonly<Partial<Record<Role, string>>> => rolesIn(shared.config(), folder);
  // The `/suggest` word (task row 96): the boot's own where it fixes one; an eval's or a test's store guesses nothing.
  const suggestNow = (): SuggestMode => o.suggest ?? (o.db === ':memory:' ? 'off' : suggestModeOf(shared.config().suggest));
  const roleDeps: RoleDeps = { chosen: roles, front: () => frontRef.current?.candidate ?? '', fronts: () => frontRef.current?.candidates() ?? [], workerModel: () => workerModelOf(shared.config(), folder), signedOut: () => signedOutWorkers(auth) };
  // **Where this repo stands with full-auto** (part E item 3, split 3). Derived from the dial and the one bit
  // the config keeps, every time it is asked — a state of its own, stored beside the dial, is a state that can
  // disagree with the dial the owner is looking at, and that is the one thing this item cannot afford.
  // Kept by folder, like the dial: a bare folder and the repo `git init` makes of it are one key, so full-auto
  // dialled and switched on before the repo existed is still on after — the owner's run of 2026-09-25 dialled it on
  // a bare folder, where no card could be raised, and every finished task then waited in silence for a `/merge`.
  const shadow = (): ShadowState => shadowState({ profile: dial.profile, confirmed: switchedOn(shared.config(), folder, o.dial === undefined) });
  const keys = keyDoor({ store: shared.store, config: shared.config, save: shared.save, bus: shared.bus, file: catalogPath(), log: () => undefined, preferred: () => (o.preferred === undefined ? shared.config().front : o.preferred) });
  const sh: Shell = { shared, o, auth, folder, bus, dial, frontRef, roles: roleDeps, shadow, suggest: suggestNow, keys };
  const first = await bootBody(sh, asked.value);
  if (!first.ok) return first;
  /** The body the folder has now: what the front reads through, and what a growth swaps (`grow`). */
  let body: Body = first.value;
  const preferred = o.preferred === undefined ? config().front : o.preferred;
  const chooseRole = roleChooser(shared, folder), theme = (): Theme => themeOf(shared.config().theme);
  // `/repo` speaks about every repo the daemon knows, so it reads the **shared** store and the live config — not
  // this attachment's scoped store, which by design can only see its own rows (§P4).
  const elsewhere = createElsewhere({ store: shared.store, config: shared.config, save: shared.save, attached: () => shared.attached?.current() ?? [] });
  /** **The folder grows under the same front** (item 17): its growth in flight, or null. */
  const growth: { now: Promise<Result<Growth, string>> | null; heard: boolean; failed: { readonly at: number; readonly result: Result<Growth, string> } | null } = { now: null, heard: false, failed: null };
  // The chat's `^Z` is the table's own (`handlers.ts` puts it here): built after the front, so read when it is asked.
  const undoTo: { current: Handler | null } = { current: null };
  const undo = async (asked: UndoAsk, by?: UndoBy): Promise<Result<string, string>> =>
    mapOk(await (undoTo.current ?? (() => Promise.resolve(err('^Z is not served here'))))({ asked, own: by?.own }, undefined, by?.here === true ? () => Promise.resolve('here') : undefined), String);
  const front = createFront({
    answers: (c, late) => answers(c, undefined, { late }), auth, cwd: o.cwd, bus, registry: toolsFor(o.registry), preferred, chat: chatChoice(shared), remember: (id) => save({ front: id }), roles, chooseRole, theme, chooseTheme: (t) => shared.save({ theme: t }).then(() => regroundAll(groundOf(t))), context: { servers: () => shared.config().context, keep: (context) => shared.save({ context }) }, elsewhere, addEndpoint: keepEndpoint(shared, { bus: shared.bus, file: catalogPath(), log: () => undefined }), keys,
    fleet: () => ({ wip: shared.slots.state(), reviews: shared.slots.reviews(), view: shared.limits.view(body.repo), quota: body.workers === null ? '' : body.workers.quota.backoff(body.workers.ids()).line, slowed: shared.limits.slowed() }),
    growth: { now: () => growth.now, grow: () => grow({ again: true }) }, moves: moveAll(shared.movers), undo, fileIn: (at, line, said) => shared.fileIn?.current(at, line, said) ?? Promise.resolve(NO_DOOR),
    // Read through to the body the folder has now, never copied: the front outlives a bare folder's body (`grow`).
    get repo() { return body.repo; }, get store() { return body.store; }, get curator() { return body.curator; }, get asker() { return body.asker; },
    get offer() { return body.offer; }, get tasks() { return body.tasks; }, get segments() { return body.segments; }, get chatDrive() { return body.chatDrive; },
  });
  if (!front.ok) { await first.value.stop(); return front; }
  frontRef.current = front.value;
  let grown = await body.finish(front.value);
  let halted = false;
  /** A bare folder git now calls a repo, at its own key: the repo's body boots, the bare one's loops let go, and the new
   *  one is swapped in under the same front and handlers — the line that asked is filed in its own turn, nothing cut off
   *  and nothing sent again. A body that cannot boot leaves the bare one serving; the next attach asks again. A stop
   *  meanwhile stops the new body instead. A key that is not this attachment's is `elsewhere`: the caller drops it. */
  const regrow = async (): Promise<Result<Growth, string>> => {
    const now = await recoverMergeCheckout(o.cwd); if (!now.ok) return now;
    if (now.value.repo === '' || now.value.repo === body.repo) return ok('same');
    if (body.repo !== '' || folderKey(o.cwd, now.value.repo) !== folder) return ok('elsewhere');
    const next = halted ? err(STOPPING) : await bootBody(sh, now.value);
    if (!next.ok) return next;
    if (halted) { await next.value.stop(); return err(STOPPING); }
    return swapIn(next.value);
  };
  /** A body's stop that failed, said and never thrown: a growth is not called failed for a drain. */
  const stopSaid = (b: Body, what: string): Promise<void> => b.stop().catch((cause: unknown) => { log(`${folder}: ${what} did not stop cleanly — ${toError(cause).message}`); });
  /** The new body in, under the same front: its loops started, then the old one's let go and it is drained, after the
   *  refit is queued behind the turn. Loops that fail to start leave the bare body serving as it was — its loops never
   *  let go, the dial's slots its own again — and the new body stopped, its claim given back: the next growth boots it. */
  const swapIn = async (next: Body): Promise<Result<Growth, string>> => {
    const old = body, slots = { goals: dial.goals, review: dial.review, disposition: dial.disposition, loop: dial.loop };
    body = next;
    const finished = await next.finish(front.value).then((g) => ok(g), (cause: unknown) => err(toError(cause).message));
    if (!finished.ok) {
      body = old;
      Object.assign(dial, slots);
      log(`${folder}: the repo's loops could not start — ${finished.error}`);
      await stopSaid(next, "the repo's body");
      return finished;
    }
    grown = finished.value;
    old.quiet();
    void front.value.refit().catch((cause: unknown) => { log(`${folder}: its chat could not take the repo's card — ${toError(cause).message}`); });
    await stopSaid(old, "the bare folder's body");
    return ok('grown');
  };
  /** One growth at a time. `heard`: a birth on the bus set it going, so clients know; one found by a filing (the offer's
   *  `''` — the model's own `git init`) or by a retry is said here, as a birth found by hand, once it has grown. A growth
   *  that failed is tried again within `GROW_AGAIN_MS` only where it is asked `again` — a birth heard, an attach, a line,
   *  the filing that waits on it — never by every call a client makes meanwhile: one body boot each, not a storm. */
  const growOn = (o2: { readonly heard: boolean; readonly again: boolean }): Promise<Result<Growth, string>> => {
    growth.heard ||= o2.heard;
    if (growth.now !== null) return growth.now;
    if (growth.failed !== null && !o2.again && Date.now() - growth.failed.at < GROW_AGAIN_MS) return Promise.resolve(growth.failed.result);
    // Outside any turn's stop: Esc stops the turn that asked, never the folder becoming the repo it said yes to.
    const now = withoutCancellation(regrow).then(grew).catch((cause: unknown) => err(toError(cause).message)).finally(() => { if (growth.now === now) Object.assign(growth, { now: null, heard: false }); });
    growth.now = now;
    return now;
  };
  /** What a growth ended in, kept for the back-off, and a growth no birth on the bus set going said as one by hand. */
  const grew = (r: Result<Growth, string>): Result<Growth, string> => {
    growth.failed = r.ok ? null : { at: Date.now(), result: r };
    if (r.ok && r.value === 'grown' && !growth.heard) shared.bus.emit({ type: 'repo.initialised', folder, files: 0, ignored: false, how: 'hand', kept: true });
    return r;
  };
  const grow: Booted['grow'] = (a = {}) => growOn({ heard: false, again: a.again === true });
  // The attachment hears its own folder born, whoever booted it — a daemon's `repos.ts`, an eval's `bootFront`.
  const unborn = shared.bus.subscribe((e) => { if (e.type === 'repo.initialised' && e.folder === folder) void growOn({ heard: true, again: true }); });
  let stopping: Promise<void> | undefined; return ok({
    front: front.value, auth, bus, folder, theme, elsewhere, grow, growing: () => growth.now, undoTo,
    get chatDrive() { return body.chatDrive; }, get asker() { return body.asker; }, get store() { return body.store; }, get curator() { return body.curator; }, get repo() { return body.repo; }, get mark() { return body.mark; },
    get runner() { return fromWorkers(body.workers).runner; }, get quota() { return fromWorkers(body.workers).quota; }, get assign() { return fromWorkers(body.workers).assign; },
    get adapters() { return fromWorkers(body.workers).adapters; }, get terminals() { return fromWorkers(body.workers).terminals; }, get workerTools() { return fromWorkers(body.workers).workerTools; },
    get tasks() { return body.tasks; }, get goals() { return grown.goals; }, get prs() { return grown.prs; },
    // The cockpit's edges, by folder like the dial: read at attach, written when a drag settles (T20).
    sizes: sizeKeeper(shared, folder),
    // A growth in flight settles first: it stops the body it booted rather than swap it in. With none in flight the
    // body's stop starts in this same call, so a task's parked cards are down before the caller's next line, as they
    // were before the shell and body split.
    stop: () => stopping ??= (async () => {
      halted = true; unborn();
      if (growth.now !== null) await growth.now;
      await closeInOrder([() => body.stop(), () => front.value.close()], 'attachment shutdown failed');
    })(),
  });
};

/** One repo, on its own shared boot: what an eval, a test and a single-repo daemon all want. */
export const bootFront = async (o: BootOptions): Promise<Result<Booted, string>> => {
  const shared = await bootShared(o);
  if (!shared.ok) return shared;
  const attached = await attachRepo(shared.value, o);
  if (!attached.ok) {
    await shared.value.close();
    return attached;
  }
  const inner = attached.value.stop;
  return ok(Object.assign(attached.value, { stop: () => closeInOrder([() => inner(), () => shared.value.close()], 'daemon shutdown failed') }));
};
