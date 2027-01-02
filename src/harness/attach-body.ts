// **What depends on a folder being a repo** (item 17): the store view, the asker, the curator, the workers and every
// loop that files, reviews or lands. An attachment keeps its front, its bus and its dial while its folder is attached
// (`boot.ts`), and boots one of these on the repo the folder holds now — again when a bare folder grows into a repo,
// swapped in under the same front, so the line that asked for the repo is filed in the same turn rather than cut off
// and sent again (decision 18: one request, one budget).
import { claimNativeAssignment } from '../memory/task-owner.js';
import { nativeSessionRevision } from './native-authority.js';
import { rowAgain, recordExecutorExit, waiting } from './row-news.js';
import { ownedAttachment } from './work-owner.js';
import { spill } from './spill.js';
import { PROGRAM_FROM } from '../core/relay.js';
import { themeOf } from '../core/theme.js';
import { groundOf } from '../ui/paint/paint.js';
import type { EventBus } from '../core/events.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { compileMemory } from '../memory/compile.js';
import { createCurator, normalise, type Curator } from '../memory/curator.js';
import type { Memory, Store } from '../memory/store.js';
import { forRepo, toldFor } from '../memory/store-repo.js'; import { saidHere } from '../memory/store-memories.js'; import { ownWorkIn } from '../memory/store-goals.js';
import type { AuthStatus } from '../providers/auth.js';
import type { TaskControls } from '../tools/types.js';
import { type WorkerAdapter } from '../workers/adapter.js';
import { adaptersFor, roomAdapters } from '../workers/index.js';
import { detectJailBackend } from '../workers/jail.js';
import { createPool } from '../workers/pool.js';
import { couldOpen } from '../workers/sandbox-for.js';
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
import { DECLARATION, declaredPacks, declaredRule, declaredSelf } from './checks.js'; import { repoPacks } from '../workers/packs.js'; import { keptFoldersFor } from './kept-shown.js';
import type { Goals } from './goals.js';
import { asReviewMode, createReview, independentReviewAssignments, type Review, type ReviewOptions } from './review.js';
import { createDisposition } from './disposition.js';
import { createLoop } from './learned.js';
import { createPrRoad, type PrRoad } from './pr-auto.js';
import { legEffort } from './effort.js'; import { effortSetter, fastOn, fastSetter } from './effort-dial.js';
import type { SuggestMode } from './suggest-mode.js';
import { heldRuns, landings, namedCheckouts } from './reclaim.js'; import { heldNames } from '../workers/branch-names.js';
import { createCompiler } from './spec-expand.js';
import { publishingDoor, type Config } from '../core/config.js';
import { dialMovedTo, dialSettles, nobodyAskedFor } from './never.js';
import { dialledHere, type Profile } from '../core/profile.js';
import { egressOn, egressRulesOf, permissionGate, thereFor } from './permissions.js';
import { createTaint } from '../tools/taint.js'; import { openLaunch } from '../tools/session-launch.js';
import { segments } from './prefix-segments.js';
import { createQuota } from './quota.js';
import { createAssign, type Outcomes } from './assign.js';
import { createAnswerer } from './answers.js'; import { SUPERVISOR } from './answerer.js';
import { arbiterOn } from './arbiter.js';
import { dialledIn, inForce, type ShadowState } from './shadow.js';
import { createTaskRunner } from './tasks.js'; import { workerLoginCheck } from './login-refused.js';
import { tellsFrom } from './tell-anywhere.js';
import { reviveRooms, withRooms } from './room-controls.js';
import { offersOf } from './switch-door.js';
import { oneAtATime } from '../core/serialize.js'; import { EVENT_PREFIX } from './front-state.js';
import { finishMoves } from './finish-moves.js';
import { stepsOn } from '../core/short-steps.js';
import { absentReason, closeInOrder, closeWorkers, dropGoalCheckouts, goalsOf, type BootOptions, type RoleDeps, type WorkerDeps, type Workers } from './booted.js';
import { goalFilesOfTask } from './goal-waits.js'; import type { AskChat } from './front-follow.js';
import { chatBrowseOption, type BrowseWorkers } from './chat-browse.js'; import { planInstallation } from '../providers/cli-bins.js'; import { goalSessions } from '../workers/goal-session.js'; import { allowanceUnavailable, dayHeld } from './spend.js'; import { settingIn } from '../core/setting.js'; import { DEFAULT_LIMITS } from '../core/limits.js';
import { taskControls, type Dial } from './task-controls.js';
import type { Shared } from './boot.js';

/** One spelling for a line and a row's words, as the curator's exact match reads them. */
const spelt = (text: string): string => normalise(text).toLowerCase();

type Team = Pick<WorkerDeps, 'store' | 'curator' | 'bus'> & { readonly repo: string };
type TeamFile = { readonly ask: readonly string[]; readonly listed: readonly string[] | null; readonly landsOn: string };

/** This repo's rows the team's file said and no longer holds; none where the file was not read. */
const leftTheFile = (team: Team, listed: readonly string[] | null): readonly Memory[] => {
  const rows = listed === null || team.repo === '' ? null : team.store.byKind('rule', team.repo);
  const held = new Set((listed ?? []).map(spelt));
  return (rows?.ok === true ? rows.value : []).filter((m) => ((m.source === DECLARATION && m.repo === team.repo) || m.declaredIn?.includes(team.repo) === true) && !held.has(spelt(m.text)));
};

/** **The team's rules as its file holds them now**: a row whose line left the file is forgotten, or
 *  stays where the user kept it too or somebody else kept it first, then every line it holds is proposed and finds its own row. */
const teamRulesAt = (team: Team, file: TeamFile): void => {
  for (const m of leftTheFile(team, file.listed)) {
    if (m.source !== DECLARATION || m.repo !== team.repo || saidHere(m)) team.curator.undeclare(m.id);
    else if (team.curator.forget(m.id, { quiet: true, by: 'briefy' }).ok) team.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `the team’s ${DECLARATION} no longer holds this rule, here or on ${file.landsOn}: “${m.text}” — it no longer applies` });
  }
  for (const line of file.ask) team.curator.propose(declaredRule(line));
};

/** What this machine confines a worker with, as the body's boot found it. */
type Jailed = { readonly jail: ReturnType<typeof detectJailBackend> };
/** That, and the one alert where it confines none. */
const jailOn = ({ jail, bus }: Jailed & { readonly bus: EventBus }): Jailed['jail'] => {
  if (jail.ok && jail.value === 'off') bus.emit({ type: 'task.alert', taskId: '', kind: 'no-start', detail: 'BRIEFY_JAIL=off: workers run unconfined on this daemon' });
  return jail;
};

const bootWorkers = async (o: BootOptions, auth: AuthStatus, deps: WorkerDeps & Jailed & { readonly loginEvents: EventBus; readonly askChat: AskChat }): Promise<Result<{ readonly workers: Workers; readonly noPool: string; readonly browse?: BrowseWorkers }, string>> => {
  await planInstallation.ready();
  const adapters = (): readonly WorkerAdapter[] => o.adapters ?? adaptersFor(auth, { planInstalled: planInstallation.binary() !== null });
  const why = absentReason({ ...o, adapters: adapters() }, auth, deps.repo); if (why !== null) return ok({ workers: null, noPool: why });
  // The jail fails closed (M11-A): a machine that cannot confine a worker does not get one, and says why.
  const jail = jailOn(deps); if (!jail.ok) return err(jail.error);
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
    // The repo's declaration is read once, here, where the repo itself is settled: it is a commit, not a setting. Its
    // own limits join the fold before anything can spawn.
    deps.limits.attach(deps.repo, declared.limits);
    // The repo's own rules, `.briefy.json`'s `ask` list, are kept as rules of this repo: every worker and the chat are
    // told them like the user's own, and a line the team took out of the file takes its row with it.
    teamRulesAt(deps, declared);
    const assign = independentReviewAssignments(createAssign({ store: deps.store, adapters, quota, outcomes, saved: deps.saved, save: deps.save, repoPolicy: () => declared.policy, ...deps.roles }), deps.store);
    // **One answerer**, for the questions a checkpoint carries and the ones a worker raises mid-turn: it remembers a late answer.
    const answerer = createAnswerer({ store: deps.store, asker: deps.asker, bus: deps.bus, repo: deps.repo, supervisor: SUPERVISOR, dial: deps.profile, dialledHere: deps.dialledHere, tell: (id, text, by) => runner.tell(id, text, by), askChat: deps.askChat });
    // **What a worker may do reads the dial *in force*, never the dial as asked for**: in shadow the gate, the pool and the
    // spares behave as the position below full-auto. **Whether anyone is asked reads the dial as asked for**, handed to the
    // gate, the answerer and the compiler beside it, so full-auto asks nobody in shadow either (`boot-wires.test.ts`).
    const acting = (): Profile => inForce(deps.profile(), deps.shadow());
    // **One judge at the three gates** (`arbiter.ts`): its one model call rides the chat's own model as an aside.
    const judge = arbiterOn(deps.judgeModel);
    const nobodyAsked = (by: { readonly open?: boolean | undefined } = {}): boolean => nobodyAskedFor(deps.profile()) && dialSettles(deps, by);
    const taint = createTaint({ store: deps.store, there: thereFor(deps.store) });
    const gate = permissionGate({ taint, store: deps.store, bus: deps.bus, asker: deps.asker, repo: deps.repo, profile: acting, dial: deps.profile, dialledHere: deps.dialledHere, unfenced: (ref) => ref.open === true || process.env['BRIEFY_JAIL'] === 'off' });
    // **The daemon's browser, one per task**: a page a worker drives from inside its jail, on the hosts its
    // brief names and the user's permits. Offered only where an adapter can host the tool in this process: the SDK
    // worker can, a CLI on a socket cannot.
    const sessions = goalSessions({ binary: planInstallation.binary, bus: deps.bus, chat: () => (assign.roles().some((r) => r.role === 'worker' && (r.by === 'chosen for this role' || r.by === 'pinned for this repo')) ? '' : deps.roles.front()), cwd: deps.repo, chatIn: o.cwd, store: deps.store, roomy: () => deps.limits.slowed() === '', day: () => { const { dayUsd } = deps.limits.of(deps.repo), now = dayHeld(deps.store, dayUsd, Date.now()); return { over: now.ok ? now.value.over : allowanceUnavailable(now.error), own: !now.ok || settingIn('dayUsd', deps.repo) !== null || dayUsd !== DEFAULT_LIMITS.dayUsd }; } }), browsers = browsersOn(deps, acting, { sessions, effort: (model) => legEffort(deps.effort() ?? 'low', model) }); void heldNames(deps.repo, deps.store);
    // Your own CLIs that open only in a room join the pool and the rooms, and nothing else (rooms P3): each list is made
    // where it is used — a room-only adapter holds nothing, so the pool's and the rooms' are the same doors.
    const pool = createPool({ dialledHere: deps.dialledHere, usageSeen: deps.store.workerUsageSeen, onGone: answerer.gone, onExecutorExit: (ref, exit) => { recordExecutorExit({ store: deps.store, bus: deps.bus }, ref, exit); }, browsers, repo: deps.repo, nobodyAsked, adapters: () => roomAdapters(adapters()), rules: (taskId) => compileMemory(taskId === null ? deps.store : toldFor(deps, taskId), deps.repo), size: () => deps.limits.of(deps.repo).spares, fanOut: () => deps.limits.of(deps.repo).fanOut, bus: deps.bus, onPermission: gate, onAsk: (ref, question, options, signal) => answerer.ask(ref, question, options, signal), forbid: () => null, nativeOwner: (ref, start) => claimNativeAssignment({ store: deps.store, bus: deps.bus }, ref.taskId, start), sessionAuthority: (ref) => nativeSessionRevision(deps.store, ref.taskId), ephemeral: o.db === ':memory:', ...(deps.keepRooms === undefined ? {} : { keepRooms: deps.keepRooms }), jail: jail.value, traced: deps.traced, shared: deps.shared, sessions: deps.store, held: (taskId, line) => { waiting(deps, taskId, line); }, started: deps.started, ranSandboxed: deps.ranSandboxed, sharedRun: deps.sharedRun, restsOn: deps.restsOn, terminalOf: deps.terminalOf, movers: deps.movers, open: openLaunch, goalFiles: (taskId) => goalFilesOfTask(deps.store, taskId), spareModel: assign.modelOn, profile: acting, fast: deps.fast, context: (taskId) => deps.context().filter((s) => s.here === true || taskId === null || !deps.ownContext(taskId)), packs, shown: keptFoldersFor(deps.store), ground: deps.ground, warmth: deps.warmth, weigh: { afterMs: WORKER.weighAfterMs, into: deps.limits.weigh }, fleet: deps.slots, parkAfterMs: o.parkAfterMs ?? WORKER.parkAfterMs, egress: egressOn({ taint, store: deps.store, asker: deps.asker, bus: deps.bus, repo: deps.repo, ...(deps.egress === undefined ? {} : { rules: deps.egress }) }), named: () => namedCheckouts(deps.store), fence: (checkout) => writerFence(checkout, o.fence), sweeper: o.sweeper });
    // The socket must answer before the CLIs have booted (R1): warming runs behind the first turn, never before it.
    if ((o.workers ?? 'none') === 'warm') void pool.warm();
    const runner = createTaskRunner({ ...workerLoginCheck(o, auth, deps), config: deps.config, save: deps.keep, slots: deps.slots, store: deps.store, bus: deps.bus, pool, asker: deps.asker, answerer, curator: deps.curator, assign, quota, repo: deps.repo, limits: () => deps.limits.of(deps.repo), holds: deps.limits.holds, slowed: deps.limits.slowed, judge, nobodyAsked, commandsUnasked: ({ open }) => open !== true && (deps.profile() !== 'manual' || nobodyAsked()), effort: deps.effort, turnMs: o.turnMs, net: o.net, doors: o.doors, ownContext: deps.ownContext, traced: deps.traced, compile: createCompiler({ store: deps.store, bus: deps.bus, repo: deps.repo, ownContext: deps.ownContext }), browse: browseChecksOn(browsers, (ref) => ({ onPermission: (req) => gate(ref, req), onAsk: (question, options) => answerer.ask(ref, question, options) }), deps.repo) });
    return ok({ noPool: '', browse: { sessions, pool, browsers, slots: deps.slots, limits: deps.limits, assign, adapters, bus: deps.bus, channels: (ref) => ({ onPermission: (req, signal) => gate(ref, req, signal), onAsk: (question, options, signal, how) => answerer.ask({ ...ref, ...how }, question, options, signal) }) }, workers: { pool, ...withRooms({ store: deps.store, bus: deps.bus, asker: deps.asker, pool, adapters: roomAdapters(adapters()), repo: deps.repo, traced: deps.traced, quota }, runner), quota, assign, judge, ids: () => adapters().map((a) => a.capability.id), offers: () => offersOf(adapters()), terminals: adapters().filter((a) => a.capability.screen === 'pty' || a.capability.attach).map((a) => a.capability.id), jail: jail.value, browser: async () => adapters().some((a) => a.capability.hostsTools === true) && (await browsers.offered()) } });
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
  readonly suggest: () => SuggestMode; readonly keys: KeyDoor;
};

/** A folder as git has just answered for it, and the news its checkout's recovery left (`merge-stash.ts`). */
type Recovered = Extract<Awaited<ReturnType<typeof recoverMergeCheckout>>, { readonly ok: true }>['value'];

/** A body booted, before the front its loops file through is up. */
export type Body = {
  readonly repo: string; readonly mark: string; readonly store: Store; readonly asker: Asker; readonly curator: Curator; readonly workers: Workers;
  readonly tasks: TaskControls; readonly offer: Offer; readonly segments: FrontOptions['segments']; readonly chatDrive: ReturnType<typeof chatBrowseOption>['chatDrive'];
  /** The loops that file, review and land through the front, after this body's news on it. Once. */
  readonly finish: (front: Front) => Promise<Grown>;
  /** Every loop let go, so the body swapped in after this one is the only one that hears the bus. Nothing drains yet. */
  readonly quiet: () => void;
  readonly stop: () => Promise<void>;
};
type Grown = Body & { readonly goals: Goals; readonly prs: PrRoad };

type Parts = Jailed & { readonly store: Store; readonly asker: Asker; readonly curator: Curator; readonly repo: string };

/** What the workers are handed: the body's own store, bus and asker, the daemon's shared limits, and the box through
 *  which they reach a front that is built after them. */
const workerDeps = (sh: Shell, { store, asker, curator, repo, jail }: Parts): Parameters<typeof bootWorkers>[2] => {
  const { shared, bus, dial } = sh, kept = ownWorkIn(() => store, () => undefined), own = (): Pick<Front, 'traced' | 'shared' | 'started' | 'restsOn' | 'ownContext' | 'terminalOf'> => sh.frontRef.current ?? kept; // an earlier daemon's sessions reopen before there is a front
  return { store, bus, jail, traced: (id) => own().traced(id) && own().ownContext(id), shared: (id) => own().shared(id), ownContext: (id) => sh.frontRef.current?.ownContext(id) !== false, started: (id, as) => { own().started(id, as); }, ranSandboxed: (id, but) => sh.frontRef.current?.ranSandboxed(id, but) !== false, sharedRun: (ids) => sh.frontRef.current?.sharedRun(ids) ?? null, restsOn: (id, on) => own().restsOn(id, on), terminalOf: (ids) => own().terminalOf(ids), movers: shared.movers, askChat: (q, signal) => sh.frontRef.current?.asked(q, signal) ?? Promise.resolve(undefined), loginEvents: shared.bus, asker, curator, config: shared.config, judgeModel: sh.o.judgeModel ?? ((taskId) => (prompt, tokens, ms) => sh.frontRef.current?.aside(taskId)(prompt, tokens, ms) ?? Promise.resolve(err('the chat is not up yet'))), profile: () => dial.profile, dialledHere: () => dial.here, ground: () => groundOf(themeOf(shared.config().theme)), effort: () => dial.effort, fast: () => fastOn(shared.config(), dial.effort), context: () => shared.config().context, egress: egressRulesOf(shared.config().scale), keepRooms: () => shared.config().scale.releaseRooms, repo, slots: shared.slots, limits: shared.limits, warmth: shared.warmth, saved: { ...shared.saved, pin: pinFor(shared.config(), repo) }, save: (patch) => shared.save(patch.pin === undefined ? patch : { pins: { ...shared.config().pins, [repo]: patch.pin } }), keep: shared.save, roles: sh.roles, shadow: sh.shadow };
};

/** Which repo this folder holds now, settled before the card is compiled from its rows (`renew.ts`), then its workers.
 *  Every repo a daemon serves scans itself, warm or cold — evals and tests (workers 'none') scan on request, so their
 *  briefs stay byte-identical. */
const settle = async (sh: Shell, parts: Parts): Promise<Result<{ readonly mark: string; readonly booted: Extract<Awaited<ReturnType<typeof bootWorkers>>, { readonly ok: true }>['value'] }, string>> => {
  const renewed = await renewRepo({ shared: sh.shared.store, store: parts.store, curator: parts.curator, bus: sh.bus, config: sh.shared.config, save: sh.shared.save }, { cwd: sh.o.cwd, repo: parts.repo, scan: sh.o.workers !== 'none' });
  const booted = await bootWorkers(sh.o, sh.auth, workerDeps(sh, parts));
  return booted.ok ? ok({ mark: renewed.mark, booted: booted.value }) : err(booted.error);
};

/** A body on the repo the folder holds now, its claim taken first (`work-owner.ts`): one live owner of a repo's rows.
 *  A failed boot gives the claim back, and so does the body's stop. */
export const bootBody = (sh: Shell, at: Recovered): Promise<Result<Body, string>> =>
  ownedAttachment(sh.shared.store, at.repo === '' ? `folder ${sh.folder}` : at.repo, () => bodyOn(sh, at));

const bodyOn = async (sh: Shell, { repo, announce }: Recovered): Promise<Result<Body, string>> => {
  const { shared, o, folder, bus, dial } = sh; const { config, save } = shared;
  // The store and the card are keyed on `repo`, and the view replays the events by the folder, as the bus stamps them (`boot.ts`).
  const installed = (): readonly WorkerAdapter[] => o.adapters ?? adaptersFor(sh.auth, { planInstalled: planInstallation.binary() !== null });
  // The jail is found once a boot, so filing a line waits on no probe and what its work keeps is what the pool starts it by.
  const jail = detectJailBackend(), store = forRepo(shared.store, repo, folder, () => couldOpen({ jail, repo, adapters: installed }));
  // A card belongs to the repo it was asked in: its own asker on its own bus, so one client's question does not
  // appear — or get answered — in another repo's client (R20 review). Once cards crossed to every client, an answer from
  // another repo's goes to the repo the card lives in (S206), never "closed" for a card still open.
  const { asker, drop: dropAsker } = repoAsker(bus, shared, repo, folder);
  const curator = createCurator(store, bus, repo), steps = stepsOn(repo);
  const settled = await settle(sh, { store, asker, curator, repo, jail }).catch((cause: unknown) => err(toError(cause).message));
  if (!settled.ok) { dropAsker(); void steps.close(); return settled; }
  // A repo set aside here took with it where the dial was set.
  dial.here &&= dialledHere(config(), folder, dial.profile);
  const { mark, booted } = settled.value; const workers = booted.workers;
  // Everything the dial does about shadow, built where the pool and the config file both are (part E item 3).
  const markedHere = (now: Config): Pick<Config, 'dialsHere'> => ({ dialsHere: { ...now.dialsHere, [folder]: dial.here ? dial.profile : '' } });
  const dialled = dialledIn({ store, bus, repo: folder, profile: () => dial.profile, state: sh.shadow, here: () => dial.here, pool: (p) => workers?.pool.dial(p), keep: ({ here }) => {
    // Taken anywhere else, the switch changes what the position does, so it is no longer the one the user set here.
    if (!here) dial.moves += 1;
    dial.here = here;
    return shared.save((now) => ({ fullAuto: [...new Set([...now.fullAuto, folder])], ...markedHere(now) }));
  } });
  const cut = afterRestart(store, bus, repo, { pool: workers?.pool, went: sh.o.went });
  await cut.laidOut;
  // Before anything here can land or undo: a move the last stop cut is finished or let go (`finish-moves.ts`).
  // Never in the way of the repo opening: what could not be read stays in git for the next start.
  const finished = repo === '' ? [] : await oneAtATime(repo, () => finishMoves({ store, bus }, repo)).catch((cause: unknown) => [`moves the last stop cut could not be finished: ${toError(cause).message}`]);
  reviveRooms(workers);
  // **One owner for the dial, and the event rides with the write**, so every client's bar and every running worker's status
  // line follow it. Any other client's move ends what the user set here, back to the same position included.
  const setProfile: TaskControls['setProfile'] = (p, by) => {
    const moved = dial.profile !== p, here = by?.here === true || (dial.here && !moved);
    if (!moved && here === dial.here) return;
    dial.profile = p; dial.here = here; if (moved) dial.moves += 1;
    dialled.set(p);
    // After the dial is written and said, so a raiser that answers for a card taken down reads the new position.
    dialMovedTo({ dial: p, asker, here });
    // A position confirmed is not one moved: `switchedOn` reads `dials` for whether anybody did.
    void shared.save((now) => ({ ...(moved ? { dials: { ...now.dials, [folder]: p } } : {}), ...markedHere(now) })).catch((e: unknown) => { process.stderr.write(`could not save the dial for ${folder}: ${e instanceof Error ? e.message : String(e)}\n`); });
  };
  // **The git card is the dial's**: the offer is the machine's and has no dial of its own, so it is handed the folder's as
  // asked for, live, and `/init`, the composer's line and a task with no pool ask by the same word.
  const offer: Offer = (at, by) => shared.offer(at, { ...by, raisedIn: folder, nobody: nobodyAskedFor(dial.profile) });
  const told = tellsFrom({ store: shared.store, tellers: shared.tellers, repo }, workers);
  const tasks = taskControls(workers, {
    repo, folder, setProfile,
    shadow: dialled.status,
    confirmFullAuto: dialled.confirm,
    // The effort dial (2026-09-25): kept by folder like the dial, and the first `low` asks the fast-mode question once.
    store, bus, dial, setEffort: effortSetter({ folder, asker, config: shared.config, save: shared.save, set: (e) => { dial.effort = e; } }), setFast: fastSetter({ save: shared.save }),
    // …and Briefy's own calls in workers (handoff step 1): kept by folder like the effort, read only through the one reader.
    suggestMode: sh.suggest, setSuggestMode: (m) => shared.save({ suggest: m }),
    noPool: booted.noPool,
    roles: sh.roles,
    installed,
    // Only where the folder itself is the reason. No login and `workers: none` are different problems, and a
    // card offering to make a repo would be the wrong answer to either.
    onNoPool: () => { if (repo === '') void offer(o.cwd); },
    tellAnywhere: told.tell,
  });
  // A checkout whose work has already merged, or whose goal was merged or dropped long enough ago, is pure disk
  // (A14, P15). Reclaimed in the background — a boot must not wait on git for directories nobody is about to
  // read — and again each time work lands. And what lands is looked after (task row 102): a conflict on the way into
  // your branch gets its one fix, and work that landed outside Briefy is said merged (`land-fix.ts`).
  const giveBack = landings({ store, bus, repo, tasks, asker, ...heldRuns(workers) });
  const chat = chatBrowseOption({ repo, store, effort: () => dial.effort }, booted.browse);
  /** What `finish` starts, for the stop: the drains it waits on, and every loop it let go of. */
  let late: { readonly restarting: { readonly stop: () => void }; readonly review: Review; readonly goals: Goals; readonly road: PrRoad; readonly loops: readonly { readonly stop: () => void }[] } | null = null;
  let quieted = false;
  // One list of the things this body subscribed to the bus, so a fifth cannot be added and forgotten — the runner
  // first, before anything below can end a task: each stays as it stands for the next boot (stop means pause).
  const quiet = (): void => {
    if (quieted) return;
    quieted = true;
    late?.restarting.stop(); workers?.runner.stop(); for (const running of late?.loops ?? [giveBack, told]) running.stop();
  };
  let stopping: Promise<void> | undefined;
  // Goal stop aborts its calls and checks; both loops drain cancellation cleanup before storage closes.
  const stop = (): Promise<void> => stopping ??= (async () => {
    quiet();
    // First, so nothing the drains below do moves a branch once it is stopping, and a move under way ends with its row.
    await closeInOrder([
      steps.close, () => booted.browse?.sessions?.stop(), () => closeWorkers(workers), () => late?.review.drain(), () => late?.goals.whenIdle?.(), () => late?.road.drain(),
      dropAsker, async () => { if (o.db === ':memory:') await dropGoalCheckouts(store); },
    ], 'attachment shutdown failed');
  })();
  const finish = async (front: Front): Promise<Grown> => {
    await announce(front); await announceSavedAdapter(config(), folder, store, front);
    if (finished.length > 0) await front.wake(`${EVENT_PREFIX}${finished.join('\n')}`, { routine: true });
    // Your plan or your credit run out: one card, your answer the move (task row 125).
    const spilled = spill({ bus, asker, keys: sh.keys, chat: { candidate: () => front.candidate, list: () => front.list(), say: (line, by) => void front.run(line, by ?? { from: PROGRAM_FROM, sender: 'program' }) }, whenOut: () => shared.config().whenOut, keep: (rule, to) => shared.save((now) => ({ whenOut: { ...now.whenOut, [rule]: to } })) });
    const goals = goalsOf({ store, bus, asker, tasks, dial, repo, jail: workers?.jail ?? 'off', setProfile, ownContext: front.ownContext, workers, movers: shared.movers });
    dial.goals = goals;
    const review = reviewFor({ store, bus, repo, config, asker, ownContext: front.ownContext, plan: tasks.plan, start: tasks.start, reviewerFor: (against) => workers?.assign.roles(against).find((r) => r.role === 'reviewer')?.model ?? '', saved: asReviewMode(config().review) ?? 'on', save: (m) => save({ review: m }), unattended: () => inForce(dial.profile, sh.shadow()) === 'full-auto', settled: (taskId) => { dial.goals?.reviewed(taskId); if (config().scale.subscriptions) rowAgain(store, bus, taskId); } }, workers);
    dial.review = review;
    // After the review loop, which starts again a goal's review or fix an update paused before it ran (S262).
    const restarting = goOn(cut, { store, bus, resume: (id) => tasks.resume(id, undefined, 'briefy'), review: (id) => { dial.review?.recover(id); }, refile: (id) => dial.review?.resumeFiled(id), ...queueAfterRestart(workers, { store, bus, repo }), updated: pausedForUpdate(store), again: front.again });
    // A goal that was running when the daemon stopped is picked back up: nothing else would land or report it. Once what the
    // restart carries on is queued again, so a goal never waits on a task that is about to go on (`goal-rest.ts`).
    goals.resume();
    // Disposition decides what happens to a reviewed task. It subscribes after the review loop, so a
    // fix task is already filed by the time it reads the verdict, and it merges through the same `mergeTask` the
    // developer types — same refusals, same dirty-checkout guard, nothing new that can reach outward.
    //
    // **The asker rides with it**: a merge briefy decides on its own is the one the user most wants a
    // rule to hold, and with no card to raise "don't merge to main without my permission" would have nothing to do but
    // refuse it. Same table as a worker's `git merge`, same card.
    // **On GitHub, full-auto publishes**: push, PR, and the watch takes it to merged; elsewhere it merges here.
    const road = createPrRoad({ store, bus, asker, curator, cwd: o.cwd, repo, publishing: publishingDoor(folder), ...(o.gh === undefined ? {} : { gh: o.gh }), dial: () => dial.profile, auto: () => inForce(dial.profile, sh.shadow()) === 'full-auto', start: tasks.start, front, worker: () => workers?.assign.roles('').find((r) => r.role === 'worker')?.model ?? '' });
    const disposition = createDisposition({ store, bus, pick: (text, options) => asker.ask(text, options, { dialTakes: true }), cwd: o.cwd, repo, profile: () => inForce(dial.profile, sh.shadow()), shadowed: () => sh.shadow() === 'shadow', merge: road.merge, reviewerFor: (against) => workers?.assign.roles(against).find((r) => r.role === 'reviewer')?.model ?? '', resume: tasks.resume, join: tasks.join });
    dial.disposition = disposition;
    // **The loop that ends re-explaining**: one subscriber, so nothing that emits a rejection, a review, a `/tell` or a
    // reversal has to know it exists. It proposes; the user's `y` keeps.
    const loop = createLoop({ store, bus, curator, asker, repo, quiet: () => nobodyAskedFor(dial.profile) });
    dial.loop = loop;
    late = { restarting, review, goals, road, loops: [goals, review, disposition, loop, road, giveBack, told, spilled] };
    return Object.assign(body, { goals, prs: road });
  };
  const body: Body = { repo, mark, store, asker, curator, workers, tasks, offer, segments: segments(o.cwd, store, repo), chatDrive: chat.chatDrive, finish, quiet, stop };
  return ok(body);
};
