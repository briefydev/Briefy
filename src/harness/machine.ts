// **The machine is not a worker's** (tasks 2026-09-17 rows 6 and 9, the design's capability table). Task #77 spent
// sixteen launches hunting for a browser — Brave, Chrome for Testing, headless-shell, `open -na`, a Swift
// WKWebView — copied its probe into the worktree to get past a path rule, then started a sub-agent of its own,
// and the gate read each of those by a model's mood: `strings -a Brave` parked "sensitive", `open -na Brave
// --remote-debugging-port` allowed "ordinary". None of it was ever going to work: the jail refuses the singleton
// socket and LaunchServices, and a worker has no browser of its own. A page is the `browser` capability's
// (`workers/browser.ts`), granted at filing or refused there; the fleet is Briefy's, and a worker spawns no agent.
//
// So both are read here by what the *program* is, never by where its file sits — a probe copied into the worktree
// is the same program — and refused in every mode, on every dial, with the way out in the refusal. A refusal a
// worker can read once is a refusal it stops probing for; a card it can never lift is sixteen launches.
import { masked, segmentsOf, wordsOf } from './shell-line.js';

/** The browsers, as the programs they run as: the binary's name, an app bundle's, a headless shell's. */
const BROWSER = /(?:^|\/)(?:google[- ]?chrome(?:[- ](?:canary|beta|dev|for testing))?|chromium(?:-browser)?|chrome(?:-headless-shell)?|headless[_-]shell|brave(?:[- ]browser)?(?:[- ](?:nightly|beta))?|microsoft[- ]edge|msedge|firefox(?:-(?:esr|nightly|developer-edition))?|safari|opera|vivaldi|arc|webkit|playwright|puppeteer)(?:\.app)?(?:\/|$)/iu;
/** A flag only a browser takes: a debugging port or pipe, a headless run. */
const BROWSER_FLAG = /(?:^|\s)--(?:remote-debugging-(?:port|pipe)|headless(?:=(?:new|old|shell))?|user-data-dir|disable-gpu|no-sandbox)\b/u;
/** The machine's own surfaces: LaunchServices and a GUI app (`open -a`, `-b`, `-na`, `--args`), AppleScript, launchd,
 *  and the folders an app lives in. `open <file>` without an app flag opens a file in its default app: the same door. */
const OPEN_AN_APP = /^open(?:\s+-[a-zA-Z]+)*(?:\s|$)/u;
const SERVICES = /^(?:osascript|launchctl|automator|defaults|xcrun\s+simctl)\b/u;
/** A runner that hands the program to the next word: `npx playwright test` runs playwright. */
const RUNNER = /^(?:npx|bunx|pnpx)$/u;
const MACHINE_PATH = /(?:^|[\s"'=:(])(?:\/Applications\/|~\/Library\/|\$HOME\/Library\/|\/Library\/(?!Developer\/CommandLineTools)|\/System\/(?:Library|Applications)\/|\/Users\/[^/\s]+\/Library\/)/u;

const runsABrowser = (segment: string): boolean => {
  const [head = '', next = ''] = wordsOf(segment);
  const program = (RUNNER.test(head) ? next : head).replace(/^["']|["']$/gu, '');
  return BROWSER.test(program) || BROWSER_FLAG.test(segment);
};

const opensAnApp = (segment: string): boolean => {
  const words = wordsOf(segment);
  const head = words[0] ?? '';
  return (OPEN_AN_APP.test(segment.trim()) && head === 'open') || SERVICES.test(segment.trim());
};

export const MACHINE_REFUSAL = 'the machine is not a worker’s: no browser, app, LaunchServices, `~/Library` or `/Applications` — a page is the `browser` tool’s (the task is filed with one, or `briefy setup browser` provides it), and the report says what could not be checked';
export { AGENT_REFUSAL } from '../core/worker-instructions.js';

/** Why a shell line reaches the machine, or null. Read on the command with its quoted strings blanked, so a
 *  string that names Chrome is a string, and on every pipeline segment, so `x | open -a Safari` is `open`. The
 *  path reading looks at the whole line: `strings -a /Applications/Brave.app/…` reads the machine as surely as
 *  running it would. Never the worktree's own paths — a repo that vendors a `chromium/` folder names a folder. */
export const reachesTheMachine = (command: string): string | null => {
  const line = masked(command);
  if (MACHINE_PATH.test(line) || MACHINE_PATH.test(command)) return MACHINE_REFUSAL;
  return segmentsOf(line).some((segment) => runsABrowser(segment) || opensAnApp(segment)) ? MACHINE_REFUSAL : null;
};

/** The vendor's own sub-agent tools, by every name they have had. */
const AGENT_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task', 'agent', 'task', 'spawn_agent', 'subagent']);
export const spawnsAnAgent = (tool: string): boolean => AGENT_TOOLS.has(tool);
