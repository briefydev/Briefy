// `briefy doctor` (phase 3): everything that has to be true before a task can run, checked in one place and said
// in one line each. No model is asked anything — this is the machine talking about itself.
import { ghAttaches } from './pr-video.js';
import { hasDrawtext, hasFfmpeg } from './pr-film.js';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { otherCopy, runningFrom, runningVersion, upgradeWith } from './install.js';
import { newer } from '../core/update-check.js';
import { runtimeName } from '../core/runtime.js';
import { browserInstalled } from '../workers/browser.js';
import { access, readdir, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { readConfig, type Config } from '../core/config.js';
import { SQLITE_NAME } from '../memory/db.js';
import { homeUnusable, paths, socketAnswers, socketTooLong } from '../core/paths.js';
import { err, tryCatch, type Result } from '../core/result.js';
import { homeSocketTooLong } from '../workers/scratch.js';
import { footprint, heldTable, type Held } from '../workers/owned.js';
import { openStore, SCHEMA_VERSION } from '../memory/store.js';
import { holdsPlan, planStatus } from '../providers/chatgpt-plan.js';
import { detectAuth, keyIn, type AuthStatus } from '../providers/auth.js';
import { availableLogins, nativeSignIn, roleLogins, type LoginRow } from '../providers/native-chat.js';
import { KEYS } from '../providers/keys.js';
import { CHAT_ON_KEY, CHAT_UNCHOSEN, NO_INSTALLED_CHAT, PLAN_LOGIN, PLAN_LOGIN_ONLY, SIGN_IN_THEN, SIGN_IN_WAYS } from '../providers/logins.js';
import { listed, loadCatalog } from '../providers/catalog.js';
import { loadPrices } from '../providers/prices.js';
import { catalogPath, loadDiscovered } from './discovery.js';
import { pricesPath } from './pricing.js';
import { detectJailBackend } from '../workers/jail.js';
import { workerGit } from '../workers/env.js';
import { declaredChecks, LOOP_REMOVED } from './checks.js';
import { countStalls, STALL_WINDOW_MS } from '../core/stalls.js';
import { answersLine, probeTerminal } from '../engine/terminal-probe.js';
import { capsLine, capsOf } from '../ui/caps.js';
import { foldRow } from '../ui/markdown.js';
import { folderState, repoRoot } from '../core/repo.js';
import { placeSaid, STARTS_HERE } from '../core/refuse-init.js';
import { repoKey, folderKey } from '../core/same-path.js';
import { ownCallsInWorkers, PUBLISHING_SAID, publishingDoor, rolesIn } from '../core/config.js';
import { assignmentInput, type Outcomes } from './assign.js';
import { candidates } from '../providers/index.js';
import { cliInstallation, planInstallation, startingFront, unchosenSaid } from '../providers/front.js';
import { acpInstallation } from '../providers/acp.js';
import { adaptersFor } from '../workers/index.js';
import { pinFor } from './choices.js';
import { sizesUnder, tableRows, type RoleRow } from './roles.js';
import { workerModelOf } from './worker-model.js';

const run = promisify(execFile);

/** `more`: lines printed under the row, at its detail's column — what to do, when one line cannot say it. */
export type Check = { readonly name: string; readonly ok: boolean; readonly detail: string; readonly more?: readonly string[] };

const NAME_WIDTH = 10;

/** The runtime that actually answered, by its own name (§25.90, the flip), and the SQLite everything is stored in:
 *  bun's, the only runtime Briefy runs on (task row 16) — over a checkout's sources or inside the compiled binary. A
 *  runtime without it never gets this far: the store's own import refuses first. */
const runtimeCheck = (): Check => ({ name: 'bun', ok: true, detail: `${process.versions['bun'] ?? '?'} · ${SQLITE_NAME}` });

/** Which copy is answering. `npm link` puts the command in the bin of whichever Node is active, and a link made
 *  from another clone keeps its name — so "I changed the code and nothing changed" is usually two checkouts, not
 *  a bug. Say the one that is running (R27: the owner hit exactly this). */
const installCheck = async (cwd: string): Promise<Check> => {
  const other = otherCopy(cwd);
  return other === null ? { name: 'briefy', ok: true, detail: `${runningFrom()} · ${runtimeName()} · ${process.execPath}${await newerOut()}` } : { name: 'briefy', ok: false, detail: other };
};

/** ` · briefy 0.2.0 is out · <how this copy upgrades>` when the daemon's last check found a newer release (T30) — read
 *  off the config, never fetched here; '' otherwise. */
const newerOut = async (): Promise<string> => {
  const version = runningVersion();
  const s = (await readConfig(paths.config)).update;
  return version !== null && s.check && s.latest !== '' && newer(s.latest, version) ? ` · briefy ${s.latest} is out · ${upgradeWith()}` : '';
};

/** A daemon is running when its socket answers; a socket file nobody answers is the interesting case. */
export const daemonCheck = async (where: Pick<typeof paths, 'home' | 'socket'> = paths): Promise<Check> => {
  // "it starts itself when you run briefy" was printed under a ✓ for homes where it could not start at all — an
  // empty BRIEFY_HOME, one that is a file, a read-only one — and the run after it was a V8 stack. The home is
  // asked about before the socket now, and named, because nothing else can be true without it (bugs #9).
  const unusable = homeUnusable(where.home);
  if (unusable !== '') return { name: 'daemon', ok: false, detail: unusable };
  const tooLong = socketTooLong(where.socket) || homeSocketTooLong(where.home);
  if (tooLong !== '') return { name: 'daemon', ok: false, detail: tooLong };
  const probe = await socketAnswers(where.socket);
  // Not running is not broken: it starts itself. A ✗ here taught people to skim the doctor (§13). No socket file at all
  // is the plain "not started yet", said without the system's own `connect ENOENT <path>` inside a green row
  // (first-time walk, 2026-11-28); a socket file nobody answers keeps its reason, which is the interesting case.
  const why = probe.answering || !existsSync(where.socket) ? '' : ` (${probe.reason})`;
  return { name: 'daemon', ok: true, detail: probe.answering ? `answering on ${where.socket}` : `not running yet${why} — it starts itself when you run briefy` };
};

/** The plan login, in its CLI's own words (its `auth status`, task row 106): Briefy never reads the login itself, so it
 *  says what the CLI says — how it signed in, on which plan — and nothing it cannot know, such as when a token lapses. */
const planLogin = (auth: AuthStatus): string => (auth.sessionLogin ? `${PLAN_LOGIN}${auth.sessionHow === null ? '' : ` (${auth.sessionHow})`}` : '');

/** What each sign-in itself listed the last time the daemon asked (2026-09-16), and when — the row a person
 *  reads when a model they see in a vendor's own picker is not in ours: nothing here means no daemon has asked
 *  yet, and a date means the list is that old. */
const offered = async (): Promise<Pick<Check, 'more'>> => {
  const known = await loadCatalog(catalogPath());
  const counted = listed(known).map(([family, models]) => `${family}: ${models.join(' ')}`);
  // The public price list beside it (task row 63): what prices a model the dated table has not met, and how old it is.
  const priced = await loadPrices(pricesPath());
  const list = priced.at === '' ? [] : [`prices of ${String(Object.keys(priced.models).length)} models from ${priced.from}, fetched ${priced.at}`];
  return counted.length === 0 ? { more: [UNASKED] } : { more: [`each sign-in's own list, asked ${known.at}:`, ...counted.map((line) => `· ${line}`), ...list] };
};

/** **Before any daemon has asked a sign-in, the rows name Briefy's built-in list** (walk 2, 2026-11-28: a fresh home's
 *  doctor said `sonnet-5` and `haiku-4-5` where the first task ran `sonnet-5-5`): the doctor asks no sign-in itself, so it
 *  says the names are not the sign-in's yet, and when they will be. */
const UNASKED = 'the model names above are Briefy’s built-in list — the first time briefy starts, it asks your sign-in for its newest ones';

/** Whether Briefy holds its own ChatGPT plan (task row 106), and which vendors' API keys it keeps sealed (task row 109) — asked of
 *  the store without opening any of them; none before a first run. */
const heldDoors = (repo: string): { readonly plan: boolean; readonly signedIn: boolean; readonly keys: ReadonlySet<string>; readonly outcomes: Outcomes } => {
  const empty = { plan: false, signedIn: false, keys: new Set<string>(), outcomes: new Map() };
  if (!existsSync(paths.db)) return empty;
  const store = openStore(paths.db, undefined, { reading: true });
  if (!store.ok) return empty;
  const outcomes = store.value.taskOutcomes(repo);
  const held = { plan: holdsPlan(store.value), signedIn: planStatus(store.value).signedIn, keys: new Set(KEYS.filter((k) => store.value.hasDoor(k.door)).map((k) => k.vendor)), outcomes: outcomes.ok ? outcomes.value : new Map() };
  store.value.close();
  return held;
};

/** Your own API keys, each where it comes from and whether you switched it off (task row 109): your shell's wins. */
const keysFound = (auth: AuthStatus, config: Config, sealed: ReadonlySet<string>): readonly string[] =>
  KEYS.flatMap((k) => {
    const shell = keyIn(auth, k.vendor) !== null;
    if (!shell && !sealed.has(k.vendor)) return [];
    return [`your ${k.name} (${shell ? `your shell's ${k.env}` : 'sealed in Briefy'}${config.keys[k.vendor] === 'off' ? ', switched off — /key on' : ''})`];
  });

type HeldDoors = ReturnType<typeof heldDoors>;
/** The ChatGPT plan Briefy keeps itself (`briefy login chatgpt`), only where it keeps one: on every other machine the
 *  row read "sealed ChatGPT plan: not signed in (separate from the private profile)" to a first day that never asked. */
const keptPlan = (held: HeldDoors): string => (held.plan ? `ChatGPT plan kept in Briefy: ${held.signedIn ? 'signed in' : 'lapsed — briefy login chatgpt signs in again'}` : '');
const foundLogins = (auth: AuthStatus, config: Config, held: HeldDoors): readonly string[] => [
  planLogin(auth), keptPlan(held),
  ...keysFound(auth, config, held.keys), auth.ollama ? `Ollama (${String(auth.ollamaModels.length)} models)` : '',
  ...auth.endpoints.map((e) => `an endpoint of yours: ${e.name} at ${e.url}`),
].filter((f) => f !== '');

/** A role that runs another model on smaller tasks (`roles.ts withSizes`), said under its row in the words `/model` says
 *  it in (`roles.ts sizesUnder`): the row names what big work runs on, and the doctor named one model where a small task
 *  ran another (first-time walk, 2026-11-28). */
const sizeLines = (row: RoleRow | undefined): readonly string[] => { const said = row === undefined ? '' : sizesUnder(row); return said === '' ? [] : [`  ${said}`]; };

const selectedLogins = async (statuses: readonly LoginRow[], found: readonly string[], rows: readonly RoleRow[] = []): Promise<Check> => {
  const listed = (await offered()).more ?? [];
  const ready = statuses.every((s) => s.ready);
  const more = [...statuses.flatMap((s, i) => [`${s.ready ? '✓' : '✗'} ${s.line}`, ...sizeLines(rows[i])]), ...found, ...listed];
  return { name: 'models', ok: ready, detail: ready ? 'selected routes are signed in' : 'selected routes need attention', more };
};

/** Assemble the existing role selector without booting a front, warming workers or saving a choice. */
const doctorRoles = async (config: Config, auth: AuthStatus, place: { readonly cwd: string; readonly repo: string; readonly outcomes: Outcomes }): Promise<{ readonly rows: readonly RoleRow[]; /** The chats offered here, chosen or not, by their rows' ids. */ readonly chats: readonly string[] }> => {
  const { cwd, repo, outcomes } = place;
  const folder = folderKey(cwd, repo), ownCalls = ownCallsInWorkers(config, folder);
  const cli = cliInstallation(), acp = acpInstallation();
  if (ownCalls) await Promise.all([cli.ready(), planInstallation.ready(), acp.ready()]);
  const available = candidates(auth, { cwd, prefix: '', tools: [], dispatch: () => Promise.resolve(err('diagnostics do not dispatch tools')), ownCalls: () => ownCalls, planChat: () => config.planChat, cliBin: cli.binary, planBin: planInstallation.binary, acpBin: acp.binary });
  const front = startingFront(available, ownCalls ? rolesIn(config, folder)['front'] ?? null : config.front, { ownCalls })?.candidate.id ?? '';
  const adapters = adaptersFor(auth, { ownCalls, planInstalled: planInstallation.binary() !== null });
  const parked = KEYS.filter((k) => config.keys[k.vendor] === 'off').flatMap((k) => [k.worker, ...(k.cli === undefined ? [] : [k.cli])]);
  const input = assignmentInput({
    chosen: () => rolesIn(config, folder), front: () => front, fronts: () => available.map((c) => c.id),
    workerModel: () => workerModelOf(config, folder), adapters, outcomes: () => outcomes,
  }, '', pinFor(config, repo), parked);
  // **A worker row that names nothing is not a missing route** (first-run walk, 2026-11-16): the task goes to the
  // installed adapter assignment sends it to, so that one's sign-in is what is checked, on the model it runs at each
  // size (`roles.ts tableRows`, the table every surface reads). Left empty it read `✗ worker: none — no route available`; filled with the bare
  // adapter it named no model, while the tester and reviewer rows above were read against no writer at all.
  return { chats: available.map((c) => c.id), rows: tableRows(input) };
};

/** A front row with no model on it: none chosen, or the stand-in that answers where none is signed in. */
const NO_FRONT: readonly string[] = ['', 'none:no-model'];
/** No chat model, and the step to one, said under the rows. With own calls on (the default since 2026-11-16) the chat
 *  runs in a CLI ready on its own login: where one is offered, the first line chooses it; where none is, why, and the
 *  two ways on. With them off, a machine whose one sign-in is its coding CLI's plan has the owner's switch, off until
 *  said, and "no route available" named no way to it. */
const chatStep = (rows: readonly RoleRow[], auth: AuthStatus, at: { readonly config: Config; readonly folder: string; readonly chats: readonly string[] }): readonly string[] => {
  if (!NO_FRONT.includes(rows.find((r) => r.role === 'front')?.model ?? '')) return [];
  if (ownCallsInWorkers(at.config, at.folder)) return [at.chats.length > 0 ? unchosenSaid(at.chats) : NO_INSTALLED_CHAT];
  return auth.sessionLogin && !at.config.planChat ? [PLAN_LOGIN_ONLY] : [];
};
/** The two rows that carry the chat's model: the chat itself, and the supervisor, which follows it (`roles.ts decided`). */
const unchosenRow = (row: RoleRow | undefined, said: string): LoginRow | null => {
  if (row?.role === 'front') return { ready: true, line: said };
  return row?.role === 'supervisor' && NO_FRONT.includes(row.model) ? { ready: true, line: 'supervisor: follows the chat you choose' } : null;
};
/** **A chat not chosen yet is no fault where an installed CLI can answer it**: the first line chooses, so its rows say
 *  that, ready. They read `✗ front: none:no-model — no route available` and the same for the supervisor, and a first run
 *  on a machine signed in to its coding CLI ended on "fix the ✗ above" with nothing to fix. That CLI's sign-in is still
 *  checked, on the worker row. */
const chatRows = (statuses: readonly LoginRow[], rows: readonly RoleRow[], step: readonly string[]): { readonly statuses: readonly LoginRow[]; readonly step: readonly string[] } =>
  step[0] !== CHAT_UNCHOSEN && step[0] !== CHAT_ON_KEY ? { statuses, step } : { statuses: statuses.map((s, i) => unchosenRow(rows[i], step[0] ?? CHAT_UNCHOSEN) ?? s), step: [] };

export const loginsCheck = async (cwd: string = process.cwd()): Promise<Check> => {
  // The config's endpoints are the daemon's own reading (D18): one whose key is not set is not among the found.
  const config = await readConfig(paths.config);
  const signIn = config.nativeCodex.enabled ? await nativeSignIn({ create: false }) : null;
  if (signIn !== null) {
    if (!signIn.ok) return { name: 'models', ok: false, detail: `Codex · own login — unavailable: ${signIn.error}` };
  }
  const root = await repoRoot(cwd);
  if (!root.ok) return { name: 'models', ok: false, detail: root.error };
  const repo = repoKey(root.value);
  const held = heldDoors(repo);
  const auth = await detectAuth(config.endpoints, { plan: held.plan });
  const available = availableLogins(auth, config, held, signIn ?? undefined);
  // The kept model list the daemon boots from (`discovery.ts loadDiscovered`): without it this process read the dated
  // list alone, and its rows named models no spawn of the daemon's would (an older model of a line for its newest).
  await loadDiscovered(catalogPath());
  const { rows, chats } = await doctorRoles(config, available, { cwd, repo, outcomes: held.outcomes });
  const statuses = await roleLogins(rows, available, { held: held.plan, signedIn: held.signedIn }, ownCallsInWorkers(config, folderKey(cwd, repo)));
  const found = foundLogins(auth, config, held);
  if (rows.some((r) => r.model !== '' && r.model !== 'none:no-model') || held.plan || signIn !== null) {
    const chat = chatRows(statuses, rows, chatStep(rows, auth, { config, folder: folderKey(cwd, repo), chats }));
    return selectedLogins(chat.statuses, [...chat.step, ...found], rows);
  }
  // Which sign-in, which command, which variable — "a coding CLI" left a newcomer to guess (launch audit, M15).
  return { name: 'models', ok: false, detail: 'nothing to run work on — any one of these is enough:', more: [...SIGN_IN_WAYS.map((way) => `· ${way}`), SIGN_IN_THEN] };
};

export const storeCheck = (where: Pick<typeof paths, 'home' | 'db'> = paths): Check => {
  // A home that cannot be made or written has no store in it and never will: without this the row read as
  // "none yet — the first run creates " (an empty BRIEFY_HOME) or as SQLite's own words (bugs #9).
  if (homeUnusable(where.home) !== '') return { name: 'store', ok: false, detail: 'nowhere to keep it — the daemon line above says why' };
  // Before the first run there is no ~/.briefy, so there is no store to open — and SQLite's "unable to open
  // database file" read as a broken install on a machine where nothing is wrong yet (a fresh clone, R27).
  if (!existsSync(where.home)) return { name: 'store', ok: true, detail: `none yet — the first run creates ${where.home}` };
  const store = openStore(where.db, undefined, { reading: true });
  if (!store.ok) return { name: 'store', ok: false, detail: store.error.message };
  const tasks = store.value.tasks();
  const goals = store.value.goals();
  store.value.close();
  return { name: 'store', ok: true, detail: `v${String(SCHEMA_VERSION)} · ${String(tasks.ok ? tasks.value.length : 0)} tasks · ${String(goals.ok ? goals.value.length : 0)} planned work` };
};

/** What a repo with no commit says after its path: a task branches from the last commit, and the first task's card
 *  offers to make the first one (`offer-init.ts`). The row said nothing of it. */
const UNBORN = ' · no commits yet — your first task asks to make the first commit';
const DIRTY = ' · uncommitted changes (a merge will refuse until they are in)';

/** **A folder that is not a repo is where you stand, not something broken** (first-run walk, 2026-11-16). The install
 *  ends on `briefy doctor --brief`, run wherever the install line was — a home folder, almost always — so every fresh
 *  install ended on `✗ repo … is not a git repo` and "fix the ✗ above" in place of "ready" and its next step, and the
 *  row named no step at all. Briefy opens in such a folder and offers to make it a repo, so the row says that — in home
 *  and the places like it, that work asked for there starts a project — or why this folder is no place for one
 *  (`refuse-init.ts placeSaid`), and is a ✗ only where git could not answer (`folderState`). */
const repoCheck = async (cwd: string, git: string): Promise<Check> => {
  const state = await folderState(cwd);
  if (!state.ok) return { name: 'repo', ok: false, detail: state.error };
  if (state.value === 'fresh') return { name: 'repo', ok: true, detail: placeSaid(cwd, homedir()) ?? `${cwd} is not a git repo yet — \`briefy\` opens here all the same, and your first task (or \`/init\`) offers to make it one` };
  const top = await tryCatch(() => run(git, ['-C', cwd, 'rev-parse', '--show-toplevel']));
  const dirty = await tryCatch(() => run(git, ['-C', cwd, 'status', '--porcelain']));
  const clean = dirty.ok && dirty.value.stdout.trim() === '';
  const after = state.value === 'unborn' ? UNBORN : clean ? '' : DIRTY;
  return { name: 'repo', ok: true, detail: `${top.ok ? top.value.stdout.trim() : cwd}${after}` };
};

/** How full-auto's finished work goes to GitHub from here, and the command that changes it (the owner, 2026-12-11). */
const publishCheck = async (cwd: string): Promise<Check> => { const root = await repoRoot(cwd), w = await publishingDoor(folderKey(cwd, root.ok ? repoKey(root.value) : '')).now();
  return { name: 'github', ok: true, detail: w === null ? 'not chosen — full-auto asks before its first push · /github pr|merge|local' : `${w}: ${PUBLISHING_SAID[w]} · /github changes it` }; };
/** A git failure is said once; repository checks only run after the worker's executable has worked. */
export const repositoryChecks = async (cwd: string): Promise<readonly Check[]> => {
  const git = await workerGit(cwd);
  return git.ok ? [{ name: 'git', ok: true, detail: `${git.value.file} · ${git.value.version}` }, await repoCheck(cwd, git.value.file), ...await checksCheck(cwd), await publishCheck(cwd)] : [{ name: 'git', ok: false, detail: git.error }];
};

const worktreesCheck = async (): Promise<Check> => {
  const there = await tryCatch(() => access(paths.worktrees));
  if (!there.ok) return { name: 'worktrees', ok: true, detail: 'none yet' };
  const dirs = await tryCatch(() => readdir(paths.worktrees));
  const count = dirs.ok ? dirs.value.length : 0;
  return { name: 'worktrees', ok: true, detail: `${String(count)} repo${count === 1 ? '' : 's'} under ${paths.worktrees}` };
};

const prCheck = async (): Promise<Check> => {
  const gh = await tryCatch(() => run('gh', ['--version']));
  if (!gh.ok) return { name: 'gh', ok: true, detail: 'not installed — /pr needs it; everything else works without it' };
  const version = gh.value.stdout.split('\n')[0] ?? 'installed';
  // A PR's before/after video goes up with `--attach`, which gh has had since 2.99 (row 1, step 10).
  return { name: 'gh', ok: true, detail: ghAttaches(version) ? version : `${version} — update gh to attach videos (2.99 or later)` };
};

/** The PR film's (`pr-film.ts`): with no `ffmpeg`, `/pr` attaches pictures; with one built with no `drawtext` —
 *  Homebrew's own — a film with no captions. `ffmpeg-full` is keg-only, so installing it is not enough on its own. */
const ffmpegCheck = async (): Promise<Check> => {
  if (!(await hasFfmpeg())) return { name: 'ffmpeg', ok: true, detail: 'not installed — /pr attaches pictures, not a video' };
  if (await hasDrawtext()) return { name: 'ffmpeg', ok: true, detail: 'PR films say each step in a caption' };
  return { name: 'ffmpeg', ok: true, detail: 'no drawtext — PR films carry no captions (Homebrew: brew install ffmpeg-full, then put /opt/homebrew/opt/ffmpeg-full/bin first on your PATH)' };
};

/** `briefy --host` reaches another machine's daemon through your own ssh (`host.ts`); `ssh -V` answers on stderr. */
const sshCheck = async (): Promise<Check> => {
  const ssh = await tryCatch(() => run('ssh', ['-V']));
  if (!ssh.ok) return { name: 'ssh', ok: true, detail: 'not installed — briefy --host <machine> needs it; everything else works without it' };
  return { name: 'ssh', ok: true, detail: `${ssh.value.stderr.trim().split('\n')[0] ?? 'installed'} — briefy --host <machine> opens this client on the daemon there` };
};

/** The settings that change how work runs. The chat is the models row's to say: "front: chosen by measurement" stood
 *  here for a chat the first open asks you to choose (first-time walk, 2026-11-28). */
const configCheck = async (): Promise<Check> => {
  const config = await readConfig(paths.config);
  return { name: 'settings', ok: true, detail: `policy: ${config.policy} · review: ${config.review}${config.pin === '' ? '' : ` · pinned to ${config.pin}`}` };
};

/** The boundary every worker runs inside (M11-A): its absence is the one ✗ that means "no task can run here". */
/** The daemon's browser (tasks 2026-09-17 row 2): installed, or the one command that installs it. A machine without
 *  one still runs every task that needs no page; a brief that names one is refused at filing, not eleven minutes in. */
const browserCheck = async (): Promise<Check> => {
  const installed = await browserInstalled();
  return installed.ok ? { name: 'browser', ok: true, detail: `headless Chromium at ${installed.value} — workers drive it through the browser tool` } : { name: 'browser', ok: true, detail: `none — ${installed.error}; a task that needs a page is refused at filing until then` };
};

const jailCheck = (): Check => {
  const backend = detectJailBackend();
  return backend.ok ? { name: 'jail', ok: true, detail: backend.value === 'off' ? 'OFF — BRIEFY_JAIL=off: workers run unconfined' : `${backend.value} — every agent's commands run inside it (the CLI that reads your own login runs outside it, its file tools held to the same walls)` } : { name: 'jail', ok: false, detail: backend.error };
};

/** The checks row where the folder has no commit yet. */
const NOT_READ_YET = 'not read yet — they are found in the repo’s first commit, which your first task (or `/init`) makes';

/** What a task here must pass (M11.3): declared, detected, or nothing to run — an honest state with its note, which
 *  no task writes a file over (row 41) — so only a declaration the parser cannot read is a mark against the repo. A
 *  file that still names the removed `loop` key gets one more row saying so, never a ✗. */
const checksCheck = async (cwd: string): Promise<readonly Check[]> => {
  // Read off the repo's first commit (`checks.ts declaredChecks`): before there is one, "nothing here to run" was said over
  // a package.json with a test script (walk 3, 2026-11-28). Not read yet is what is true, and what makes it.
  const state = await folderState(cwd);
  if (state.ok && state.value !== 'repo') return [{ name: 'checks', ok: true, detail: NOT_READ_YET }];
  const d = await declaredChecks(cwd, 'HEAD');
  return [{ name: 'checks', ok: d.source !== 'malformed', detail: d.note }, ...(d.loopRemoved === true ? [{ name: 'loop', ok: true, detail: LOOP_REMOVED }] : [])];
};

/** What the client's own log says about the last hour (`engine/stalls.ts`; the owner, 2026-09-16: "sometimes
 *  it's stopped"): how many times the loop, a frame or a call to the daemon crossed its ceiling, and where the
 *  lines are so they can be pasted. A count is a fact about this machine, not a mark against it — the row is
 *  never a ✗ — and no log at all means no client has stalled since the home was made. */
const stallsCheck = async (): Promise<Check> => {
  const text = await readFile(paths.clientLog, 'utf8').catch(() => '');
  const n = countStalls(text, { since: Date.now() - STALL_WINDOW_MS });
  return { name: 'stalls', ok: true, detail: n === 0 ? `none in the last hour${text === '' ? '' : ` — earlier ones in ${paths.clientLog}`}` : `${String(n)} in the last hour — each one is a line in ${paths.clientLog}` };
};

/** The terminal this is run from, asked its three questions (`engine/terminal-probe.ts`, T21): whether it keeps
 *  a frame back until whole, speaks the kitty keyboard protocol, takes a pointer shape — the answers the client
 *  reads on its way in and never reports. Under it, what the environment alone says the terminal can do. From a
 *  pipe there is nothing to ask, and the row says so rather than waiting. */
const terminalCheck = async (): Promise<Check> => {
  const tty = process.stdout.isTTY;
  const caps = capsOf(process.env, { tty });
  const answers = await probeTerminal({ stdin: process.stdin, stdout: process.stdout });
  const program = process.env['TERM_PROGRAM'] ?? 'unnamed';
  if (answers === null) return { name: 'terminal', ok: true, detail: 'not a terminal — run `briefy doctor` from one to see what it answers' };
  return { name: 'terminal', ok: true, detail: `${program} (${process.env['TERM'] ?? ''}) — ${answersLine(answers, caps)}`, more: [capsLine(caps)] };
};

/** **What Briefy holds now** (the owner, 2026-10-18: "it should auto clean its mess"): the daemon the pid file names
 *  (none where it names no number), what runs under it and every process Briefy marked, with their resident memory —
 *  so a person sees it without `ps`. Never a failure: a table it cannot read is said, the rest of the doctor stands. */
export const footprintCheck = async (table: () => Promise<Result<readonly Held[], string>> = heldTable, pidFile: string = paths.pid): Promise<Check> => {
  const named = Number((await readFile(pidFile, 'utf8').catch(() => '')).trim());
  const rows = await table();
  if (!rows.ok) return { name: 'footprint', ok: true, detail: `could not read the process table: ${rows.error}` };
  return { name: 'footprint', ok: true, ...footprint(rows.value, Number.isSafeInteger(named) && named > 0 ? named : 0) };
};

/** Every check, in the order a developer would ask them. */
export const doctor = async (cwd: string): Promise<readonly Check[]> => {
  return [runtimeCheck(), await installCheck(cwd), await loginsCheck(cwd), jailCheck(), await browserCheck(), await daemonCheck(), await footprintCheck(), await terminalCheck(), await stallsCheck(), storeCheck(), ...await repositoryChecks(cwd), await worktreesCheck(), await prCheck(), await ffmpegCheck(), await sshCheck(), await configCheck()];
};

/** The mark, the name and the detail; then any `more`, indented to where the detail starts. */
const MARK_WIDTH = 2;
const DETAIL_AT = MARK_WIDTH + NAME_WIDTH + 1;

/** Every check's rows, folded to `width` where there is one (a terminal's columns, `foldRow`): a detail that runs on
 *  goes on under where it began, never back at column one inside a word. */
export const doctorLines = (checks: readonly Check[], width?: number): readonly string[] =>
  checks.flatMap((c) => [`${c.ok ? '✓' : '✗'} ${c.name.padEnd(NAME_WIDTH)} ${c.detail}`, ...(c.more ?? []).map((line) => `${' '.repeat(DETAIL_AT)}${line}`)]).flatMap((line) => foldRow(line, width, DETAIL_AT));

/** The checks a fresh install's ending names when everything holds (task row 54): something to work with, and the
 *  sandbox it works inside. Every other ✓ is true and is not news on the first day. */
const READY: readonly string[] = ['models', 'jail'];
/** The step after an install, which is the one the welcome card picks up. */
const NEXT = 'next: cd into a project and run `briefy` — the first run offers a free one-minute dry run';
/** …and where the install ran in home or a place like it, where work asked for starts a project (`STARTS_HERE`): the
 *  install's last words sent a new user off to find a project folder they did not have (the review of 2026-11-29). */
const NEXT_HERE = 'next: run `briefy` right here and say what to make (drop files in too) — Briefy offers to start a project for it; the first run offers a free one-minute dry run';

/** `briefy doctor --brief` (the install's last words): only what needs fixing, else one line that it is ready —
 *  then the next step. The full list stays one `briefy doctor` away. */
export const briefLines = (checks: readonly Check[], width?: number): readonly string[] => {
  const broken = checks.filter((c) => !c.ok);
  if (broken.length > 0) return [...doctorLines(broken, width), ...foldRow('fix the ✗ above, then run `briefy doctor` again — it lists everything', width, 0)];
  const ready = checks.filter((c) => READY.includes(c.name)).map((c) => `${c.name}: ${c.detail}`);
  const here = checks.some((c) => c.name === 'repo' && c.detail === STARTS_HERE);
  return [...foldRow(`✓ ready — ${ready.join(' · ')}`, width, MARK_WIDTH), ...foldRow(here ? NEXT_HERE : NEXT, width, 0)];
};
