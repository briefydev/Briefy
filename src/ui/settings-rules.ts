// The settings that set how Briefy works: where a rule said with no place is kept, the co-author line, the branch work
// lands on, and how it lands. A choice here keeps a setting (`core/setting.ts`) quietly and in place, and the value
// shown is the one in force, with where it holds — or Briefy's default.
import type { MergeWay } from '../core/prefer.js';
import type { SettingPatch } from '../core/setting.js';
import { PUBLISHING_SAID } from '../core/config.js';
import type { SettingsView } from '../core/rpc.js';
import type { Command } from './keymap.js';
import { folderName, kept, setting, WAITING, type ChoiceRow, type SettingsInput, type Tab, type TypedRow } from './settings-model.js';

type Held = SettingsView['rules']['held'][number];

const heldOf = (s: SettingsInput, kind: Held['kind']): Held | undefined => s.view?.rules.held.find((h) => h.kind === kind);

/** Where a setting holds, in the dialog's words. */
const WHERE: Readonly<Record<Held['where'], string>> = { here: 'this project', everywhere: 'every project' };

/** A choice keeps a setting in place, through the quiet door the other tabs use (`settings.set`): where the one in force
 *  holds — this project's is changed in this project. */
const placed = (patch: SettingPatch, h: Held | undefined): readonly Command[] => kept(setting(patch, h?.where === 'here'));
/** Back to Briefy's default: the setting taken back. */
const unsaid = (h: Held | undefined, patch: SettingPatch): readonly Command[] => (h === undefined ? [] : kept(setting(patch, h.where === 'here')));

const fresh: ChoiceRow = {
  kind: 'choice',
  id: 'rules-fresh',
  name: 'New memory applies to',
  standard: 'here',
  help: 'Where a new rule or note is kept.',
  applies: 'applies to what is kept next',
  details: 'In a folder without git, memory is kept for every project.',
  choices: [
    { word: 'here', label: 'this project' },
    { word: 'everywhere', label: 'every project' },
  ],
  current: (s) => s.view?.rules.fresh ?? '',
  // Kept for every project: where new memory goes is one word for all of your projects.
  choose: (word) => kept(setting({ fresh: word === 'here' ? 'here' : 'everywhere' })),
  means: (word, s) => {
    if (word === 'here' && s.view?.rules.here === false) return 'this project: this folder has no git, so memory is kept for every project';
    return word === 'here' ? 'this project: a rule or note is kept for the project it is said in' : 'every project: a rule or note is kept for all your projects';
  },
};

const OUT_SAID = {
  attribution: 'not in this project · its .briefy.json attribution rules it out',
  identity: 'not here · the identity in .briefy.json is not Name <address>',
} as const;
/** Why this project's file keeps out the line the setting allows, or ''. */
const outSaid = (s: SettingsInput): string => ((out) => (out === undefined ? '' : OUT_SAID[out]))(s.view?.rules.coauthorOut);

const coauthor: ChoiceRow = {
  kind: 'choice',
  id: 'rules-coauthor',
  name: 'Co-author line',
  standard: 'off',
  help: 'Whether the commits agents make for you carry Briefy’s co-author line.',
  applies: 'applies from your next message and task',
  details: 'A task already running keeps what it was told as it started. A project’s .briefy.json can keep the line out.',
  choices: [
    { word: 'on', label: 'allow' },
    { word: 'off', label: 'block' },
  ],
  current: (s) => (s.view === null ? '' : (heldOf(s, 'coauthor')?.value ?? 'off')),
  choose: (word, s) => placed({ coauthor: word === 'on' ? 'on' : 'off' }, heldOf(s, 'coauthor')),
  idle: (s) => (outSaid(s) === '' ? '' : 'not in this project'),
  means: (word, s) => (word === 'on' ? `allow: ${outSaid(s) || 'commits carry Briefy’s line, beside any the agent’s CLI adds'}` : 'block: agents are told not to add one, and Briefy adds none'),
};

/** A branch as it is typed: one word, as long as a branch name gets. */
const BRANCH = /^\S{0,200}$/u;

/** **The branch work lands on, for this project**: a repo without that branch would fail at its merge. Blank takes the
 *  setting back, so your checkout's branch is used again. */
const into: TypedRow = {
  kind: 'typed',
  id: 'rules-into',
  name: 'Target branch',
  help: 'Finished work merges into this branch, and pull requests target it.',
  applies: 'Default: blank · applies to the next merge',
  unit: '',
  shown: (s) => {
    if (s.view === null) return WAITING;
    const h = heldOf(s, 'into');
    return h === undefined ? { text: 'blank · your checkout’s branch', tone: 'quiet' } : { text: h.value, tone: 'good', detail: WHERE[h.where] };
  },
  fits: (t) => BRANCH.test(t),
  // Typed in the row: kept for this project.
  rule: (branch) => (branch === '' ? null : setting({ into: branch }, true)),
  blank: (s) => ((h) => (h === undefined ? null : setting({ into: null }, h.where === 'here')))(heldOf(s, 'into')),
  wants: () => 'Type the branch work should merge into, or leave it blank',
  more: () => 'Leave blank to use your checkout’s branch · ↵ types a branch',
};

/** The way's word while no setting names one: a choice of its own, so one is always lit and ←→ walks from it. */
const NO_RULE = 'default';

const WAYS: readonly { readonly word: MergeWay; readonly label: string; readonly means: string }[] = [
  { word: 'squash', label: 'squash', means: 'squash: combine each merge’s commits into one' },
  { word: 'merge', label: 'merge commit', means: 'merge commit: keep every commit and add a merge commit' },
  { word: 'rebase', label: 'rebase', means: 'rebase: replay the commits onto the branch, no merge commit' },
];

const way: ChoiceRow = {
  kind: 'choice',
  id: 'rules-way',
  name: 'Merge method',
  standard: NO_RULE,
  help: 'How Briefy merges finished work. Merges on GitHub follow GitHub.',
  applies: 'applies to the next merge',
  choices: [{ word: NO_RULE, label: 'standard' }, ...WAYS.map((w) => ({ word: w.word, label: w.label }))],
  current: (s) => (s.view === null ? '' : (heldOf(s, 'way')?.value ?? NO_RULE)),
  choose: (word, s) => {
    const w = WAYS.find((x) => x.word === word)?.word;
    return w === undefined ? unsaid(heldOf(s, 'way'), { way: null }) : placed({ way: w }, heldOf(s, 'way'));
  },
  means: (word) => (word === NO_RULE ? 'standard: tasks squash to one commit, planned work keeps a merge commit' : (WAYS.find((w) => w.word === word)?.means ?? '')),
};

/** **Whether full-auto pushes and merges** (`/github`), on the work tab (2026-12-12): it was only a command and a card
 *  asked once, and no setting showed it. `ask` takes the word back, so the card asks again before the next push. */
export const publish: ChoiceRow = {
  kind: 'choice',
  id: 'publish',
  name: 'Send to GitHub',
  standard: 'ask',
  help: 'What full-auto does with finished work when the project is on GitHub.',
  applies: 'applies to the next finished task',
  details: 'With no GitHub remote, or with a merge queue, work merges here. “merge” never merges when GitHub runs no checks.',
  choices: [{ word: 'ask', label: 'ask' }, { word: 'pr', label: 'open PRs' }, { word: 'merge', label: 'merge' }, { word: 'local', label: 'keep local' }],
  current: (s) => s.view?.publishing ?? '',
  choose: (word) => kept(`/github ${word}`),
  // One line on the widest box: "never with no checks" is the details' (`?`), and the card's and `/github`'s whole.
  means: (word) => (word === 'ask' ? 'ask: a card asks once, before the first push' : `${word}: ${(Object.entries(PUBLISHING_SAID).find(([w]) => w === word)?.[1] ?? '').replace(/ \(never with no checks\)$/u, '')}`),
};

/** **The rules tab**: each row says where its own setting holds. */
export const rulesTab: Tab = {
  name: 'Rules',
  groups: [
    { head: () => 'All projects', rows: [fresh, coauthor, way] },
    { head: (s) => `This project · ${folderName(s.folder)}`, rows: [into] },
  ],
};
