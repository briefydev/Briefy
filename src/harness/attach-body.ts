// **What depends on a folder being a repo** (item 17): the store view, the asker, the curator, the workers and every
// loop that files, reviews or lands. An attachment keeps its front, its bus and its dial while its folder is attached
// (`boot.ts`), and boots one of these on the repo the folder holds now — again when a bare folder grows into a repo,
// swapped in under the same front, so the line that asked for the repo is filed in the same turn rather than cut off
// and sent again (decision 18: one request, one budget).
import { capturedWorkerOnce } from './worker-parent-call.js';
import { claimNativeAssignment } from '../memory/task-owner.js';
import { nativeSessionRevision } from './native-authority.js';
import { rowAgain, recordExecutorExit } from './row-news.js';
import { ownedAttachment } from './work-owner.js';
import { spill } from './spill.js';
import { themeOf } from '../core/theme.js';
import { groundOf } from '../ui/paint/paint.js';
import { featureOn, ownCallsInWorkers, ownCallsKept } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { repoLimitsOf, ruleTextsFor } from './limits.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { compileMemory } from '../memory/compile.js';
import { createCurator, type Curator } from '../memory/curator.js';
import type { Store } from '../memory/store.js';
import { forRepo } from '../memory/store-repo.js';
import type { AuthStatus } from '../providers/auth.js';
import type { TaskControls } from '../tools/types.js';
import { type WorkerAdapter } from '../workers/adapter.js';
import { adaptersFor, roomAdapters } from '../workers/index.js';
import { detectJailBackend } from '../workers/jail.js';
import { createPool } from '../workers/pool.js';
import { browseChecksOn, browsersOn } from './browsers.js';
import { WORKER } from '../core/budgets.js';
import { repoAsker, type Asker } from './ask.js';
import type { Offer } from './offer-init.js';
import type { Front } from './front.js';
import type { FrontOptions } from './front-options.js';
import type { recoverMergeCheckout } from './merge-stash.js';
import { renewRepo } from './renew.js';
import { afterRestart, goOn, pausedForUpdate, queueAfterRestart, writerFence } from './restart.js';
import { announceSavedAdapter, pinFor } from './choices.js';
import type { KeyDoor } from './front-refit.js';
import { declaredPacks, declaredSelf } from './checks.js'; import { repoPacks } from '../workers/packs.js'; import { keptFoldersFor } from './kept-shown.js'; import { teamRulesAt } from './team-rule.js';
import type { Goals } from './goals.js';
import { asReviewMode, createReview, independentReviewAssignments, type Review, type ReviewOptions } from './review.js';
import { createDisposition } from './disposition.js';
import { createLoop } from './learned.js';
import { createWhenPreview } from './when-preview.js';
import { createPrRoad, publishes, type PrRoad } from './pr-auto.js';
import { prTask } from './pr-open.js';
import { effortSetter, fastOn, fastSetter } from './effort-dial.js';
import type { TestsMode } from './tests-mode.js';
import type { SuggestMode } from './suggest-mode.js';
import { createSuggester } from './suggest.js';
import { createLedger } from './ledger.js';
import { heldRuns, landings, namedCheckouts, rowBranches } from './reclaim.js'; import { heldNames } from '../workers/branch-names.js';
import { carriedOnAsked } from './start-notes.js';
import { createCompiler } from './spec-expand.js';
import { publishingDoor } from '../core/config.js'; import { dialMovedTo, neverGuards, neverHides, neverRules, nobodyAskedFor } from './never.js'; import { constraintGate } from './spec-paths.js'; import { folderGuards, folderRules } from './folder-rules.js';
import type { Profile } from './modes.js';
import { egressOn, egressRulesOf, permissionGate } from './permissions.js';
import { segments } from './prefix-segments.js';
import { createQuota } from './quota.js';
import { createAssign, type Outcomes } from './assign.js';
import { createAnswerer } from './answers.js'; import { supervisorOn } from './answerer.js';
import { classifierOn } from './judge.js'; import { arbiterOn } from './arbiter.js';
import { dialledIn, inForce, type ShadowState } from './shadow.js';
import { createTaskRunner } from './tasks.js'; import { workerLoginCheck } from './login-refused.js';
import { tellsFrom } from './tell-anywhere.js';
import { reviveRooms, withRooms } from './room-controls.js';
import { offersOf } from './switch-door.js';
import { absentReason, closeInOrder, closeWorkers, dropGoalCheckouts, goalsOf, type BootOptions, type RoleDeps, type WorkerDeps, type Workers } from './booted.js';
import { goalFilesOfTask } from './goal-waits.js';
import { chatBrowseOption } from './pr-video-worker.js'; import { planInstallation } from '../providers/cli-bins.js';
import { taskControls, type Dial } from './task-controls.js';
import type { Shared } from './boot.js';

/** The jail this machine confines a worker in, and the one alert where it confines none. */
const jailOn = (bus: EventBus): ReturnType<typeof detectJailBackend> => {
  const jail = detectJailBackend();
  if (jail.ok && jail.value === 'off') bus.emit({ type: 'task.alert', taskId: '', kind: 'no-start', detail: 'BRIEFY_JAIL=off: workers run unconfined on this daemon' });
  return jail;
};

const bootWorkers = async (o: BootOptions, auth: AuthStatus, deps: WorkerDeps & { readonly ownCalls: () => boolean; readonly loginEvents: EventBus }): Promise<Result<{ readonly workers: Workers; readonly noPool: string; readonly film?: Parameters<typeof createPrRoad>[0]['film'] }, string>> => {
  await planInstallation.ready({ enabled: deps.ownCalls() });
  const adapters = (): readonly WorkerAdapter[] => o.adapters ?? adaptersFor(auth, { ownCalls: deps.ownCalls(), planInstalled: planInstallation.binary() !== null });
  const why = absentReason({ ...o, adapters: adapters() }, auth, deps.repo); if (why !== null) return ok({ workers: null, noPool: why });
  // The jail fails closed (M11-A): a machine that cannot confine a worker does not get one, and says why.
  const jail = jailOn(deps.bus); if (!jail.ok) return err(jail.error);
  // Read before the quota hears the bus: a read that fails leaves nothing subscribed behind it.
  const declared = await declaredSelf(deps.repo), packs = await repoPacks(deps.repo, declaredPacks);
  const quota = createQuota(adapters, deps.store, deps.bus);
  try {
    // The learning wire, connected (A9): every finished task already recorded which adapter ran it and how it
    // ended, and nothing read those rows back. Read per reason, not once at boot, or it answers with what was
    // true when the daemon started.
    const outcomes = (): Outcomes => { const read = deps.store.taskOutcomes(deps.repo); return read.ok ? read.value : new Map(); };
    // Assignment is built *before* the pool, and neither the quota nor the outcomes need one: the pool warms its
    // spares on the model the role table names, and `warm()` runs on the next line — a callback that reached for
    // an `assign` declared below would find the temporal dead zone on the very first spare.
    // How heavy a worker this repo wants (P16), from the declaration it committed. Read once, here, because that
    // is where the repo itself is settled: the file is a commit, not a setting, so it changes when the checkout
    // does and a daemon that outlives a commit to it is answering for the checkout it was started on.
    // …and with it, in the same read, the rules this repo ships and the limits it holds itself to (P11, P14).
    // This repo's own limits join the fold before anything can spawn: what it committed, and its rules read live
    // so one the owner writes this minute holds from the next spawn (P14).
    deps.limits.attach(deps.repo, repoLimitsOf(deps.store, deps.repo, declared.limits));
    // **The repo's own standing rules join the one table** (P11). `.briefy.json`'s `ask` list is what the team
    // committed, and a rule a repo ships must hold exactly as hard as one the owner typed into the composer — so
    // it is proposed as a rule of this repo rather than kept in a second list nothing else reads (R7). Each then
    // has an id, a ratchet, a strength and a `/memory` row like any other, and the curator's own duplicate path
    // means the next boot reconfirms them instead of doubling them. `user` provenance because a person committed
    // it: a rule the team wrote must not decay for never having fired. Kept for this repo alone (task row 91).
    // A line the team took out of the file takes its row with it — where the file was read (`team-rule.ts`, 2026-11-25).
    teamRulesAt(deps, declared);
    const assign = independentReviewAssignments(createAssign({ store: deps.store, adapters, quota, outcomes, saved: deps.saved, save: deps.save, repoPolicy: () => declared.policy, ...deps.roles }), deps.ownCalls, deps.store);
    // **One answerer**, for both the questions a checkpoint carries and the ones a worker raises mid-turn (P1):
    // it is the thing that remembers a late answer, so a second one would ask the developer twice for the same
    // question and each would keep half the memory of it (R7).
    const answerer = createAnswerer({ store: deps.store, asker: deps.asker, bus: deps.bus, repo: deps.repo, supervisor: supervisorOn(deps.once, deps.ownCalls, deps.onceFor), dial: deps.profile, tell: (id, text, by) => runner.tell(id, text, by) });
    // **Both model halves get a caller here** (part E item 3), and they get the *same* one: `deps.once` is the
    // front's own aside, so the judge asking whether a call is ordinary and the supervisor answering a worker's
    // question open no provider of their own and cache no second prefix (R1). That cost is what split 1 refused to
    // create when it left both of these unwired rather than write constructors nothing would call (R29).
    // Until this line the judge had no model, so every act it did not settle read `unknown` and went to the
    // person, and the answerer handed out one safe canned sentence. Both of those are still exactly what happens
    // when the call times out or fails — wiring a model in did not make either path able to hang or to guess.
    // **What a worker may do reads the dial *in force*, never the dial as asked for** (part E item 3, split 3).
    // In shadow the owner has asked for full-auto and not yet taken it, so the gate, the pool and the spares all
    // behave as the position below it — one function, read in every place that acts, rather than a `full-auto`
    // test spread across three modules that would each have to remember shadow exists (R7). **Whether anyone is asked
    // reads the dial as asked for** (the owner, 2026-09-14): the gate is handed it beside the dial in force, as the
    // answerer and the compiler are, so full-auto asks nobody in shadow either (`boot-wires.test.ts`).
    const acting = (): Profile => inForce(deps.profile(), deps.shadow());
    // **One judge at the three gates** (fix 3, `arbiter.ts`): on the same aside the classifier and the answerer ride, so
    // no provider of its own. Whether anyone is asked is the dial as asked for, read once here for the compiler's card
    // and the judge's `ask` alike (R7).
    const judge = arbiterOn(deps.once, deps.ownCalls, deps.onceFor);
    const nobodyAsked = (): boolean => nobodyAskedFor(deps.store, deps.repo, deps.profile()) !== null;
    const gate = permissionGate({ store: deps.store, bus: deps.bus, asker: deps.asker, repo: deps.repo, profile: acting, dial: deps.profile, classify: classifierOn(deps.once, deps.ownCalls, deps.onceFor) });
    // **The daemon's browser, one per task** (row 2): a page a worker drives from inside its jail, on the hosts its
    // brief names and the owner's permits. Offered only where an adapter can host the tool in this process: the SDK
    // worker can, a CLI on a socket cannot.
    const browsers = browsersOn(deps, acting); heldNames(deps.repo, rowBranches(deps.store));
    // Your own CLIs that open only in a room join the pool and the rooms, and nothing else (rooms P3): each list is made
    // where it is used — a room-only adapter holds nothing, so the pool's and the rooms' are the same doors.
    const pool = createPool({ usageSeen: deps.store.workerUsageSeen, onExecutorExit: (ref, exit) => { recordExecutorExit({ store: deps.store, bus: deps.bus }, ref, exit); }, browsers, repo: deps.repo, ownCalls: deps.ownCalls, nobodyAsked, adapters: () => roomAdapters(adapters()), rules: () => compileMemory(deps.store, deps.repo), size: () => deps.limits.of(deps.repo).spares, fanOut: () => deps.limits.of(deps.repo).fanOut, bus: deps.bus, onPermission: gate, onAsk: (ref, question, options, signal) => answerer.ask(ref.taskId ?? '', question, options, signal), forbid: neverRules(deps.store), forbidFor: (taskOf) => neverRules(deps.store, taskOf), constraints: (brief, base) => constraintGate(brief, deps.repo, base), nativeOwner: (ref, start) => claimNativeAssignment({ store: deps.store, bus: deps.bus }, ref.taskId, start), sessionAuthority: (ref) => nativeSessionRevision(deps.store, deps.repo, ref.taskId), ephemeral: o.db === ':memory:', ...(deps.keepRooms === undefined ? {} : { keepRooms: deps.keepRooms }), jail: jail.value, denied: (worktree) => neverHides(ruleTextsFor(deps.store, deps.repo), worktree), guards: (worktree) => [...neverGuards(ruleTextsFor(deps.store, deps.repo), worktree), ...folderGuards(deps.store, deps.repo, worktree)], forbidAt: (root, taskOf) => folderRules(deps.store, deps.repo, root, taskOf), goalFiles: (taskId) => goalFilesOfTask(deps.store, taskId), spareModel: assign.modelOn, profile: acting, fast: deps.fast, context: deps.context, packs, shown: keptFoldersFor(deps.store), ground: deps.ground, warmth: deps.warmth, weigh: { afterMs: WORKER.weighAfterMs, into: deps.limits.weigh }, fleet: deps.slots, parkAfterMs: o.parkAfterMs ?? WORKER.parkAfterMs, egress: egressOn({ store: deps.store, asker: deps.asker, bus: deps.bus, repo: deps.repo, fullAuto: () => acting() === 'full-auto', tainted: gate.taintOf, ...(deps.egress === undefined ? {} : { rules: deps.egress }) }), named: () => namedCheckouts(deps.store), fence: (checkout) => writerFence(checkout, o.fence), sweeper: o.sweeper });
    // The socket must answer before the CLIs have booted (R1): warming runs behind the first turn, never before it.
    if ((o.workers ?? 'none') === 'warm') void pool.warm();
    const runner = createTaskRunner({ ...workerLoginCheck(o, auth, deps), config: deps.config, save: deps.keep, slots: deps.slots, store: deps.store, bus: deps.bus, pool, asker: deps.asker, answerer, curator: deps.curator, assign, quota, repo: deps.repo, limits: () => deps.limits.of(deps.repo), holds: deps.limits.holds, slowed: deps.limits.slowed, judge, nobodyAsked, dial: deps.profile, publishes: () => publishes({ store: deps.store, ...(o.gh === undefined ? {} : { gh: o.gh }) }, o.cwd), effort: deps.effort, turnMs: o.turnMs, net: o.net, doors: o.doors, compile: createCompiler({ store: deps.store, bus: deps.bus, repo: deps.repo, config: deps.config, rungs: deps.rungs, nobodyAsked, asker: deps.asker, judge, tests: deps.tests, legs: () => deps.limits.of(deps.repo).legs }), browse: browseChecksOn(browsers, (ref) => ({ onPermission: (req) => gate(ref, req), onAsk: (question, options) => answerer.ask(ref.taskId ?? '', question, options) }), deps.repo, deps.profile) });
    return ok({ noPool: '', film: { pool, browsers, slots: deps.slots, assign, adapters, bus: deps.bus, profile: acting, channels: (ref) => ({ onPermission: (req, signal) => gate(ref, req, signal), onAsk: (question, options, signal) => answerer.ask(ref.taskId ?? '', question, options, signal) }) }, workers: { pool, ...withRooms({ store: deps.store, bus: deps.bus, asker: deps.asker, pool, adapters: roomAdapters(adapters()), repo: deps.repo, quota }, runner), quota, assign, judge, ids: () => adapters().map((a) => a.capability.id), offers: () => offersOf(adapters()), terminals: adapters().filter((a) => a.capability.screen === 'pty' || a.capability.attach).map((a) => a.capability.id), jail: jail.value, browser: async () => adapters().some((a) => a.capability.hostsTools === true) && (await browsers.offered()) } });
  } catch (cause) {
    // A boot that fails after the quota was made lets it go: a growth retried would leave one more listener each time.
    quota.stop?.();
    throw cause;
  }
};

/** The review loop with the judge the workers ride (fix 3) — or without one where no worker runs, and nothing is reviewed. */
const reviewFor = (o: Omit<ReviewOptions, 'judge'>, workers: Workers): Review => createReview(workers === null ? o : { ...o, judge: workers.judge, runner: workers.runner });

/** What a body is handed by the attachment it serves: what lives while its folder is attached (`boot.ts`). The dial's
 *  profile and effort are the folder's; each body fills its goal runner, review, disposition and loop in. */
export type Shell = {
  readonly shared: Shared; readonly o: BootOptions; readonly auth: AuthStatus; readonly folder: string; readonly bus: EventBus;
  readonly dial: Dial; readonly frontRef: { current: Front | null }; readonly roles: RoleDeps; readonly shadow: () => ShadowState;
  readonly tests: () => TestsMode; readonly setTests: (m: TestsMode) => Promise<void>; readonly suggest: () => SuggestMode; readonly keys: KeyDoor;
};

/** A folder as git has just answered for it, and the news its checkout's recovery left (`merge-stash.ts`). */
type Recovered = Extract<Awaited<ReturnType<typeof recoverMergeCheckout>>, { readonly ok: true }>['value'];

/** A body booted, before the front its loops file through is up. */
export type Body = {
  readonly repo: string; readonly mark: string; readonly store: Store; readonly asker: Asker; readonly curator: Curator; readonly workers: Workers;
  readonly tasks: TaskControls; readonly offer: Offer; readonly segments: FrontOptions['segments']; readonly chatDrive: ReturnType<typeof chatBrowseOption>['chatDrive'];
  /** The loops that file, review and land through the front, after this body's news on it (`first`, then the loops). Once. */
  readonly finish: (front: Front, first?: () => Promise<void>) => Promise<Grown>;
  /** Every loop let go, so the body swapped in after this one is the only one that hears the bus. Nothing drains yet. */
  readonly quiet: () => void;
  readonly stop: () => Promise<void>;
};
type Grown = Body & { readonly goals: Goals; readonly prs: PrRoad };

type Parts = { readonly store: Store; readonly asker: Asker; readonly curator: Curator; readonly repo: string };

/** What the workers are handed: the body's own store, bus and asker, the daemon's shared limits, and the box through
 *  which they reach a front that is built after them. */
const workerDeps = (sh: Shell, { store, asker, curator, repo }: Parts): Parameters<typeof bootWorkers>[2] => {
  const { shared, o, folder, bus, dial, frontRef } = sh; const { config } = shared;
  const held = (): string => (o.once === undefined ? frontRef.current?.sealed.held : o.once.held)?.() ?? '';
  return { store, bus, loginEvents: shared.bus, asker, curator, config: shared.config, ownCalls: () => ownCallsInWorkers(config(), folder), profile: () => dial.profile, ground: () => groundOf(themeOf(shared.config().theme)), effort: () => dial.effort, tests: sh.tests, fast: () => fastOn(shared.config(), dial.effort), context: () => shared.config().context, egress: egressRulesOf(shared.config().scale), keepRooms: () => shared.config().scale.releaseRooms, repo, slots: shared.slots, limits: shared.limits, warmth: shared.warmth, saved: { ...shared.saved, pin: pinFor(shared.config(), repo) }, save: (patch) => shared.save(patch.pin === undefined ? patch : { pins: { ...shared.config().pins, [repo]: patch.pin } }), keep: shared.save, roles: sh.roles, shadow: sh.shadow, rungs: (bill) => ownCallsInWorkers(config(), folder) ? [] : o.supervisor ?? frontRef.current?.ladder(bill) ?? [], onceFor: (bill) => capturedWorkerOnce({ store, repo, ownCalls: () => ownCallsInWorkers(config(), folder), source: (bound) => o.once ?? frontRef.current?.sealedFor(bound) ?? (() => Promise.resolve(err('the front is not up yet'))), held }, bill), once: Object.assign((prompt: string, maxOutputTokens: number, ms?: number) => (ownCallsInWorkers(config(), folder) ? undefined : o.once?.(prompt, maxOutputTokens, ms)) ?? frontRef.current?.sealed(prompt, maxOutputTokens, ms) ?? Promise.resolve(err('the front is not up yet')), { held }), zoom: (prompt, image, maxOutputTokens, ms) => frontRef.current?.zoom(prompt, image, maxOutputTokens, ms) ?? Promise.resolve(err('the front is not up yet')) };
};

/** Which repo this folder holds now, settled before the card is compiled from its rows (`renew.ts`), then its workers.
 *  Every repo a daemon serves scans itself, warm or cold — evals and tests (workers 'none') scan on request, so their
 *  briefs stay byte-identical. */
const settle = async (sh: Shell, parts: Parts, ready?: () => Promise<void>): Promise<Result<{ readonly mark: string; readonly booted: Extract<Awaited<ReturnType<typeof bootWorkers>>, { readonly ok: true }>['value'] }, string>> => {
  const renewed = await renewRepo({ shared: sh.shared.store, store: parts.store, curator: parts.curator, bus: sh.bus, config: sh.shared.config, save: sh.shared.save }, { cwd: sh.o.cwd, repo: parts.repo, scan: sh.o.workers !== 'none' });
  await ready?.();
  const booted = await bootWorkers(sh.o, sh.auth, workerDeps(sh, parts));
  return booted.ok ? ok({ mark: renewed.mark, booted: booted.value }) : err(booted.error);
};

/** A body on the repo the folder holds now, its claim taken first (`work-owner.ts`): one live owner of a repo's rows.
 *  A failed boot gives the claim back, and so does the body's stop. `ready` runs before the workers read the switches. */
export const bootBody = (sh: Shell, at: Recovered, ready?: () => Promise<void>): Promise<Result<Body, string>> =>
  ownedAttachment(sh.shared.store, at.repo === '' ? `folder ${sh.folder}` : at.repo, () => bodyOn(sh, at, ready));

const bodyOn = async (sh: Shell, { repo, announce }: Recovered, ready?: () => Promise<void>): Promise<Result<Body, string>> => {
  const { shared, o, folder, bus, dial } = sh; const { config, save } = shared;
  // The store and the card stay keyed on `repo`: those are a git repo's, and a folder that is not one has none — but the
  // view replays the events by the folder, the stamp the attachment's bus writes (`boot.ts`).
  const store = forRepo(shared.store, repo, folder);
  // A card belongs to the repo it was asked in: its own asker on its own bus, so one client's question does not
  // appear — or get answered — in another repo's client (R20 review). Once cards crossed to every client, an answer from
  // another repo's goes to the repo the card lives in (S206), never "closed" for a card still open.
  const { asker, drop: dropAsker } = repoAsker(bus, shared, repo, folder);
  const curator = createCurator(store, bus, repo);
  const settled = await settle(sh, { store, asker, curator, repo }, ready).catch((cause: unknown) => err(toError(cause).message));
  if (!settled.ok) { dropAsker(); return settled; }
  const { mark, booted } = settled.value; const workers = booted.workers;
  // Everything the dial does about shadow, built where the pool and the config file both are (part E item 3).
  const dialled = dialledIn({ store, bus, repo: folder, profile: () => dial.profile, state: sh.shadow, pool: (p) => workers?.pool.dial(p), keep: () => shared.save((now) => ({ fullAuto: [...new Set([...now.fullAuto, folder])] })) });
  const cut = afterRestart(store, bus, repo, workers?.pool);
  reviveRooms(workers);
  // **One owner for the dial, and the event rides with the write** (R29). Three callers moved `dial.profile`
  // and none of them said so: a client's copy of the profile, fetched once at attach, was the only thing the
  // action bar had — so `/mode` from another client, and a plan card answered "ask me at each step", left the
  // bar reading a word the daemon had stopped meaning. Every running worker's own status line follows too, on
  // its next redraw, without a respawn.
  const setProfile = (p: Profile): void => {
    if (dial.profile === p) return;
    dial.profile = p;
    dialled.set(p);
    // A card up when the dial reaches full-auto is nobody's to answer any more (the owner, 2026-09-16, #70). After the
    // dial is written and said, so a raiser that answers for it reads the position the owner just chose.
    dialMovedTo({ store, repo, dial: p, asker });
    void shared.save((now) => ({ dials: { ...now.dials, [folder]: p } })).catch((e: unknown) => { process.stderr.write(`could not save the dial for ${folder}: ${e instanceof Error ? e.message : String(e)}\n`); });
  };
  // **The git card is the dial's** (row 12, the owner 2026-09-16: "ask — but in fully auto mode nothing should be
  // asked"). The offer is the machine's and has no dial of its own; this attachment hands it the one reading every
  // card a task can reach is decided by (`never.ts nobodyAskedFor`, R7) — the folder's dial as asked for, live, and
  // the kept rules — so `/init`, the composer's line and a task with no pool all ask, or do not, by the same word.
  const offer: Offer = (at, _nobody, by) => shared.offer(at, nobodyAskedFor(store, repo, dial.profile), by);
  const told = tellsFrom({ store: shared.store, tellers: shared.tellers, repo }, workers);
  const tasks = taskControls(workers, {
    repo, folder, setProfile,
    shadow: dialled.status,
    confirmFullAuto: dialled.confirm,
    // The effort dial (2026-09-25): kept by folder like the dial, and the first `low` asks the fast-mode question once.
    store, bus, dial, setEffort: effortSetter({ folder, asker, config: shared.config, save: shared.save, set: (e) => { dial.effort = e; } }), setFast: fastSetter({ save: shared.save }),
    // …and Briefy's own calls in workers (handoff step 1): kept by folder like the effort, read only through the one reader.
    testsMode: sh.tests, setTestsMode: sh.setTests, suggestMode: sh.suggest, setSuggestMode: (m) => shared.save({ suggest: m }), ownCalls: () => ownCallsInWorkers(shared.config(), folder), setOwnCalls: async (said) => { await shared.save(ownCallsKept(shared.config(), folder, said)); if (said === 'on') await planInstallation.ready(); },
    noPool: booted.noPool,
    roles: sh.roles,
    installed: () => o.adapters ?? adaptersFor(sh.auth, { ownCalls: ownCallsInWorkers(config(), folder), planInstalled: planInstallation.binary() !== null }),
    // Only where the folder itself is the reason. No login and `workers: none` are different problems, and a
    // card offering to make a repo would be the wrong answer to either.
    onNoPool: () => { if (repo === '') void offer(o.cwd); },
    tellAnywhere: told.tell,
  });
  // A checkout whose work has already merged, or whose goal was merged or dropped long enough ago, is pure disk
  // (A14, P15). Reclaimed in the background — a boot must not wait on git for directories nobody is about to
  // read — and again each time work lands. And what lands is looked after (task row 102): a conflict on the way into
  // your branch gets its one fix, and work that landed outside Briefy is said merged (`land-fix.ts`).
  // A start held on an untested CLI with nobody to ask goes on by itself once the dial is where someone answers.
  const giveBack = landings({ store, bus, repo, tasks, asker, ...heldRuns(workers) }), asked = carriedOnAsked({ store, bus, nobody: () => nobodyAskedFor(store, repo, dial.profile) !== null, resume: (id) => void tasks.resume(id, undefined, 'briefy') });
  const chat = chatBrowseOption({ repo, store, effort: () => dial.effort }, booted.film);
  /** What `finish` starts, for the stop: the drains it waits on, and every loop it let go of. */
  let late: { readonly restarting: { readonly stop: () => void }; readonly review: Review; readonly goals: Goals; readonly road: PrRoad; readonly loops: readonly { readonly stop: () => void }[] } | null = null;
  let quieted = false;
  // One list of the things this body subscribed to the bus, so a fifth cannot be added and forgotten — the runner
  // first, before anything below can end a task: each stays as it stands for the next boot (stop means pause).
  const quiet = (): void => {
    if (quieted) return;
    quieted = true;
    late?.restarting.stop(); workers?.runner.stop(); for (const running of late?.loops ?? [dialled, giveBack, told, asked]) running.stop();
  };
  let stopping: Promise<void> | undefined;
  // Goal stop aborts its calls and checks; both loops drain cancellation cleanup before storage closes.
  const stop = (): Promise<void> => stopping ??= (async () => {
    quiet();
    await closeInOrder([
      () => closeWorkers(workers), () => late?.review.drain(), () => late?.goals.whenIdle?.(), () => late?.road.drain(),
      dropAsker, async () => { if (o.db === ':memory:') await dropGoalCheckouts(store); },
    ], 'attachment shutdown failed');
  })();
  const finish = async (front: Front, first?: () => Promise<void>): Promise<Grown> => {
    await announce(front); await announceSavedAdapter(config(), folder, store, front); await first?.();
    // Your plan or your credit run out: one card, your answer the move (task row 125).
    const spilled = spill({ bus, asker, keys: sh.keys, chat: { candidate: () => front.candidate, list: () => front.list(), say: (line) => void front.run(line) }, whenOut: () => shared.config().whenOut, keep: (rule, to) => shared.save((now) => ({ whenOut: { ...now.whenOut, [rule]: to } })) });
    const goals = goalsOf(o, front, { store, bus, asker, tasks, dial, repo, jail: workers?.jail ?? 'off', setProfile, legs: () => shared.limits.of(repo).legs, ownCalls: () => ownCallsInWorkers(shared.config(), folder), workers });
    dial.goals = goals;
    const review = reviewFor({ store, bus, repo, folder, config, asker, plan: tasks.plan, start: tasks.start, reviewerFor: (against) => workers?.assign.roles(against).find((r) => r.role === 'reviewer')?.model ?? '', saved: asReviewMode(config().review) ?? 'on', save: (m) => save({ review: m }), unattended: () => inForce(dial.profile, sh.shadow()) === 'full-auto', rungs: (bill) => ownCallsInWorkers(config(), folder) ? [] : o.supervisor ?? sh.frontRef.current?.ladder(bill) ?? [], effort: () => dial.effort, tests: sh.tests, settled: (taskId) => { dial.goals?.reviewed(taskId); if (config().scale.subscriptions) rowAgain(store, bus, taskId); } }, workers);
    dial.review = review;
    // After the review loop, which starts again a goal's review or fix an update paused before it ran (S262).
    const restarting = goOn(cut, { store, bus, dial: () => inForce(dial.profile, sh.shadow()), resume: (id) => tasks.resume(id, undefined, 'briefy'), review: (request) => dial.review?.recover(request), refile: (id) => dial.review?.resumeFiled(id), ...queueAfterRestart(workers, { store, bus, repo }), updated: pausedForUpdate(store), again: front.again });
    // A goal that was running when the daemon stopped is picked back up: nothing else would land or report it. Once what the
    // restart carries on is queued again, so a goal never waits on a task that is about to go on (`goal-rest.ts`).
    goals.resume();
    // Disposition decides what happens to a reviewed task (M16 16.4). It subscribes after the review loop, so a
    // fix task is already filed by the time it reads the verdict, and it merges through the same `mergeTask` the
    // developer types — same refusals, same dirty-checkout guard, nothing new that can reach outward.
    //
    // **The asker rides with it** (P11): a merge briefy decides on its own is the one the owner most wants a
    // rule to hold, and with no card to raise "don't merge to main without my permission" would have had nothing
    // to do but refuse it. Same table as a worker's `git merge`, same card.
    // **On GitHub, full-auto publishes** (row 1): push, PR, and the watch takes it to merged; elsewhere it merges here.
    const road = createPrRoad({ store, bus, asker, curator, cwd: o.cwd, repo, publishing: publishingDoor(folder), ...(o.gh === undefined ? {} : { gh: o.gh }), dial: () => dial.profile, auto: () => inForce(dial.profile, sh.shadow()) === 'full-auto', start: tasks.start, front, ownCalls: () => ownCallsInWorkers(config(), folder), films: () => featureOn(config(), 'films'), ...(booted.film === undefined ? {} : { film: booted.film }) });
    const disposition = createDisposition({ store, bus, pick: (text, options) => asker.ask(text, options, { dialTakes: true }), cwd: o.cwd, repo, profile: () => inForce(dial.profile, sh.shadow()), shadowed: () => sh.shadow() === 'shadow', merge: road.merge, reviewerFor: (against) => workers?.assign.roles(against).find((r) => r.role === 'reviewer')?.model ?? '', perTask: road.perTask, start: tasks.start, resume: tasks.resume, join: tasks.join, file: (line) => front.file(line), daemon: shared, publish: (id) => prTask({ store, bus, unattended: true, ...(o.gh === undefined ? {} : { gh: o.gh }) }, o.cwd, id, { video: 'none' }) });
    dial.disposition = disposition;
    // **The loop that ends re-explaining** (part E item 2): one subscriber, so nothing that emits a rejection, a
    // review, a `/tell` or a reversal has to know it exists (R16). It proposes; the owner's `y` keeps.
    const loop = createLoop({ store, bus, curator, asker, repo, quiet: () => nobodyAskedFor(store, repo, dial.profile) !== null });
    dial.loop = loop;
    // A when-rule you type gets its card: tried on your past, then drafted, sent or dropped on your word (task row 87).
    const whens = createWhenPreview({ bus, asker, store, curator });
    // Your next line, guessed after each answer and drawn dim in the composer (task row 96).
    const guesses = createSuggester({ bus, store, asker, folder, mode: sh.suggest, door: (prompt, tokens, ms) => front.sealed(prompt, tokens, ms) });
    // What this conversation decided, kept every turn; a chat line is read on the cheapest rung (the owner, 2026-10-17).
    const ledger = createLedger({ bus, store, folder, door: (prompt, tokens, ms) => front.goal.quick(prompt, tokens, ms) });
    late = { restarting, review, goals, road, loops: [goals, review, disposition, loop, road, dialled, giveBack, told, whens, guesses, ledger, spilled, asked] };
    return Object.assign(body, { goals, prs: road });
  };
  const body: Body = { repo, mark, store, asker, curator, workers, tasks, offer, segments: segments(o.cwd, store, repo), chatDrive: chat.chatDrive, finish, quiet, stop };
  return ok(body);
};
