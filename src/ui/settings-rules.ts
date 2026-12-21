// The settings that set how Briefy works: where a rule said with no place is kept, the co-author line, the branch work
// lands on, and how it lands. A choice here keeps a setting (`core/setting.ts`) quietly and in place, and the value
// shown is the one in force, with where it holds — or Briefy's default.
import type { MergeWay } from '../core/prefer.js';
import type { SettingPatch } from '../core/setting.js';
import { PUBLISHING_SAID } from '../core/config.js';
import type { SettingsView } from '../core/rpc.js';
import type { Command } from './keymap.js';
import { memoryRef } from '../memory/rules.js';
import { folderName, kept, setting, WAITING, type ChoiceRow, type SettingsInput, type Tab, type TypedRow } from './settings-model.js';

type Held = SettingsView['rules']['held'][number];

const heldOf = (s: SettingsInput, kind: Held['kind']): Held | undefined => s.view?.rules.held.find((h) => h.kind === kind);

/** Where a rule holds, in the dialog's words. */
const WHERE: Readonly<Record<Held['where'], string>> = { here: 'this project', everywhere: 'every project', team: 'the team’s .briefy.json' };

/** A choice keeps a setting in place, through the quiet door the other tabs use (`settings.set`): where the one in force
 *  holds — this project's is changed in this project. A rule in force is no setting, and goes with `/forget`. */
const TEAM: readonly Command[] = [{ type: 'say', text: 'the team’s .briefy.json holds this rule — change it there' }];
const placed = (patch: SettingPatch, h: Held | undefined): readonly Command[] => (h?.where === 'team' ? TEAM : kept(setting(patch, h?.where === 'here')));
/** Back to Briefy's default: the setting taken back, or the rule in force forgotten. */
const unsaid = (h: Held | undefined, patch: SettingPatch): readonly Command[] => {
  if (h === undefined) return [];
  if (h.where === 'team') return TEAM;
  return kept(h.id === 0 ? setting(patch, h.where === 'here') : `/forget ${memoryRef(h.id)}`);
};

const fresh: ChoiceRow = {
  kind: 'choice',
  id: 'rules-fresh',
  name: 'New rules apply to',
  standard: 'here',
  help: 'Where a rule you say in the chat is kept, if it names no place.',
  applies: 'applies to your next rule',
  details: 'Say “in every project” or “in this project” in a rule to choose for that one. In a folder without git, rules are kept for every project.',
  choices: [
    { word: 'here', label: 'this project' },
    { word: 'everywhere', label: 'every project' },
  ],
  current: (s) => s.view?.rules.fresh ?? '',
  // Kept for every project: where your new rules go is one word for all of your projects.
  choose: (word) => kept(setting({ fresh: word === 'here' ? 'here' : 'everywhere' })),
  means: (word, s) => {
    if (word === 'here' && s.view?.rules.here === false) return 'this project: this folder has no git, so a rule is kept for every project';
    return word === 'here' ? 'this project: a rule you say is kept for the project you say it in' : 'every project: a rule you say is kept for all your projects';
  },
};

/** Where a project's own file holds the rule: the line under the list says it wins. */
const teamSays = (h: Held | undefined): string => (h?.where === 'team' ? 'This project’s .briefy.json overrides what you save here' : '');

const coauthor: ChoiceRow = {
  kind: 'choice',
  id: 'rules-coauthor',
  name: 'Co-author line',
  standard: 'off',
  help: 'Whether commits by Briefy’s agents may carry a co-author line.',
  applies: (s) => teamSays(heldOf(s, 'coauthor')) || 'applies to the next commit',
  choices: [
    { word: 'on', label: 'allow' },
    { word: 'off', label: 'block' },
  ],
  current: (s) => (s.view === null ? '' : (heldOf(s, 'coauthor')?.value ?? 'off')),
  choose: (word, s) => placed({ coauthor: word === 'on' ? 'on' : 'off' }, heldOf(s, 'coauthor')),
  means: (word) => (word === 'on' ? 'allow: agents may add a co-author line, as their CLI does' : 'block: a commit with one is refused, and agents are told so'),
};

/** A branch as it is typed: one word, as long as a branch name gets. */
const BRANCH = /^\S{0,200}$/u;

/** **The branch work lands on, for this project** (2026-12-12): it was kept for every project, and a repo without that
 *  branch failed at its merge. Blank takes the rule back, so your checkout's branch is used again (Cursor: "Leave blank
 *  to use the repository's default branch"). */
const into: TypedRow = {
  kind: 'typed',
  id: 'rules-into',
  name: 'Target branch',
  help: 'Finished work merges into this branch, and pull requests target it.',
  applies: (s) => teamSays(heldOf(s, 'into')) || 'Default: blank · applies to the next merge',
  unit: '',
  shown: (s) => {
    if (s.view === null) return WAITING;
    const h = heldOf(s, 'into');
    return h === undefined ? { text: 'blank · your checkout’s branch', tone: 'quiet' } : { text: h.value, tone: 'good', detail: WHERE[h.where] };
  },
  fits: (t) => BRANCH.test(t),
  // Typed in the row (task row 127): kept for this project.
  rule: (branch, s) => (branch === '' || heldOf(s, 'into')?.where === 'team' ? null : setting({ into: branch }, true)),
  blank: (s) => ((h) => (h === undefined || h.where === 'team' ? null : h.id === 0 ? setting({ into: null }, h.where === 'here') : { line: `/forget ${memoryRef(h.id)}` }))(heldOf(s, 'into')),
  wants: (s) => (heldOf(s, 'into')?.where === 'team' ? 'the team’s .briefy.json holds this rule — change it there' : 'Type the branch work should merge into, or leave it blank'),
  more: () => 'Leave blank to use your checkout’s branch · ↵ types a branch',
};

/** The way's word while no rule names one: a choice of its own, so one is always lit and ←→ walks from it. */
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
  applies: (s) => teamSays(heldOf(s, 'way')) || 'applies to the next merge',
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
