// Every row of the settings dialog, tab by tab (2026-10-01): what each says, what it reads and what changing it does,
// in the kinds `settings-model.ts` defines and under the three rules it states. The words are Briefy's own wherever
// they already exist — the dial's (`harness/modes.ts DIAL_SAID`), the effort's (`harness/effort.ts EFFORT_SAID`),
// the roles' (`core/roles.ts`: you say it, Briefy plans it, the worker builds, the
// reviewer reads the diff) — so the dialog and the rest of Briefy never explain one thing two ways.
import { wordOf } from '../core/schema.js';
import { asProfile, DIAL_SAID, PROFILES } from '../harness/modes.js';
import { DEFAULT_PROFILE } from '../harness/shadow.js';
import { asEffort, EFFORT_SAID, EFFORTS, FAST_WORDS, fastWordOf, OWN_EFFORT, OWN_SAID } from '../harness/effort.js';
import { asSuggestMode, DEFAULT_SUGGEST, SUGGEST_MODES, SUGGEST_SAID, suggestModeOf } from '../harness/suggest-mode.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { notCovered } from '../core/own-work.js';
import { CONTEXT_SIZES, sizeSaid, type OwnWorkSet } from '../core/setting.js';
import { CONTEXT_CLIS } from '../providers/context-size.js';
import { SHOWN_ROLES, type Role } from '../core/roles.js';
import { endpointOf } from '../core/commands.js';
import { dialTo } from './keymap-cmd.js';
import { rideOf, modelName, standingFor } from './screens/model-words.js';
import { rolePicker } from './modal-stack.js';
import { ceiling, flag, folderName, isAmount, kept, ON_OFF, setting, type ChoiceRow, type GoRow, type SettingsInput, type Tab, type TypedRow, WAITING } from './settings-model.js';
import { lookTab, aboutTab } from './settings-look.js';
import { publish, rulesTab } from './settings-rules.js';
import { apiKeys, chatgpt } from './settings-logins.js';
import { connections } from './settings-connections.js';
import { nativeContinue, nativeLogin, nativeStop, nativeWeek } from './settings-native.js';

// One word for where a setting holds, the rules tab's own (task row 97): a project, never "repo" on one tab and "project" on the next.
const here = (s: SettingsInput): string => `This project: ${folderName(s.folder)}`;
const everyProject = (): string => 'All projects';
const usd = (n: number): string => `$${String(n)}`;

// ── work ──────────────────────────────────────────────────────────────────────────────────────────────────────
const mode: ChoiceRow = {
  kind: 'choice',
  id: 'mode',
  name: 'Mode',
  standard: DEFAULT_PROFILE,
  help: 'How much runs without asking you. ⇧⇥ changes it from anywhere.',
  applies: 'applies at once',
  details: 'Back on full-auto after a change, it acts as auto-edits until ↵ switches it on. What full-auto does with finished work is Send to GitHub.',
  choices: PROFILES.map((p) => ({ word: p, label: p })),
  current: (s) => s.ui.profile,
  choose: (word) => ((p) => (p === null ? [] : dialTo(p)))(asProfile(word)),
  // Full-auto in shadow is the daemon's own sentence, with the agreement rate in it (part E item 3).
  means: (word, s) => (word === 'full-auto' && s.ui.shadow.state === 'shadow' ? s.ui.shadow.line : `${word}: ${DIAL_SAID[asProfile(word) ?? 'auto-edits']}`),
  enter: (s) => (s.ui.shadow.mayConfirm && s.ui.profile === 'full-auto' ? { verb: 'switch full-auto on', commands: [{ type: 'call', method: 'profile.confirm' }] } : null),
};

/** What a word of the effort row means: a level's own words, or what no choice leaves in force. */
const effortMeans = (word: string): string => ((e) => (e === null ? OWN_SAID : EFFORT_SAID[e]))(asEffort(word));
const effort: ChoiceRow = {
  kind: 'choice',
  id: 'effort',
  name: 'Effort',
  standard: OWN_EFFORT,
  help: 'How deeply the models reason. Higher uses more tokens.',
  applies: 'applies to the next step and message',
  details: 'It sets the chat model’s effort too. A model without xhigh or max uses its highest level.',
  // Each by the word `/effort` takes: six of them fit the row only so.
  choices: [OWN_EFFORT, ...EFFORTS].map((e) => ({ word: e, label: e })),
  current: (s) => s.view?.effort ?? '',
  choose: (word) => kept(`/effort ${word}`),
  means: (word) => `${word}: ${effortMeans(word)}`,
};

/** The guess at your next line (task row 96), every repo: the chat model's own, on or off. A word an older daemon says
 *  (`sure`, `every`) reads as on. */
const suggest: ChoiceRow = {
  kind: 'choice',
  id: 'suggest',
  name: 'Suggest next message',
  standard: DEFAULT_SUGGEST,
  help: 'After an answer, the chat model guesses your next line. Tab takes it.',
  applies: 'applies to the next answer',
  choices: SUGGEST_MODES.map((m) => ({ word: m, label: m })),
  current: (s) => (s.view === null ? '' : suggestModeOf(s.view.suggest)),
  choose: (word) => kept(`/suggest ${word}`),
  means: (word) => `${word}: ${SUGGEST_SAID[asSuggestMode(word) ?? DEFAULT_SUGGEST]}`,
};

const prs: ChoiceRow = {
  kind: 'choice',
  id: 'prs',
  name: 'Review pull requests',
  standard: 'off',
  help: 'Reviews this project’s pull requests on GitHub and posts each review.',
  applies: 'applies within 2 minutes',
  details: 'Skips drafts, bots and Briefy’s own pull requests. Each review uses your model usage.',
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.prReviews),
  choose: (word) => kept(`/review prs ${word}`),
  means: (word) => (word === 'on' ? 'on: open pull requests and each new push, checked every 2 minutes' : 'off: only `/review pr <number>` reviews one'),
};

/** A whole number from 1 to `most`, as typed: what a count of tasks may be. */
const COUNT = /^\d{0,2}$/u;
const wholeUpTo = (typed: string, most: number | undefined): boolean => /^\d+$/u.test(typed) && Number(typed) >= 1 && Number(typed) <= (most ?? 0);
const STARTS = 'applies when the next task starts';

/** What both task counts share: the count, the keys that type it, and the setting it is kept as, up to `most`. */
const counted = (id: 'here' | 'workers', most: (s: SettingsInput) => number | undefined): Pick<TypedRow, 'shown' | 'fits' | 'rule'> => ({
  shown: (s) => (s.view === null ? WAITING : { text: String(s.view.limits[id]), tone: 'plain' }),
  fits: (t) => COUNT.test(t),
  rule: (n, s) => (wholeUpTo(n, most(s)) ? setting(id === 'here' ? { here: Number(n) } : { workers: Number(n) }, id === 'here') : null),
});

const tasksHere: TypedRow = {
  kind: 'typed',
  id: 'here',
  name: 'Tasks at once',
  help: 'How many tasks run at the same time in this project. The rest wait.',
  applies: `Default: the limit for all projects · ${STARTS}`,
  details: 'Kept as a setting for this project. A project’s .briefy.json limits override it.',
  unit: '',
  ...counted('here', (s) => s.view?.limits.workers),
  wants: (s) => `Type a whole number from 1 to ${String(s.view?.limits.workers ?? 1)}, the limit for all projects.`,
  more: (s) => (s.view === null ? '' : `${String(s.view.limits.here)}, or a whole number from 1 to ${String(s.view.limits.workers)}, the limit for all projects`),
};

const tasksAll: TypedRow = {
  kind: 'typed',
  id: 'workers',
  name: 'Tasks at once, all',
  help: 'How many tasks run at the same time across all projects.',
  applies: `Default: what this machine can hold · ${STARTS}`,
  details: 'Kept as a setting for every project. The machine’s memory and cores set the most it can hold.',
  unit: '',
  ...counted('workers', (s) => s.view?.limits.holds),
  wants: (s) => `Type a whole number from 1 to ${String(s.view?.limits.holds ?? 1)}, what this machine can hold.`,
  more: (s) => (s.view === null ? '' : `${String(s.view.limits.workers)}, or a whole number up to ${String(s.view.limits.holds)}, what this machine can hold`),
};

const review: ChoiceRow = {
  kind: 'choice',
  id: 'review',
  name: 'Review finished tasks',
  standard: 'on',
  help: 'A second model checks each finished task before you merge it.',
  applies: 'applies to the next finished task',
  choices: ON_OFF,
  current: (s) => s.view?.review ?? '',
  choose: (word) => kept(`/review ${word}`),
  means: (word) => (word === 'on' ? 'on: every finished task that changed code gets a review' : 'off: no review. `/review <task>` asks for one'),
};

const setElsewhere = (s: SettingsInput): string => (s.view === null || s.view.ownWork.sets ? '' : 'set in Briefy’s own terminal on this machine');
/** Strictest first: no single step goes past a looser value on its way to a stricter one. */
const OWN_WORK = [{ word: 'sandbox', label: 'sandbox' }, { word: 'default', label: 'default' }, { word: 'no-sandbox', label: 'no sandbox' }] as const;
const OWN_MEANS: Readonly<Record<string, string>> = {
  default: 'default: no sandbox, where nothing else is set',
  'no-sandbox': 'no sandbox: your own work runs as you, if the agent can',
  sandbox: 'sandbox: your chat lines, tasks and tabs run in it',
};
const OWN_NAME = 'Your own work';
const ownWorkHere = (s: SettingsInput): boolean => s.ui.settings?.set?.[OWN_NAME]?.here === true || s.view?.ownWork.held?.here === true;
/** What each choice means for the chat and for tasks. A project that keeps its own sets that one, and its default is every project's. */
const ownWorkMeans = (word: string, s: SettingsInput): string => {
  if (setElsewhere(s) !== '') return `${OWN_WORK.find((x) => x.word === word)?.label ?? word}: ${setElsewhere(s)}`;
  if (!ownWorkHere(s)) return OWN_MEANS[word] ?? '';
  return word === 'default' ? 'default: this project follows what every project is set to' : `${OWN_MEANS[word] ?? ''} · this project`;
};
const ownWorkNow = (s: SettingsInput): string => {
  const held = s.view?.ownWork.held ?? null;
  if (s.view === null) return '';
  return held === null || (ownWorkHere(s) && !held.here) ? 'default' : held.value === 'sandbox' ? 'sandbox' : held.value === 'open' ? 'no-sandbox' : wordOf(held.value);
};
const OWN_SETS: Readonly<Record<string, OwnWorkSet['own']>> = { sandbox: 'sandbox', 'no-sandbox': 'open' };
const ownWork: ChoiceRow = {
  kind: 'choice',
  id: 'own-work',
  name: OWN_NAME,
  help: 'Whether what you type here runs as you, as in your own terminal.',
  applies: 'sandbox: applies at once · no sandbox: to what starts next',
  details: (s) => `A project can keep its own: /settings own-work sandbox here, typed in it, and default here drops it. Work from anywhere else always runs in the sandbox.\n\n${notCovered(s.view?.ownWork.chat)}`,
  choices: OWN_WORK,
  current: ownWorkNow,
  choose: (word, s) => [{ type: 'call', method: 'ownwork.set', params: { own: OWN_SETS[word] ?? null, here: ownWorkHere(s) } }],
  here: ownWorkHere,
  means: ownWorkMeans,
  held: setElsewhere,
};

const FAST_LABEL: Readonly<Record<string, string>> = { ask: 'ask', yes: 'on', no: 'off' };
const FAST_MEANS: Readonly<Record<string, string>> = { ask: 'ask: a card asks the first time a project is set to low effort', yes: 'on: workers at low effort use it, billed to your usage credits', no: 'off: never used' };
const fast: ChoiceRow = {
  kind: 'choice',
  id: 'fast',
  name: 'Fast mode',
  standard: 'ask',
  help: 'Opus up to 2.5× faster, at a higher price. Low effort only.',
  applies: 'applies when the next worker starts',
  choices: FAST_WORDS.map((w) => ({ word: w, label: FAST_LABEL[w] ?? w })),
  current: (s) => (s.view === null ? '' : fastWordOf(s.view.fast)),
  choose: (word) => kept(`/effort fast ${word}`),
  means: (word) => FAST_MEANS[word] ?? word,
};

/** What a ceiling's row wants while nothing above nought is typed. */
const NUMBER = 'Type a number above 0.';

/** What a budget counts (task row 75), after its default. */
const BILLED = 'counts API-key and extra-usage spend, not your plan';

const goal: TypedRow = {
  kind: 'typed',
  id: 'goal',
  name: 'Planned work budget',
  help: 'Caps what one piece of planned work may spend, across its tasks.',
  applies: `Default: ${usd(DEFAULT_LIMITS.goalUsd)} · ${BILLED}`,
  details: 'Planned work is a request Briefy splits into several tasks. /budget <amount> sets it too.',
  unit: '$',
  shown: (s) => (s.view === null ? WAITING : { text: usd(s.view.limits.goalUsd), tone: 'plain' }),
  fits: isAmount,
  rule: (n) => ceiling(n, (x) => setting({ goalUsd: x })),
  wants: () => NUMBER,
  more: (s) => (s.view === null ? '' : `${usd(s.view.limits.goalUsd)} · at the limit a card asks to go on · full-auto pauses instead`),
};

const day: TypedRow = {
  kind: 'typed',
  id: 'day',
  name: 'Daily budget',
  help: 'Caps what Briefy spends in a rolling 24 hours, across all projects.',
  applies: `Default: ${usd(DEFAULT_LIMITS.dayUsd)} · ${BILLED}`,
  details: 'Work billed to an API key also has a daily token limit, which rises with this budget. /budget day <amount> sets it too.',
  unit: '$',
  shown: (s) => (s.view === null ? WAITING : { text: usd(s.view.limits.dayUsd), tone: 'plain' }),
  fits: isAmount,
  rule: (n) => ceiling(n, (x) => setting({ dayUsd: x })),
  wants: () => NUMBER,
  more: (s) => (s.view === null ? '' : `${usd(s.view.limits.dayUsd)} · at the limit, new tasks wait until the day’s spend falls under it; the request under way still ends`),
};

const OWN_SIZE = sizeSaid(null);
const contextSize: ChoiceRow = {
  kind: 'choice',
  id: 'context-size',
  name: 'Context size',
  standard: OWN_SIZE,
  help: 'When a CLI compacts its conversation. A tab you drive keeps its own.',
  applies: 'applies to the next chat and task',
  details: `Passed to ${CONTEXT_CLIS} as each starts, and never more than the model’s own window. The CLI compacts; Briefy does not. No other CLI is given it. A size set in the environment does not reach a task in the sandbox.`,
  choices: [null, ...CONTEXT_SIZES].map((size) => ({ word: sizeSaid(size), label: sizeSaid(size) })),
  current: (s) => (s.view === null ? '' : sizeSaid(s.view.contextSize.tokens)),
  choose: (word) => kept(setting({ contextSize: CONTEXT_SIZES.find((size) => sizeSaid(size) === word) ?? null })),
  means: (word, s) => {
    if (word === OWN_SIZE) return `${OWN_SIZE}: what its settings say, or its default`;
    const wins = s.view?.contextSize.wins ?? '';
    return `${word}: ${wins === '' ? `${CONTEXT_CLIS} compact a conversation near ${word} tokens` : wins}`;
  },
};

const work: Tab = {
  name: 'Work',
  groups: [
    { head: here, rows: [mode, publish, effort, prs, tasksHere] },
    { head: everyProject, rows: [tasksAll, ownWork, review, suggest, fast, goal, day, contextSize] },
  ],
};

// ── models ────────────────────────────────────────────────────────────────────────────────────────────────────
/** What each role does, in the order the work happens (`core/roles.ts`), and when a new choice applies. */
const ROLE_SAID: Readonly<Record<Role, { readonly name: string; readonly help: string; readonly applies: string }>> = {
  front: { name: 'Chat model', help: 'The model you talk to. It answers, plans and starts each task.', applies: 'applies to your next message' },
  supervisor: { name: 'Supervisor model', help: 'Frames each piece of work before a worker starts it.', applies: 'applies to the next task' },
  worker: { name: 'Worker model', help: 'Builds each task until its checks pass.', applies: 'applies to the next task' },
  reviewer: { name: 'Reviewer model', help: 'Reviews each finished task. Best on a different model than the worker.', applies: 'applies to the next review' },
};

/** Why a role does nothing now (Codex: an unavailable row says why), or '' while it works: the reviewer
 *  under `/review off`. */
const unavailable = (s: SettingsInput, role: Role): string =>
  role === 'reviewer' && s.view?.review === 'off' ? 'Unavailable: Review finished tasks is off (Work tab)' : '';

const roleRow = (role: Role): GoRow => ({
  kind: 'go',
  id: `model:${role}`,
  name: ROLE_SAID[role].name,
  help: ROLE_SAID[role].help,
  applies: ROLE_SAID[role].applies,
  shown: (s) => {
    if (unavailable(s, role) !== '') return { text: 'unavailable', tone: 'quiet' };
    const standing = s.fronts === null ? null : standingFor(s.fronts, role);
    return standing === null ? WAITING : { text: modelName(standing.front), tone: 'plain', detail: [rideOf(standing.front), standing.why].filter((w) => w !== '').join(', ') };
  },
  verb: (s) => (unavailable(s, role) === '' ? 'choose' : ''),
  // The picker itself, on this role's chip: the one list of models there is (R7). Esc there comes back here.
  go: (s) => (unavailable(s, role) === '' ? rolePicker(role, s.fronts) : []),
  more: (s) => unavailable(s, role) || '↵ lists every model this machine can use',
});

/** A server's line as it is typed: one line, as long as an address with a name and a variable before and after it gets. */
const SERVER_CHARS = 300;

const servers: TypedRow = {
  kind: 'typed',
  id: 'endpoints',
  name: 'Model servers',
  help: 'Your own OpenAI-compatible servers, for more models to choose from.',
  applies: 'The key stays in that variable. Briefy never stores it',
  details: 'A server whose key variable is unset is saved but not listed. Adding one with a name in use replaces it.',
  unit: '',
  shown: (s) => (s.view === null ? WAITING : s.view.endpoints.length === 0 ? { text: 'none', tone: 'quiet' } : { text: s.view.endpoints.join(', '), tone: 'plain' }),
  fits: (t) => t.length <= SERVER_CHARS,
  // The command's own words (`core/commands.ts endpointOf`): ↵ waits until they are a server.
  rule: (t) => (endpointOf(t.trim().split(/\s+/u)) === null ? null : { line: `/model add ${t.trim()}` }),
  wants: () => 'Type a name, its address (http… /v1) and the name of the variable that holds its key. Never the key itself.',
  more: () => '↵ adds one: a name, its address ending in /v1, its key’s variable',
  verb: 'add one',
};

const models: Tab = {
  name: 'Models',
  groups: [
    { head: here, rows: SHOWN_ROLES.map((r) => roleRow(r)) },
    { head: () => 'Sign-ins, all projects', rows: [chatgpt, apiKeys, servers] },
    { head: () => 'Codex, all projects', rows: [nativeLogin, nativeStop, nativeWeek, nativeContinue] },
  ],
};

/** Every tab, in the order the chips draw them: what you change most first, what only reads last. */
export const TABS: readonly Tab[] = [work, rulesTab, models, connections, lookTab, aboutTab];

export const tabNamed = (name: string): number => TABS.findIndex((t) => t.name.toLowerCase() === name.toLowerCase());

