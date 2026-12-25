// A Claude Code process's private home (split from claude-code.ts for rooms, task row 4): where it keeps its config,
// sessions and login, seeded so it opens on no dialog, and what it reads off the worktree — the worker, the attach
// terminal and the room share all three.
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { built } from '../core/build-info.js';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { SpawnOptions } from './adapter.js';
import { FACTS_DIR } from './browser-asks.js';
import type { Jail } from './jail.js';
import type { ShutChats } from './jail-shut.js';
import type { OwnStart } from './own-start.js';
import { foldersMade, keptIn, writeMade } from './room-home.js';
import { regularText } from './rules-files.js';
import type { SessionLayout } from './session-carry.js';

const CONFIG_FILE = '.claude.json';
/** Claude Code's theme that reads the terminal's ground (OSC 11) and hears it change (mode 2031); read in 2.1.292. */
const FOLLOW_PANE = 'auto';

/** The checkouts whose trust Briefy wrote in a home. Any other trust there is the user's answer to the CLI's dialog, and stays. */
export const TRUST_NOTE = 'trust-written.json';
/** Null where the home does not say: then none of its entries is known to be the user's. */
const trustWritten = (file: string): readonly string[] | null => {
  const read = attempt((): unknown => JSON.parse(regularText(file) ?? ''));
  return read.ok && Array.isArray(read.value) ? read.value.filter((dir) => typeof dir === 'string') : null;
};

/** A folder as the kernel spells it; an error where it is gone. */
const resolved = (dir: string): ReturnType<typeof attempt<string>> => attempt(() => realpathSync(dir));

/** Whether the user answered the CLI's question about trust in this home, for one of `dirs`. */
export const answeredIn = (home: string, dirs: readonly string[]): boolean => {
  const written = trustWritten(join(home, TRUST_NOTE)), { projects } = keptIn(join(home, CONFIG_FILE));
  return written !== null && isObject(projects) && dirs.some((dir) => { const at = projects[dir]; return !written.includes(dir) && isObject(at) && at['hasTrustDialogAccepted'] === true; });
};

/** The private home's config: onboarding done, this worktree trusted — the two dialogs an interactive session
 *  opens on a fresh directory, and would wait on forever with nobody at the keyboard (measured 2026-09-03).
 *  Headless the CLI reads the same file, and the attach terminal is interactive by definition. The trust grants
 *  nothing of the repo's: it is what armed the repo's own allow rules, and no settings of the repo's are read
 *  any more (`INSTRUCTIONS_ONLY`).
 *  `own`: a session with no sandbox reads the repository's settings, so it is trusted only where the user's own CLI has
 *  their trust of it. Else what was written here for the checkout is taken back, and what they answered in it stays. What
 *  was written for a folder that is gone goes too. */
const seedInteractive = (home: string, cwd: string, own?: Pick<OwnStart, 'trusts'>): void => {
  const path = join(home, CONFIG_FILE);
  const config = keptIn(path);
  const projects = isObject(config['projects']) ? config['projects'] : {};
  // The CLI keys a project by the path as the kernel spells it: a checkout under /var/folders is /private/var/…
  // to it, and the dialog opened on the first drive (2026-09-03). Both spellings are seeded — and the second is
  // only asked for where the directory is there to be resolved. `realpathSync` on a checkout that had been
  // reclaimed threw ENOENT straight out of a spawn nothing was catching, and the whole daemon died with it,
  // taking every repo and every other task on the machine (R27, 2026-09-04: `/drop` or `/merge`, then `/resume`).
  const real = resolved(cwd);
  const trust = own?.trusts !== null, dirs = [...new Set([cwd, ...(real.ok ? [real.value] : [])])], note = join(home, TRUST_NOTE), written = trustWritten(note);
  const entryOf = (dir: string): Readonly<Record<string, unknown>> => { const at = projects[dir]; return isObject(at) ? at : {}; };
  const theirs = new Set(dirs.filter((dir) => written !== null && !written.includes(dir) && entryOf(dir)['hasTrustDialogAccepted'] === true));
  // Kept before the entries are written: one left out of the note would stay when the user takes their trust back.
  const before = (written ?? Object.keys(projects)).filter((dir) => !dirs.includes(dir) && Object.hasOwn(projects, dir)), gone = new Set(before.filter((dir) => !resolved(dir).ok));
  writeMade(note, JSON.stringify([...before, ...dirs.filter((dir) => trust && !theirs.has(dir))]));
  const trusted = Object.fromEntries(dirs.map((dir) => [dir, { ...entryOf(dir), hasTrustDialogAccepted: trust || theirs.has(dir) }]));
  // The Chrome-extension notice opened on a fresh home and held the session (17.3): the cached detection is seeded off.
  // A home with no theme of its own follows its pane (row 90): `auto` asks the ground Briefy's theme answers and asks
  // again when `/theme` changes it, where the CLI's own default, `dark`, drew dark bars on a paper pane.
  writeMade(path, JSON.stringify({ theme: FOLLOW_PANE, ...config, hasCompletedOnboarding: true, cachedChromeExtensionInstalled: false, projects: { ...Object.fromEntries(Object.entries(projects).filter(([dir]) => !gone.has(dir))), ...trusted } }));
};

/** **What the CLI reads off the worktree: its instructions, never its settings** (security pass, 2026-09-25). The
 *  `project` source was the repo's `.claude/settings.json` along with its CLAUDE.md, and a repo is not the
 *  developer's word. Measured on 2.1.246 against a stand-in for the API on loopback, no model: its allow rules
 *  approved a `touch` before `canUseTool` was asked (armed by the trust `seedInteractive` writes), its session hook
 *  ran, and its `env` reached every tool — `ANTHROPIC_BASE_URL` too, which sent the worker's login to a host of the
 *  repo's choosing, past the scrub in `env.ts`. No source at all loses the rules file (the SDK: "must include
 *  'project' to load CLAUDE.md files"), so the worktree is named again as an added directory whose instruction
 *  files the CLI is told to read: CLAUDE.md, `.claude/CLAUDE.md` and `.claude/rules` load, the settings do not.
 *  A nested CLAUDE.md is handed over on the way into its folder (`nested-notes.ts`). Left behind: the repo's own skills. */
export const INSTRUCTIONS_ONLY = { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' } as const;

/** **The CLI stays quiet inside Briefy**: it never updates itself (2026-09-30, the owner's word). On its own terminal it tries
 *  to, a few seconds in; the jail cannot write its install, so a room said `✘ Auto-update failed · Run claude doctor`
 *  (seen in E159's capture of 2.1.284). The other CLI's rooms already skip their update check. `claude update` in
 *  your own terminal is untouched. Nor does it send its telemetry or its error reports: behind the jail's egress
 *  proxy each one was a card about a logs host nobody asked for, mid-turn, once per worker (seen live 2026-09-30). */
export const QUIET_CLI = { DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } as const;

/** **Briefy named in every call a session of its starts** (task row 126): "Set `CLAUDE_AGENT_SDK_CLIENT_APP` to identify your
 *  app in the User-Agent header" (code.claude.com/docs/en/agent-sdk/typescript, read 2026-10-10). Measured on 2.1.296: the
 *  call's user agent read `claude-cli/2.1.296 (external, sdk-cli, client-app/briefy/0.1.0)`. */
export const CLIENT_APP: Readonly<Record<string, string>> = { CLAUDE_AGENT_SDK_CLIENT_APP: `briefy/${built.version ?? 'source'}` };

/** **A worker clones no plugin marketplace** (task row 86): the CLI cloned its official marketplace, a 6.5 MB git
 *  checkout, into each worker's home of its own — ten of them, 90 MB, by 2026-10-07 — for a worker that installs no
 *  plugin. This variable skips that install ("disabled via env var", CLI 2.1.292). A room is your CLI as you run it. */
export const NO_MARKETPLACE = { CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1' } as const;

/** What only the headless session gets: its shell calls on Briefy's clock (`WORKER.bashTimeoutMs`, task row 62), never
 *  the CLI's 120 s. Not the attach terminal, which is the developer at their own CLI (task row 7), nor a room. */
export const HEADLESS_SHELL = { BASH_DEFAULT_TIMEOUT_MS: String(WORKER.bashTimeoutMs) } as const;

/** **A headless worker keeps no memory** (decision 26, 2026-11-16; the plan: no free text from a worker is saved for later
 *  tasks). The CLI loaded a 2,133-character memory section into every worker call of the 16 November bench, and a
 *  worker's home is reused across tasks, so a note one task saved there would reach the next. The CLI's own switch, read
 *  in 2.1.325's bundle:
 *  `let e=process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;if(Pe(e))return"off"`, where `Pe` takes `1`, `true`, `yes` or
 *  `on`, and an "off" memory neither loads its section nor runs its extraction. Proven against a stand-in for the API on
 *  loopback, no model, with the worker's own flags: the `# Memory` section and the home's `memory` folder were there
 *  without it and gone with it. Not `--bare`, which also drops the hooks the never-rules ride on. Like `HEADLESS_SHELL`,
 *  never the attach terminal or a room: those are the developer at their own CLI (a room reads their memory, task row 52). */
export const NO_MEMORY = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } as const;

/** **The CLI's tools a worker is not offered** (decision 26, 2026-11-16). `Workflow` is a script that starts dozens of
 *  agents, which the CLI itself offers only to a person who asks for one. `ScheduleWakeup` paces the `/loop` command and
 *  `ListAgents` lists sessions to message, neither a worker's. Its sub-agents (`Agent`, `Task`) are its own (2026-12-15). */
export const WORKER_TOOLS_OFF: readonly string[] = ['Workflow', 'ScheduleWakeup', 'ListAgents'];

/** **How long the CLI keeps what it caches.** On a plan login it writes every entry for an hour unless told otherwise
 *  (2.1.282 and 2.1.287 alike: a subscriber's `sdk` turns are on its one-hour list, and `FORCE_PROMPT_CACHING_5M` is
 *  read before that list), and an hour costs 2× input against 1.25× for five minutes.
 *
 *  **An aside always writes for five minutes** (task row 52). Its session takes one call (`harness/aside.ts`), so its
 *  own turn is never read again, and what a later call can read — the shared prefix — was read within five minutes
 *  of the call before by 704 of the 728 side calls that read it at all (the owner's store, 806 calls 2026-09-08 to
 *  10-02). Priced on those calls, every kind is cheaper at five minutes, from 19% (the planner) to 37% (the review).
 *
 *  **And so does a worker** (task row 79). Its turns come seconds apart — on the owner's 89 real worker sessions
 *  (1,885 calls, 2026-08-26 to 10-07) 8 of 1,796 gaps passed five minutes, the longest 614 s, none an hour — and every one
 *  of those calls wrote for an hour. Priced at the API's weights, five minutes is 13.8% less: the eight reads that come
 *  back as writes cost far less than 0.75× on every write. Anthropic's own page says the same of the hour: it "costs
 *  more on short bursts of work that never idle past five minutes" (code.claude.com prompt-caching), and the CLI gives
 *  its own subagents five minutes on a plan. A room and the attach terminal stay on the CLI's own hour: a person's pauses are what it is for. */
export const cacheLife = (): Readonly<Record<string, string>> => ({ FORCE_PROMPT_CACHING_5M: '1' });

/** The private home: the pool seeds one with the login; a spawn without one gets an empty one and no login. */
const homeFor = (o: SpawnOptions): string => {
  const home = o.vendorHome ?? join(paths.home, 'vendor', o.workerId);
  foldersMade(home);
  return home;
};

/** Where plan mode writes its plan, with the Write tool: `<config dir>/plans/<name>.md` (read from 2.1.295's bundle). */
export const PLANS_DIR = 'plans';

/** Where the CLI files its sessions (`session-carry.ts`): `<config dir>/projects/<the checkout's key>/<id>.jsonl`. Read in
 *  2.1.312's bundle: `--resume <id>` looks for `<id>.jsonl` in the folder its cwd keys to (`iuo`, `_b`), and keeps the
 *  id unless `--fork-session` is given (its `--help`). */
export const SESSIONS: SessionLayout = { folder: 'projects', file: (session) => `${session}.jsonl` };

/** The private home, seeded to open on no dialog — onboarding done and the worktree trusted — the folder in it the CLI's
 *  hooks and asks land in, and the jail the CLI's commands and file tools are held to (task row 106): the CLI outside it,
 *  they write nothing of its home but those two folders, since its settings could take a command out (`Jail.forCli`). */
export const seededHome = (o: SpawnOptions, shut?: (home: string) => ShutChats | undefined, own?: Pick<OwnStart, 'trusts'>): { readonly home: string; readonly facts: string; readonly jail: Jail } => {
  const home = homeFor(o);
  const facts = join(home, FACTS_DIR);
  const open = [facts, join(home, PLANS_DIR)];
  for (const dir of open) foldersMade(dir);
  seedInteractive(home, o.cwd, own);
  return { home, facts, jail: o.jail.forCli(open, shut?.(home)) };
};
