// The resident process (R25): owns the front, the store and the bus; clients only speak RPC and read events.
import { learning, startLearning } from './browser/learn.js';
import { stopper } from './daemon-stop.js';
import { rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import type { EventBus, Stamped } from './core/events.js';
import { homeUnusable, makeHome, paths, socketAnswers, socketTooLong } from './core/paths.js';
import { homeSocketTooLong } from './workers/scratch.js'; import { seeNamed } from './workers/named-folders.js'; import { judgeEnvNames, learnKeptOut } from './workers/kept-out.js'; import { seeYours } from './workers/pool-shared.js';
import { ok, type Result } from './core/result.js';
import { claimHome } from './claim.js';
import { isOurDaemon, living } from './pid.js';
import { attachRepo, bootShared } from './harness/boot.js';
import { ownCheckLane } from './harness/check-lane.js'; import { heldIn, ON_YOUR_ANSWER } from './harness/held-work.js'; import { menuFor, openChats } from './clients/menu-bar.js'; import { stopHandler } from './harness/daemon-stop.js'; import { lastWent, clearStopped, markStopped } from './core/stop-mark.js'; import { TERMINAL_CLIENT } from './core/hello.js';
import { machineLoad, machineMemory } from './harness/pressure.js';
import { asking, catalogPath, loadDiscovered, serveDiscovery } from './harness/discovery.js';
import { loadPriced, pricesPath, pricing } from './harness/pricing.js';
import { fanOut, router, serve, watchLoop, type Route, type Wire } from './harness/serve.js';
import { offersOf } from './harness/hello.js';
import { onceIn, type Once } from './harness/once.js';
import { cardsGrace } from './harness/cards-left.js';
import { pruneWorktreeRoots } from './workers/worktree.js'; import { withOrigin } from './workers/repo-origin.js'; import { installsWith } from './workers/kept-install.js'; import { freshIn } from './harness/throwaway.js';
import { chatWindows } from './harness/chat-start.js'; import { foldersNear } from './harness/folders.js'; import { projectRoutes } from './harness/project-create.js';
import { closeRepos, createRepos } from './harness/repos.js'; import type { Handler } from './harness/taking.js'; import { phoneCuts, RENEW } from './clients/phone-renew.js'; import { phoneKeys } from './clients/phone-keys.js';
import { goOnEverywhere } from './harness/restart.js';
import { firstRun } from './harness/first-run.js';
import { keepAwake, type Awake } from './harness/awake.js'; import { lidHold } from './harness/lid.js';
import { keepUpMarks } from './harness/up-marks.js';
import { saySwept, sweepGone, sweptLine } from './harness/gone.js';
import { logRoomHomes } from './workers/room-homes.js';
import { holdersAtBoot, keeperFiles, keeperRoots, type Holders } from './workers/keeper-identity.js';
import { afterBoot, clearRunFiles, trimLogs } from './harness/earlier-life.js'; import { keepTrimming } from './harness/kept-retention.js';
import { clearOldLogins } from './workers/login-sweep.js';
import { savedThreads } from './providers/codex-saved.js'; import { sweepCliTemp } from './workers/cli-temp.js'; import { readyTurns } from './workers/jail-turn.js'; import { sweepMcpConfigs } from './workers/own-config.js'; import { cursorHook } from './workers/cursor-own.js'; import { lentBack } from './workers/lent-entry.js'; import { leftInKimi } from './workers/kimi-own.js'; import { dropCodeHostBundle } from './workers/code-host-door.js'; import { archiveLeftOpen } from './providers/codex-installed.js';
import { setRightOnce } from './memory/old-lines.js'; import { sayMovedOnce, sayRulesToldOnce } from './memory/dialog-rules.js';
import { startRelayDial } from './harness/relay-dial.js';
import { watchRelay } from './harness/relay-keys.js';
import type { PhoneDoors } from './core/sealed-tokens.js';
import { phoneReads, phoneRoute, startPhones, type PhoneReads } from './harness/relay-phones.js';
import { onConfigNote, readConfig } from './core/config.js';
import { sayOwnWorkOnce } from './core/own-work.js';
import { exitCodeAtStop } from './harness/safe-update.js';
import { importedBy } from './memory/portable.js';
import { phoneAttaches } from './harness/phone-attach.js';
import { phoneModels } from './harness/phone-models.js';
import { log } from './core/log.js';
import { moveHome } from './core/runtime.js';
import { logTasks } from './core/task-log.js';
import { guardCrashes } from './core/crash.js';
import { closeSlack, ensureSlack, slackDepsOf } from './clients/slack.js';
import { IDLE_MS, idleServer, type Holds } from './harness/idle.js';
import { laterRunning } from './harness/front-actions.js';
import { reconcileRepoKeys } from './harness/repo-reconcile.js';
import { probeStuck, sameKey } from './core/same-path.js';import { plural } from './core/words.js';
import { extensionId, openExtensions, openFirefoxDebugging, openInspect, openSafariApp, registerForThisMachine, safariInstalled, STORE_ID } from './clients/browser-host.js';
import { defaultBrowser } from './browser/default-browser.js';
import { buildStamp, runningVersion, upgradeWith } from './harness/install.js'; import { startUpdatePill } from './clients/update-pill.js'; import { followAgents } from './clients/agent-news.js';
import { updateNotice } from './clients/update-notice.js';
import { browserLink, startBrowserLink } from './clients/browser.js';
import { RELOAD_GRACE_MS } from './clients/browser-wire.js';
import { createDoorChrome, createOwnChrome, openDoor } from './browser/backend-chrome.js';
import { doorStep, LOAD_WAIT_MS, startBackends } from './browser/backend.js';
import { findChrome, installedIn, liveProfiles } from './browser/chrome-find.js';
import { unpackExtension } from './browser/page-scripts.js';
import { waitingNow } from './browser/read.js';
import { join } from 'node:path';
import { connect } from './ui/client.js';
import { startRecorder } from './browser/sessions.js';
import { odiffOn } from './browser/pixels.js';
import { closeSites, openSites } from './browser/sites.js';
import { SITES_DIR } from './browser/sites-repo.js';
import { reapEarlierLife, reapOnEnd, workingDaemon } from './workers/reap.js';
import { sweepEvery } from './workers/owned.js'; import { peerReader } from './workers/peer.js';
import { ownChildren } from './workers/owner-mark.js';
import type { Config } from './core/config.js';
import { taskIn, type Store } from './memory/store.js'; import { pendingTimers, timersHolding } from './providers/timers-said.js';
import { endLeftTurns } from './memory/left-turns.js';
import { SHUT_UNDER } from './harness/turn.js';

/** How long a repo folder has to answer an `opendir` at boot before it is stepped around. Long enough that a
 *  cold spinning disk is not called stuck, short enough that one dead folder does not delay the boot. */
const STUCK_PROBE_MS = 1500;

/** Every repo path the boot is about to resolve or open: the config's repo lists, the store's repo marks, and
 *  each task's repo and checkout — the set `probeStuck` checks before reconcile, sweep or attach touches any. */
const repoPaths = (store: Store, c: Config): readonly string[] => {
  const [keys, tasks] = [store.repoKeys(), store.tasks()];
  return [
    ...c.repos, ...c.archived, ...c.fullAuto, ...Object.keys(c.roles), ...Object.keys(c.pins), ...c.schedules.map((s) => s.folder),
    ...(keys.ok ? keys.value : []),
    ...(tasks.ok ? tasks.value.flatMap((t) => [t.repo ?? '', t.worktree ?? '']) : []),
  ];
};

/** Where the daemon's own Chrome keeps its profile, under the home (T11). */
const OWN_CHROME_DIR = 'chrome';
/** Why a task on the notebook is failed at boot, and the notebook leaves the repo list (T35). */
const NOTEBOOK = 'Briefy writes its own site modules now; the sites repo is its notebook, not a repo of yours';

const CLIENT_GRACE_MS = 30_000;
type Started = { readonly route: Route; readonly onEvent: (l: (e: Stamped) => void) => () => void; readonly onClientGone: () => void; readonly offers: () => readonly string[]; readonly opened: () => void; readonly once: Once; readonly grace: (ms: number) => number; readonly awake: Awake; readonly holds: () => Promise<Omit<Holds, 'clients'>>; readonly touch: (folder: string) => void; readonly stop: () => Promise<void> };

/** `standing`: how many clients stand in a folder now — what keeps its attachment from going idle; `windows`: how many
 *  people's terminals are connected, what a stop says of them (`daemon-stop.ts`). */
const start = async (standing: (folder: string) => number, windows: () => number): Promise<Result<Started, string>> => {
  // The person's environment as it started this daemon: a value of it no worker is given is a secret wherever it shows.
  await Promise.all([makeHome(), learnKeptOut(), seeYours(), readyTurns()]);
  // What an earlier life left that this one makes again (row 86): an older Briefy's terminal FIFOs, launchers, sockets and door
  // tokens — before this life has made any, past the single-daemon guard — and logs grown past their cap.
  trimLogs([paths.log, paths.clientLog]);
  const keeper = await holdersAtBoot({ tolerant: (await readConfig(paths.config)).scale.holderTolerant, log });
  if (!keeper.ok) return keeper;
  await clearRunFiles(paths.home, keeperFiles(keeper.value));
  // Where the daemon was started is the first repo it serves, and nothing more: it moves to its own home the
  // moment that folder is known, because it outlives the folder. Once that folder is deleted, every child spawned
  // without a `cwd` of its own — the offer's probe, `git status` on a temp store — dies on `Unable to read current
  // working directory`, which reads as a macOS privacy refusal.
  const cwd = moveHome(paths.home);
  // What the public price list said the last time (task row 63): every model the dated table has not met is priced
  // from it, before the first candidate list is drawn; fetched again behind the boot once it is a day old.
  await loadPriced(pricesPath());
  // No agent is warmed at boot (task row 128): a CLI sat booted for ten minutes after every start, 104 MB that nobody
  // asked for. A line begun in the composer warms one (`draft.begun`), seconds before the task it may file.
  // This host's load and free memory slow new worker starts here, and only here: every other boot states its own
  // (`harness/pressure.ts`).
  // A settings file set aside is said in the log at once, and to the person once there is a bus to say it on.
  const aside: string[] = [];
  let sayAside = (line: string): void => { aside.push(line); };
  const noted = (line: string): void => { log(line); sayAside(line); }; onConfigNote(noted);
  // Read before the listen takes the mark away: a repo attached later still says the user stopped Briefy.
  const went = await lastWent();
  const shared = await bootShared({ cwd, db: paths.db, workers: 'cold', load: machineLoad, memory: machineMemory });
  if (!shared.ok) return shared;
  // The daemon's checks wait in the machine's one line and are weighed into its one budget (`check-lane.ts`).
  ownCheckLane(shared.value); const { bus, asker } = shared.value;
  logTasks(bus, log);
  sayAside = (detail) => { bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail }); };
  // And the folders you named for workers to read, before any jail is built: one refused is said, and stays closed.
  aside.forEach(sayAside); await seeNamed();
  // Which of those values are settings: the chat model's kept answers and your word, then the names not yet answered asked.
  await judgeEnvNames({ store: shared.value.store, yours: async () => (await readConfig(paths.config)).envSecrets, said: (detail) => { log(detail); bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail }); } });
  // Cached lists and, on first native activation, its verified local catalog before any front attaches.
  // The native selection must not depend on discovery that only starts after attachment succeeds.
  await loadDiscovered(catalogPath(), { auth: shared.value.auth, bus, log });
  // Before any repo path is resolved or opened: a synced folder that will not materialise (iCloud `~/Desktop`)
  // hangs realpath, git and opendir on this one thread and froze the whole boot (proof run 12; a repo under `~/Desktop`,
  // 2026-09-27). Every repo path the boot is about to touch is probed with a bounded open, and the ones that do
  // not answer are stepped around — keyed and compared as text, never opened — so one stuck folder cannot freeze
  // the daemon. The blocked probe is left to the thread pool (one per stuck folder), and the boot goes on.
  const stuckPaths = await probeStuck(repoPaths(shared.value.store, shared.value.config()), STUCK_PROBE_MS);
  if (stuckPaths.length > 0) log(`${plural(stuckPaths.length, 'repo folder')} did not answer the filesystem — stepped around: ${stuckPaths.join(', ')}. A synced folder that will not download does this; open it once to fix it.`);
  // Before any attachment exists: every repo spelled the way the disk spells it, so no live reader is re-keyed
  // underneath. A store that cannot be rewritten is still readable, so this is said and the boot goes on (R8).
  const spelled = await reconcileRepoKeys({ store: shared.value.store, config: shared.value.config, save: shared.value.save, log });
  if (!spelled.ok) log(`repo spellings were not reconciled: ${spelled.error} — the store is read as it is`);
  // A folder you left and deleted takes its work with it (rows 3 and 13): before the first attachment resumes a goal and
  // before the power assertion reads which goals are running. One that is only missing keeps it, said once. What a gone
  // folder left under Briefy's home is asked about on a card, or said and kept (`gone-left.ts`): never deleted unasked.
  const gone = await sweepGone({ store: shared.value.store, bus, config: shared.value.config, save: shared.value.save, retired: { path: SITES_DIR, why: NOTEBOOK }, worktrees: paths.worktrees, goalFiles: paths.goalFiles, asker });
  await saySwept({ home: paths.home, bus, log, line: sweptLine(gone, SITES_DIR), away: gone.away, left: gone.left });
  // Your CLIs' sign-ins earlier versions kept (task row 106), lines no agent can act on (task row 114) and rules that held
  // an act: each set right or named once, before any agent or room opens, and said once — in the log and in the chat.
  // What the agent CLI left empty in temp for sessions a stopped daemon ran (`workers/cli-temp.ts`).
  void archiveLeftOpen(savedThreads(shared.value.store, (folder) => chatWindows(shared.value.store, folder))).catch((e: unknown) => { log(`a Codex thread left open stays in your list: ${String(e)}`); }); void sweepCliTemp(); void sweepMcpConfigs(performance.timeOrigin); void lentBack(cursorHook()).then((out) => { if (!out.ok) log(`Briefy’s hook is still in Cursor’s settings, where it does nothing outside Briefy: ${out.error}`); }); void leftInKimi().then((left) => { if (left !== null) log(left); }); const once = [await clearOldLogins({ home: paths.home, store: shared.value.store }), await setRightOnce({ home: paths.home, store: shared.value.store, bus }), await sayMovedOnce({ home: paths.home }), await sayRulesToldOnce({ home: paths.home, store: shared.value.store }), await sayOwnWorkOnce({ home: paths.home })];
  for (const said of once.filter((line): line is string => line !== null)) {
    log(said);
    bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: said });
  }
  // An ended room's home goes a week on (row 82): before any room is revived, so none is read while it goes.
  await logRoomHomes({ store: shared.value.store, vendor: join(paths.home, 'vendor'), log });
  // What is only disk (rows 83 and 86): an earlier daemon's temp folders, workers' plugin downloads, spent tasks'
  // screenshots, old dropped pictures. Nothing reads them, so the boot does not wait. And what checks kept, thirty days
  // after no task's records need it (`kept-retention.ts`): swept now and every day after, a line here when it removes any
  // or cannot read its records, and what went said on each task's record (`task.unkept`).
  void afterBoot({ store: shared.value.store, home: paths.home }).then((lines) => { for (const line of lines) log(line); }); const trimming = keepTrimming({ book: shared.value.store, bus, log });
  // No server outlives its task, and no worker its daemon (`workers/reap.ts`): what an earlier life left in a checkout —
  // listening, or with its parent gone — then each task's servers as it ends. A holder whose pid is unknown may still
  // own processes in the checkouts: none of them is anyone's to stop now.
  void reapLeft(keeper.value);
  // And no process Briefy started outlives its owner — a past daemon, a test run, an eval (`workers/owned.ts`).
  // And kept, so a later reader knows when this daemon was down (`up-marks.ts`): its boot, the slots this life starts
  // with, then a beat every ten minutes — before any repo attaches, so no resumed task moves the slots ahead of it.
  sweepEvery(log); const up = keepUpMarks({ bus, slots: shared.value.slots });
  // And no turn a killed daemon left open stays open (`memory/left-turns.ts`): ended here, before this life begins one.
  const leftTurns = endLeftTurns(shared.value.store, bus, SHUT_UNDER);
  if (!leftTurns.ok) log(`the turns the last daemon left open could not be ended: ${leftTurns.error.message}`);
  reapOnEnd({ bus, worktreeOf: (id) => taskIn(shared.value.store, id)?.worktree ?? null, log });
  const first = await attachRepo(shared.value, { cwd, db: paths.db, workers: 'cold', went });
  if (!first.ok) {
    await shared.value.close();
    return first;
  }
  // Every sign-in asked what it offers, off the boot's path: the picker opens from the file and grows when this
  // lands, which the bus says. Asked again whenever the list is read on a catalog over an hour old (`withRepos` below),
  // and on age alone, with nobody reading it, or a quiet daemon keeps a list days old. A `/role` pick waits on this one
  // refresher too.
  const models = asking({ auth: shared.value.auth, bus, file: catalogPath(), log, picks: { config: shared.value.config, save: shared.value.save } });
  models.now();
  const served = serveDiscovery(models);
  const priced = pricing({ file: pricesPath(), log, on: () => shared.value.config().update.prices });
  priced.ifStale();
  // Other repos attach when a client walks in, unless an update paused work there (A8).
  // The first run (task row 54): the dry run — a repo of its own under the home, attached with a scripted worker —
  // its calls, and the one-time tips.
  // A new checkout whose lockfile no kept install matches is installed by Briefy, in the jail (`kept-install.ts`).
  installsWith(freshIn); const welcome = firstRun({ shared: shared.value, first: first.value, home: paths.home, repos: () => repos });
  // The machine stays up while a goal does, and the fleet is never handed a wall to wake somebody about.
  const awake = keepAwake({ bus, store: shared.value.store, away: new Set(gone.away.flatMap((a) => a.goals)), lid: lidHold(paths.home) });
  // A repo nobody stands in, with no work, no task waiting for a slot and no schedule due, lets go of its attachment
  // after the daemon's own wait (`idle.ts idleRepos`); the next attach boots it again.
  const idle = { afterMs: IDLE_MS, holds: (folder: string) => ({ clients: standing(folder), working: awake.holdingIn(folder), timers: timersHolding(shared.value.store, { folder, now: Date.now() }) }) };
  const repos = createRepos({ shared: shared.value, boot: { db: paths.db, workers: 'cold', went }, first: first.value, cwd, bootFor: welcome.bootFor, idle });
  welcome.start();
  // Each repo an update paused work in boots and resumes its own rows.
  goOnEverywhere(shared.value.store, { of: repos.of, attach: repos.attach }, log);
  // A newer Briefy (T30 row 3): the release asked as a window opens and every hour; an install updates itself and the
  // daemon restarts onto it at its next safe point (2026-10-13); the status line's pill says where it stands (2026-12-11).
  const news = followAgents({ bus, on: () => shared.value.config().update.check, changed: () => { pill.settle(); } });
  const pill = startUpdatePill({ agents: news, say: (detail) => { bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail }); }, config: shared.value.config, save: shared.value.save, version: runningVersion, how: () => upgradeWith(), emit: (shown) => bus.emit({ type: 'update.changed', shown }), check: (doubted) => notice.check(doubted) }), notice = updateNotice({ config: shared.value.config, save: async (patch) => { await shared.value.save(patch); pill.settle(); }, version: runningVersion, restart: () => { void update.request(); }, phase: pill.phase, log });
  const { route, update } = router(repos, { starts: { hold: shared.value.hold, waiting: (taskId) => shared.value.slots.positionOf(taskId) > 0 }, update: { rolling: () => shared.value.config().scale.rollingUpdate, roomsHold: () => !shared.value.config().scale.releaseRooms } });
  notice.watch();
  // Every repo at once (§0e 13.8), and the folders beside them (31.2a): the two calls that span attachments,
  // answered by the daemon itself because no one attachment owns the answer.
  const known = (): readonly string[] => [...shared.value.config().repos, ...repos.all().map((b) => b.repo)];
  // A Map, not an object: a plain one inherits `Object.prototype`, so a method named `toString` or `constructor`
  // found a value here, skipped `route` entirely, and was invoked as if it were a handler. The reply then
  // carried neither a result nor an error — a bare `{"id":N}`, which every client of this wire reads as a
  // *successful* call returning nothing (R25, R27).
  const spanning = new Map<string, (...asked: Parameters<Handler>) => Result<unknown, string> | Promise<Result<unknown, string>>>([
    ['repos.list', () => withOrigin(repos.rows())],
    // …and, for a phone (2026-11-24), where a new project may go and the folder made there, added as `/repo add` adds one.
    ['folders.list', () => ok(foldersNear(known()))], ['daemon.held', () => ok(heldIn(repos.all()))], ['daemon.timers', () => ok(pendingTimers(shared.value.store, Date.now()))], ['daemon.stop', stopHandler({ mark: () => markStopped(), windows })], ...projectRoutes({ known, adopt: (folder) => repos.attach(folder, { adopt: true }) }),
    // `briefy memory import` while the daemon runs (one writer).
    ['memory.import', (params) => importedBy(shared.value.store, bus, params)],
  ]);
  const withRepos: Route = (method, params) => {
    // A client reading the model list — at attach, and each time the picker opens — is when a vendor's new model
    // is wanted: a catalog over an hour old is asked again behind this answer, and the bus redraws the picker.
    if (method === 'front.list') {
      models.ifStale(); priced.ifStale();
    }
    const answer = spanning.get(method);
    return answer === undefined ? (welcome.routes.get(method) ?? route(method, params)) : (...asked) => Promise.resolve(answer(...asked));
  };
  const commands = onceIn(shared.value.store), cuts = phoneCuts({ repos, store: shared.value.store, bus }), cards = () => [asker, ...shared.value.askers].flatMap((a) => a.pending());
  const keys = phoneKeys({ store: shared.value.store, ask: asker.ask, cards, changed: () => { bus.emit({ type: 'settings.changed', what: '/settings' }); }, log });
  const dial = dialRelay(bus, cuts.route(phoneAttaches(withRepos, { rows: repos.rows, attach: repos.attach })), commands, { ...phoneReads({ store: shared.value.store, archived: () => shared.value.config().archived, cards }), doors: shared.value.store, keys });
  // The paired Chrome's door (T3): listening from boot where a token is kept, so the extension is back on its own.
  // The side panel's seat (T10): a client of this daemon's own socket, opened when a panel says hello.
  // A Chrome of the daemon's own (T11): the fallback when no extension is on the socket, launched on the first
  // call that needs it — on a profile under this home, so a login is kept — and picked by `browser/backend.ts`.
  const own = createOwnChrome({ binary: findChrome, profile: join(paths.home, OWN_CHROME_DIR), log, changed: () => { browserLink()?.refresh(); } });
  // The person's own browser through its debug door (T44): adopted by the port file its toggle writes, never
  // launched; the picker takes it before any question when the door is open.
  const door = createDoorChrome({ profiles: liveProfiles, log, allowMs: LOAD_WAIT_MS, changed: () => { browserLink()?.refresh(); } });
  // The binary carries its extension — a binary install has no checkout to build one in: written under the home
  // before anything reads it (`browser/page-scripts.ts`); a checkout's build is read where it is.
  const unpacked = unpackExtension();
  if (!unpacked.ok) log(unpacked.error);
  // Whether the extension is loaded already, for the step a card spells: reload it, switch it on, or load this folder.
  const extension = await extensionId();
  const browser = await startBrowserLink({ config: shared.value.config, save: shared.value.save, bus, log, register: () => registerForThisMachine(paths.home, log, { asked: true }), home: paths.home, doors: shared.value.store, installed: () => (extension === null ? null : installedIn({ folder: extension, store: STORE_ID })), front: () => connect(paths.socket), own: own.tabs, door: () => door.browser(), doorTabs: door.tabs, waiting: waitingNow, openExtensions, used: defaultBrowser, openFirefox: openFirefoxDebugging, openSafari: openSafariApp, safari: safariInstalled, graceMs: RELOAD_GRACE_MS });
  startBackends({ extension: browserLink, own, door: { chrome: door, open: async () => (await openDoor(liveProfiles())) !== null, step: (o) => doorStep(o.open ? openInspect() : (liveProfiles()[0]?.browser ?? '')) }, config: shared.value.config, save: shared.value.save });
  // The extension pairs itself (T33): the host the browser runs to hand it the key, registered on every start.
  await registerForThisMachine(paths.home, log);
  // Learning (2026-09-24): `/learn` and the idle pass, which does nothing until the config says the person asked.
  startLearning({ config: shared.value.config, save: shared.value.save, store: shared.value.store, binary: findChrome, log });
  // The Slack door (plan step 2c): open where its tokens are kept and a folder was connected; nothing otherwise.
  void ensureSlack(slackDepsOf(shared.value.store, log));
  spanning.set('browser.key', browser.key); spanning.set(RENEW, cuts.renews(dial.renew)); spanning.set('phone.remove', keys.remove);
  spanning.set('browser.pair', browser.pair);
  // The user's own browsing as the test suite (T7): recorded on their word, kept on the store, replayed at a
  // run task's report; pictures only where the machine can compare them.
  const sessions = startRecorder({ link: browserLink, store: () => shared.value.store, bus, shots: () => odiffOn() !== null, log });
  // The notebook (T8, compiled since T35): the site modules the daemon renders from the store's flows — no
  // attachment, no task, no worker (#79).
  const sites = await openSites({ store: () => shared.value.store });
  if (!sites.ok) log(sites.error);
  const menu = menuFor({ home: paths.home, log, held: () => heldIn(repos.all()), cards: () => cards().length, answer: ON_YOUR_ANSWER, chats: openChats((l) => bus.subscribe(l)) }); // the Mac's menu bar
  return ok({
    route: withRepos,
    onEvent: (l) => bus.subscribe(l),
    onClientGone: () => asker.denyAll(), offers: () => offersOf(shared.value.config().scale), opened: () => { void notice.check(); }, once: commands, grace: (ms) => cardsGrace({ ...shared.value.config(), relay: dial.relay() ?? shared.value.config().relay }, ms),
    awake,
    // The file is read first: what holds the daemon is then asked at the moment it decides.
    holds: async () => ({ schedules: await repos.scheduled(IDLE_MS), working: awake.holding() || laterRunning().length > 0, waiting: shared.value.slots.state().waiting + shared.value.slots.reviews().waiting, phone: dial.phone(), browser: browserLink()?.status().state === 'connected', learning: learning(), timers: timersHolding(shared.value.store, { now: Date.now() }) }),
    touch: repos.touch,
    stop: async () => {
      dial.stop();
      served();
      closeSites();
      closeSlack();
      sessions.stop();
      await own.stop();
      await browser.stop();
      // Before the attachments go, and whatever else fails: an assertion outliving the daemon is a machine
      // that never sleeps again, with nothing left on it to say why.
      awake.stop(); up(); trimming(); await menu?.stop();
      await closeRepos(repos, shared.value);
    },
  });
};

/** What an earlier life left in the checkouts, stopped and said — none while a holder whose pid is unknown may own it. */
const reapLeft = async (holders: Holders): Promise<void> => {
  if (holders.blind) return;
  const n = await reapEarlierLife(paths.worktrees, undefined, keeperRoots(holders));
  if (n.servers > 0) log(`stopped ${String(n.servers)} server(s) earlier tasks left running in their checkouts`);
  if (n.orphans > 0) log(`stopped ${String(n.orphans)} process(es) an earlier daemon left in its checkouts`);
};

/** The daemon dials its relay when the config names one (M14): out, never in — nothing here listens for a phone.
 *  The config is watched, so `briefy pair` connects a running daemon within seconds. */
const dialRelay = (bus: EventBus, route: Route, once: Once, reads: PhoneReads & { readonly doors: PhoneDoors; readonly keys: Pick<ReturnType<typeof phoneKeys>, 'route'> }): ReturnType<typeof watchRelay> =>
  watchRelay({
    path: paths.config,
    doors: reads.doors,
    log,
    everyMs: RELAY_WATCH_MS,
    start: (relay) => {
      const phones = startPhones({ ...reads, bus, relay, path: paths.config, log });
      log(`relay: dialing ${relay.url} as ${relay.id}`); const dial = startRelayDial({ url: relay.url, id: relay.id, token: relay.daemonToken, phoneToken: relay.phoneToken, sealKey: relay.sealKey, bus, route: reads.keys.route(relay.id, phoneRoute(phoneModels(route), paths.config)), log, once, onWatch: phones.watch });
      return { connects: dial.connects, phone: dial.phone, stop: () => { dial.stop(); phones.stop(); }, cut: () => { phones.stop(); return dial.cut(); } };
    },
  });
const RELAY_WATCH_MS = 5000;

/** A live daemon already owns the socket: connecting succeeds. Then this process must not unlink it. */
const alreadyRunning = async (): Promise<boolean> => (await socketAnswers(paths.socket)).answering;

/** How long a starting daemon waits on one that holds the home and no longer answers: a daemon closing its work after
 *  its socket closed. Inside the client's own wait for a start (`start.ts CONNECT_ATTEMPTS`, 30 s). */
const HANDOVER_MS = 20_000;


/** Claiming the daemon is one step the kernel decides, before the multi-second boot (`claim.ts`). */
const claimed = async (): Promise<boolean> => {
  await makeHome();
  const home = await claimHome({
    lock: paths.lock,
    pid: paths.pid,
    waitMs: HANDOVER_MS,
    answers: alreadyRunning,
    working: () => workingDaemon(paths.worktrees, paths.home),
    daemon: (pid) => living(pid) && isOurDaemon(pid),
    log,
  });
  return home !== null;
};

const main = async (): Promise<void> => {
  // A crash from here on is one stamped line in this log, then an exit that starts the daemon again (`core/crash.ts`).
  guardCrashes('the daemon');
  // The build this daemon runs, stamped as it starts (task row 49). Stamped at the first `status` instead, a pull or
  // an install made before any client asked — a daemon `briefy install`, `briefy socket` or the supervisor started —
  // stamped yesterday's code with today's files, and no client ever replaced it (`freshen.ts`).
  buildStamp();
  // What this daemon starts is its own from here, marked so a later daemon's sweep finds it once this one is gone.
  ownChildren();
  // The client refuses an unusable home before it spawns anything (cli.ts), but a daemon started any other way —
  // `briefy install` under launchd or systemd, `npm run daemon`, the supervisor — reached `mkdir` and died on a
  // raw V8 stack with node's own paths on screen. The same question, asked in the same place as the socket's, and
  // under the same `cannot listen:` prefix a waiting client watches for (bugs.md open 9, R17, 2026-09-05).
  const refused = [homeUnusable(paths.home), socketTooLong(paths.socket), homeSocketTooLong(paths.home)].find((r) => r !== '');
  if (refused !== undefined) {
    log(`cannot listen: ${refused}`);
    process.exitCode = 1;
    return;
  }
  if (await alreadyRunning()) { log('another daemon owns the socket; exiting'); return; }
  if (!(await claimed())) {
    log('another daemon is starting; exiting');
    return;
  }
  const clients = new Map<Socket, Wire>(), peerOf = await peerReader();
  const started = await start((folder) => [...clients.values()].filter((w) => w.repo !== '' && sameKey(w.repo, folder)).length, () => [...clients.values()].filter((w) => w.hello?.client === TERMINAL_CLIENT).length);
  if (!started.ok) {
    log(started.error);
    process.exitCode = 1;
    return;
  }
  const { touch } = started.value;
  started.value.onEvent((e) => { fanOut(clients, e); });
  // The loop watched for as long as the daemon lives: a hold is a line in this log (`serve.ts watchLoop`).
  watchLoop('the daemon');
  await rm(paths.socket, { force: true });
  // A client that leaves mid-card may be restarting: its questions survive a grace period, then count as "no".
  let orphaned: NodeJS.Timeout | null = null;
  const server = createServer((socket) => {
    // A client leaving a folder — moving on, or hanging up — starts that folder's idle clock over.
    const wire: Wire = { repo: '', peer: peerOf(socket), moved: touch, offers: started.value.offers, opened: started.value.opened, once: started.value.once };
    clients.set(socket, wire);
    if (orphaned) clearTimeout(orphaned);
    orphaned = null;
    socket.on('close', () => {
      clients.delete(socket);
      touch(wire.repo);
      if (clients.size === 0) orphaned = setTimeout(() => { started.value.onClientGone(); }, started.value.grace(CLIENT_GRACE_MS));
    });
    serve(socket, started.value.route, wire);
  });
  // With no client, no work and no goal for IDLE_MS the daemon goes (`harness/idle.ts`); the next `briefy` starts it.
  const idle = idleServer(server, { afterMs: IDLE_MS, holds: started.value.holds, exit: () => { shutdown(); }, log });
  server.on('error', (e) => {
    log(`server error: ${e.message}`);
    process.exit(1);
  });
  server.listen(paths.socket);
  // A daemon listens here again: Briefy is no longer stopped on your word (`core/stop-mark.ts`).
  await clearStopped();
  // Every repo Briefy has ever touched left a directory behind, empty once its checkouts went; a machine that
  // has run the evals a few times has thousands (R27 session). Swept here so the leak heals itself.
  const swept = await pruneWorktreeRoots();
  if (swept > 0) log(`swept ${String(swept)} empty worktree directories`);
  log(`listening on ${paths.socket}${started.value.awake.holding() ? ' · holding this machine awake for a goal already running' : ''}`);
  const shutdown = stopper({
    socket: paths.socket,
    listening: () => server.listening,
    close: () => { idle.stop(); server.close(); for (const socket of clients.keys()) socket.destroy(); },
    work: () => started.value.stop(),
    leave: async () => {
      await Promise.all([rm(paths.socket, { force: true }), rm(paths.pid, { force: true }), dropCodeHostBundle()]);
      process.exit(exitCodeAtStop());
    },
    log,
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
};

await main();
