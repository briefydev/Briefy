// Every row of the settings dialog, tab by tab (2026-10-01): what each says, what it reads and what changing it does,
// in the kinds `settings-model.ts` defines and under the three rules it states. The words are Briefy's own wherever
// they already exist — the dial's (`harness/modes.ts DIAL_SAID`), the effort's (`harness/effort.ts EFFORT_SAID`),
// the roles' (`core/roles.ts`: you say it, Briefy plans it, the tester writes the tests, the worker builds, the
// reviewer reads the diff) — so the dialog and the rest of Briefy never explain one thing two ways.
import { asProfile, DIAL_SAID, PROFILES } from '../harness/modes.js';
import { DEFAULT_PROFILE } from '../harness/shadow.js';
import { asEffort, DEFAULT_EFFORT, EFFORT_SAID, EFFORTS, FAST_WORDS, fastWordOf } from '../harness/effort.js';
import { asTestsMode, DEFAULT_TESTS, TESTS_MODES, TESTS_SAID } from '../harness/tests-mode.js';
import { asSuggestMode, DEFAULT_SUGGEST, SUGGEST_MODES, SUGGEST_SAID } from '../harness/suggest-mode.js';
import { SHOWN_ROLES, shownRoles, type Role } from '../core/roles.js';
import { endpointOf } from '../core/commands.js';
import { dialTo } from './keymap-cmd.js';
import { rideOf, modelName, standingFor } from './screens/model-words.js';
import { rolePicker } from './modal-stack.js';
import { ceiling, connected, flag, folderName, isAmount, kept, ON_OFF, typed, type ChoiceRow, type GoRow, type SettingsInput, type Tab, type TypedRow, WAITING } from './settings-model.js';
import { lookTab, aboutTab } from './settings-look.js';
import { publish, rulesTab } from './settings-rules.js';
import { apiKeys, chatgpt, logins, masked, planChat } from './settings-logins.js';
import { nativeContinue, nativeLogin, nativeStop, nativeWeek } from './settings-native.js';

// One word for where a setting holds, the rules tab's own (task row 97): a project, never "repo" on one tab and "project" on the next.
const here = (s: SettingsInput): string => `This project · ${folderName(s.folder)}`;
const everyProject = (): string => 'All projects';
const usd = (n: number): string => `$${String(n)}`;

// ── work ──────────────────────────────────────────────────────────────────────────────────────────────────────
const mode: ChoiceRow = {
  kind: 'choice',
  id: 'mode',
  name: 'Mode',
  standard: DEFAULT_PROFILE,
  help: 'How much a worker may do before it asks you. ⇧⇥ turns it from anywhere.',
  choices: PROFILES.map((p) => ({ word: p, label: p })),
  current: (s) => s.ui.profile,
  choose: (word) => ((p) => (p === null ? [] : dialTo(p)))(asProfile(word)),
  // Full-auto in shadow is the daemon's own sentence, with the agreement rate in it (part E item 3).
  means: (word, s) => (word === 'full-auto' && s.ui.shadow.state === 'shadow' ? s.ui.shadow.line : `${word}: ${DIAL_SAID[asProfile(word) ?? 'auto-edits']}`),
  enter: (s) => (s.ui.shadow.mayConfirm && s.ui.profile === 'full-auto' ? { verb: 'switch full-auto on', commands: [{ type: 'call', method: 'profile.confirm' }] } : null),
};

const effort: ChoiceRow = {
  kind: 'choice',
  id: 'effort',
  name: 'Effort',
  standard: DEFAULT_EFFORT,
  help: 'How fast work goes in this project, and how much checking it gets.',
  choices: EFFORTS.map((e) => ({ word: e, label: e })),
  current: (s) => s.view?.effort ?? '',
  choose: (word) => kept(`/effort ${word}`),
  means: (word) => `${word}: ${EFFORT_SAID[asEffort(word) ?? DEFAULT_EFFORT]}`,
};

/** The tester's word (task row 60), every repo: the choice runs `/tests`, and says what each word buys in its own words. */
const tests: ChoiceRow = {
  kind: 'choice',
  id: 'tests',
  name: 'Tests first',
  standard: DEFAULT_TESTS,
  help: 'Whether a tester writes failing tests before a worker builds.',
  choices: TESTS_MODES.map((m) => ({ word: m, label: m })),
  current: (s) => s.view?.tests ?? '',
  choose: (word) => kept(`/tests ${word}`),
  means: (word) => `${word}: ${TESTS_SAID[asTestsMode(word) ?? DEFAULT_TESTS]}`,
};

/** The guess at your next line (task row 96), every repo: the choice runs `/suggest`, in the words it answers with. */
const suggest: ChoiceRow = {
  kind: 'choice',
  id: 'suggest',
  name: 'Suggest next message',
  standard: DEFAULT_SUGGEST,
  help: 'After an answer, Briefy suggests your next message. Tab takes it.',
  choices: SUGGEST_MODES.map((m) => ({ word: m, label: m })),
  current: (s) => s.view?.suggest ?? '',
  choose: (word) => kept(`/suggest ${word}`),
  means: (word) => `${word}: ${SUGGEST_SAID[asSuggestMode(word) ?? DEFAULT_SUGGEST]}`,
};

const prs: ChoiceRow = {
  kind: 'choice',
  id: 'prs',
  name: 'Review pull requests',
  standard: 'off',
  help: 'Briefy reviews every pull request opened in this project on GitHub.',
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.prReviews),
  choose: (word) => kept(`/review prs ${word}`),
  means: (word) => (word === 'on' ? 'on: each new pull request here gets a review posted on it' : 'off: only `/review pr <n>` reviews one'),
};

/** A ceiling is a rule in the owner's own words, and the newest one is the ceiling, up or down (`harness/floors.ts
 *  spendSaid`, task row 75). One line: the help above it takes two. */
const SAID = 'Kept as your rule, and the newest one counts. `/forget` removes it.';
/** What a budget counts (task row 75), on a line of its own under the help. */
const BILLED = 'Counts API-key spend and plan extra usage — never a plan’s own use.';

/** What a ceiling's row wants while nothing above nought is typed. */
const NUMBER = 'Type a number above 0.';

const tasksHere: TypedRow = {
  kind: 'typed',
  id: 'here',
  name: 'Tasks at once',
  help: 'How many tasks run at once in this project. The rest wait their turn.',
  unit: '',
  shown: (s) => (s.view === null ? WAITING : { text: String(s.view.limits.here), tone: 'plain' }),
  fits: isAmount,
  // `#` makes it a rule: bare, the router reads "run at most 3 workers" as a question for a model (checked 2026-10-01).
  rule: (n) => ceiling(n, (x) => `# run at most ${x} workers here`),
  wants: NUMBER,
  more: 'Kept as your rule for this project. `/memory` lists it and `/forget` removes it.',
};

const review: ChoiceRow = {
  kind: 'choice',
  id: 'review',
  name: 'Review finished tasks',
  standard: 'on',
  help: 'Another model reviews each finished task before you take it.',
  choices: ON_OFF,
  current: (s) => s.view?.review ?? '',
  choose: (word) => kept(`/review ${word}`),
  means: (word) => (word === 'on' ? 'on: every finished task gets a second model’s review' : 'off: `/review <task>` buys one when you want it'),
};

const FAST_MEANS: Readonly<Record<string, string>> = { ask: 'ask: a card asks the first time a project goes to low', yes: 'yes: low effort runs in fast mode', no: 'no: low effort never runs in fast mode' };
const fast: ChoiceRow = {
  kind: 'choice',
  id: 'fast',
  name: 'Fast mode',
  standard: 'ask',
  help: 'At low effort, fast mode bills usage credits, not your plan.',
  choices: FAST_WORDS.map((w) => ({ word: w, label: w })),
  current: (s) => (s.view === null ? '' : fastWordOf(s.view.fast)),
  choose: (word) => kept(`/effort fast ${word}`),
  means: (word) => FAST_MEANS[word] ?? word,
};

const goal: TypedRow = {
  kind: 'typed',
  id: 'goal',
  name: 'Planned work budget',
  help: `The most one piece of planned work may cost before it asks you.\n${BILLED}`,
  unit: '$',
  shown: (s) => (s.view === null ? WAITING : { text: usd(s.view.limits.goalUsd), tone: 'plain' }),
  fits: isAmount,
  rule: (n) => ceiling(n, (x) => `spend up to $${x} per planned work`),
  wants: NUMBER,
  more: SAID,
};

const day: TypedRow = {
  kind: 'typed',
  id: 'day',
  name: 'Daily budget',
  help: `The most Briefy may spend in a day, all projects, before it asks you.\n${BILLED}`,
  unit: '$',
  shown: (s) => (s.view === null ? WAITING : { text: usd(s.view.limits.dayUsd), tone: 'plain' }),
  fits: isAmount,
  rule: (n) => ceiling(n, (x) => `spend up to $${x} a day`),
  wants: NUMBER,
  more: SAID,
};

const work: Tab = {
  name: 'Work',
  groups: [
    { head: here, rows: [mode, publish, effort, prs, tasksHere] },
    { head: everyProject, rows: [review, tests, suggest, fast, goal, day] },
  ],
};

// ── models ────────────────────────────────────────────────────────────────────────────────────────────────────
/** What each role does, in the order the work happens (`core/roles.ts`). */
const ROLE_SAID: Readonly<Record<Role, { readonly name: string; readonly help: string }>> = {
  front: { name: 'Chat model', help: 'The model you talk to here. It answers, plans and starts each task.' },
  supervisor: { name: 'Supervisor model', help: 'Frames each piece of work before a worker starts it.' },
  tester: { name: 'Tester model', help: 'Writes acceptance tests first, when Tests first is on or auto.' },
  worker: { name: 'Worker model', help: 'Builds the task until its tests pass.' },
  reviewer: { name: 'Reviewer model', help: 'Reviews the finished change, on a different model.' },
};

/** A role the picker has no tab for now — the tester under `/tests off` (task row 61): the row says no tester runs,
 *  and Enter says how to bring it back, rather than opening a picker on a role nobody asks. */
const TESTER_OFF = 'No tester while Tests first is off · /tests on turns it on';
const tabOf = (s: SettingsInput, role: Role): number => shownRoles(s.view?.tests).indexOf(role);

const roleRow = (role: Role): GoRow => ({
  kind: 'go',
  id: `model:${role}`,
  name: ROLE_SAID[role].name,
  help: ROLE_SAID[role].help,
  shown: (s) => {
    if (tabOf(s, role) < 0) return { text: 'off', tone: 'quiet', detail: TESTER_OFF };
    const standing = s.fronts === null ? null : standingFor(s.fronts, role);
    return standing === null ? WAITING : { text: modelName(standing.front), tone: 'plain', detail: [rideOf(standing.front), standing.why].filter((w) => w !== '').join(' · ') };
  },
  verb: () => 'choose',
  // The picker itself, on this role's chip: the one list of models there is (R7). Esc there comes back here.
  go: (s) => rolePicker(role, s.fronts, s.view?.tests),
  more: () => '↵ opens every model this machine can run, for this role.',
});

/** A server's line as it is typed: one line, as long as an address with a name and a variable before and after it gets. */
const SERVER_CHARS = 300;

const servers: TypedRow = {
  kind: 'typed',
  id: 'endpoints',
  name: 'Model servers',
  help: 'Your own OpenAI-compatible server, for more models to choose from.',
  unit: '',
  shown: (s) => (s.view === null ? WAITING : s.view.endpoints.length === 0 ? { text: 'none yet', tone: 'quiet' } : { text: s.view.endpoints.join(', '), tone: 'plain' }),
  fits: (t) => t.length <= SERVER_CHARS,
  // The command's own words (`core/commands.ts endpointOf`): ↵ waits until they are a server.
  rule: (t) => (endpointOf(t.trim().split(/\s+/u)) === null ? null : `/model add ${t.trim()}`),
  wants: 'Type a name, its address (http… /v1) and, if it needs a key, the name of the variable that holds it. Never the key itself.',
  more: '↵ adds one: a name, its address, and the variable that holds its key. The key stays in that variable.',
  verb: 'add one',
};

// `/own-calls` has no row here (the owner, 2026-11-26): it switches back to the old way while that still exists, and a
// control for a switch-over is not a setting a user is asked to understand. The command still answers.
const models: Tab = {
  name: 'Models',
  groups: [
    { head: everyProject, rows: [roleRow('front'), planChat, servers, chatgpt, apiKeys] },
    { head: () => 'Codex · all projects', rows: [nativeLogin, nativeStop, nativeWeek, nativeContinue] },
    { head: here, rows: SHOWN_ROLES.filter((r) => r !== 'front').map((r) => roleRow(r)) },
  ],
};

// ── connections ───────────────────────────────────────────────────────────────────────────────────────────────

const extension: GoRow = {
  kind: 'go',
  id: 'extension',
  name: 'Browser extension',
  help: 'Web work uses your own browser, through the Briefy extension.',
  shown: (s) => (s.browser === null ? WAITING : s.browser.state === 'connected' ? { text: '● connected', tone: 'good', detail: `${String(s.browser.tabs)} tabs` } : { text: `○ ${s.browser.state}`, tone: 'quiet' }),
  verb: (s) => (s.browser?.state === 'connected' ? 'show' : 'pair'),
  go: () => typed('/browser'),
  more: (s) => (s.browser?.state === 'connected' ? '↵ shows in the chat which browser the work uses.' : '↵ shows in the chat the one step that pairs it.'),
};

/** `/browser always <door>`, and `off` for "ask me each time" — the command's own words (`clients/browser-said.ts`). */
const DOOR_WORD: Readonly<Record<string, string>> = { ask: 'off', extension: 'extension', 'your chrome': 'door', 'own window': 'own' };
const DOOR_SHOWN: Readonly<Record<string, string>> = { '': 'ask', extension: 'extension', door: 'your chrome', own: 'own window' };
const DOOR_MEANS: Readonly<Record<string, string>> = { ask: 'ask: a card asks which browser, each time work needs one', extension: 'extension: the Briefy extension in your own browser', 'your chrome': 'your chrome: your browser, through its debug port', 'own window': 'own window: a Chrome of Briefy’s own, signed in to nothing of yours' };
const door: ChoiceRow = {
  kind: 'choice',
  id: 'door',
  name: 'Browser to use',
  standard: 'ask',
  help: 'Which browser the work uses when it needs one.',
  choices: Object.keys(DOOR_MEANS).map((w) => ({ word: w, label: w })),
  current: (s) => (s.view === null ? '' : (DOOR_SHOWN[s.view.browser] ?? 'ask')),
  choose: (word) => kept(`/browser always ${DOOR_WORD[word] ?? 'off'}`),
  means: (word) => DOOR_MEANS[word] ?? word,
};

const learnIdle: ChoiceRow = {
  kind: 'choice',
  id: 'learn',
  name: 'Learn sites',
  standard: 'off',
  help: 'While idle, Briefy learns how your sites search, in a spare browser.',
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.learn.idle),
  choose: (word) => kept(`/learn idle ${word}`),
  means: (word) => (word === 'on' ? 'on: learnt only while nothing else runs' : 'off: nothing is learnt'),
};

const keepPlans: ChoiceRow = {
  kind: 'choice',
  id: 'plans',
  name: 'Keep browser plans',
  standard: 'off',
  help: 'Keeps each browser plan on this machine, to train a local model later.',
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.learn.decisions),
  choose: (word) => kept(`/learn decisions ${word}`),
  means: (word) => (word === 'on' ? 'on: plans stay on this machine, nowhere else' : 'off: nothing is kept'),
};

const eye: ChoiceRow = {
  kind: 'choice',
  id: 'eye',
  name: 'Local vision model',
  standard: 'off',
  help: 'A local model reads unnamed page controls instead of your chat model.',
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.eye),
  choose: (word) => kept(`/eye ${word}`),
  means: (word) => (word === 'on' ? 'on: a card shows the download size first' : 'off: not installed. Your chat model looks instead.'),
};

const linear: GoRow = {
  kind: 'go',
  id: 'linear',
  name: 'Linear',
  help: 'Linear issues labelled briefy become work here. PRs say Fixes <id>.',
  shown: (s) => (s.view === null ? WAITING : { ...connected({ on: s.view.linear.connected }, { on: 'connected', off: 'not connected' }), ...(s.view.linear.team === '' ? {} : { detail: `team ${s.view.linear.team}` }) }),
  verb: (s) => (s.view?.linear.connected === true ? 'show' : 'connect'),
  go: () => typed('/linear'),
  more: () => '↵ opens the connection, team and disconnect choices.',
};

const slack: GoRow = {
  kind: 'go',
  id: 'slack',
  name: 'Slack',
  help: 'Talk to Briefy in a Slack direct message, with its own app.',
  shown: (s) => (s.view === null ? WAITING : connected({ on: s.view.slack.connected }, { on: s.view.slack.paired ? 'paired' : 'connected', off: 'not connected' })),
  verb: (s) => (s.view?.slack.connected === true ? 'show' : 'connect'),
  go: () => typed('/slack'),
  more: () => '↵ opens the connection and pairing steps. Tokens go in masked cards.',
};

const phone: GoRow = {
  kind: 'go',
  id: 'phone',
  name: 'Phone',
  help: 'Approve and merge from your phone, through a relay.',
  shown: (s) => (s.relay ? { text: '● answering', tone: 'good' } : s.view?.relay === true ? { text: '○ set up, not answering', tone: 'bad' } : { text: '○ not set up', tone: 'quiet' }),
  verb: () => 'show',
  go: () => typed('/relay'),
  more: () => '↵ shows the link your phone opens, or how to set up a relay.',
};

const context: GoRow = {
  kind: 'go',
  id: 'context',
  name: 'Code search',
  help: 'Tool servers (MCP) that every worker uses to search your code.',
  shown: (s) => (s.view === null ? WAITING : s.view.context.length === 0 ? { text: 'none', tone: 'quiet' } : { text: s.view.context.join(', '), tone: 'plain' }),
  verb: () => 'show',
  go: () => typed('/context'),
  more: () => '↵ shows the servers and lets you add or remove one.',
};

const connections: Tab = {
  name: 'Connections',
  groups: [
    { head: () => 'Browser · all projects', rows: [extension, door, learnIdle, keepPlans, eye] },
    { head: () => 'Work tools', rows: [linear, slack, phone, context] },
    { head: () => 'Sign-ins · all projects', rows: [logins, masked] },
  ],
};

/** Every tab, in the order the chips draw them: what you change most first, what only reads last. */
export const TABS: readonly Tab[] = [work, rulesTab, models, connections, lookTab, aboutTab];

export const tabNamed = (name: string): number => TABS.findIndex((t) => t.name.toLowerCase() === name.toLowerCase());

