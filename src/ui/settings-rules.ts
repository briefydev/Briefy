// **Your rules that set how Briefy works** (task row 93; the owner, 2026-10-07: "think from different developers using
// briefy as per their needs"): where a rule said with no place holds, the co-author line, the branch work lands on, and
// how it lands. Each is a rule in your own words, kept by the curator like any other (`core/prefer.ts`): a choice here
// keeps the line you could have typed, quietly and in place (task row 97), and the value shown is the rule in force,
// with where it holds and the way to take it back — or Briefy's default. None of them is a second way to set anything (R7).
import { COAUTHOR_OFF, COAUTHOR_ON, type MergeWay } from '../core/prefer.js';
import { PUBLISHING_SAID } from '../core/config.js';
import type { SettingsView } from '../core/rpc.js';
import type { Command } from './keymap.js';
import { memoryRef } from '../memory/rules.js';
import { kept, ON_OFF, WAITING, type ChoiceRow, type SettingsInput, type Tab, type TypedRow } from './settings-model.js';

type Held = SettingsView['rules']['held'][number];

const heldOf = (s: SettingsInput, kind: Held['kind']): Held | undefined => s.view?.rules.held.find((h) => h.kind === kind);

/** Where a rule holds, in the dialog's words. */
const WHERE: Readonly<Record<Held['where'], string>> = { here: 'this project', everywhere: 'every project', team: 'the team’s .briefy.json' };
/** …and how it is taken back: `/forget` for yours; the team's file is the team's to change. */
const back = (h: Held): string => (h.where === 'team' ? 'change it in .briefy.json' : `/forget ${memoryRef(h.id)} takes it back`);
/** Whose word the value is: a rule of yours, where it holds — or, with none, Briefy's own default. */
const whose = (h: Held | undefined): string => (h === undefined ? ' — Briefy’s default' : ` — ${WHERE[h.where]} · ${back(h)}`);

/** **A choice keeps the line you could have typed, in place** (task row 97; the owner, 2026-10-08: "when i click on \"this
 *  project\" it takes me in chat why not the best UX"): the quiet door the other tabs use (`settings.set`), so the dialog
 *  stays and the value moves where it stands. The line goes where the rule in force holds — this project's is changed in
 *  this project — and a newer line takes the older one's place there (`curator.ts restated`). */
const TEAM: readonly Command[] = [{ type: 'say', text: 'the team’s .briefy.json holds this rule — change it there' }];
const placedLine = (line: string, h: Held | undefined): string => (h?.where === 'here' ? `${line} in this project` : line);
const placed = (line: string, h: Held | undefined): readonly Command[] => (h?.where === 'team' ? TEAM : kept(placedLine(line, h)));
/** Back to Briefy's default where no line says it: the rule in force goes. */
const unsaid = (h: Held | undefined): readonly Command[] => {
  if (h === undefined) return [];
  return h.where === 'team' ? TEAM : kept(`/forget ${memoryRef(h.id)}`);
};

const fresh: ChoiceRow = {
  kind: 'choice',
  id: 'rules-fresh',
  name: 'New rules apply to',
  help: 'Where a rule you say in the chat is kept when it names no place.\nSay “in every project” or “in this project” in a rule to pick for one.',
  choices: [
    { word: 'here', label: 'this project' },
    { word: 'everywhere', label: 'every project' },
  ],
  current: (s) => s.view?.rules.fresh ?? '',
  // Said everywhere, always: where your new rules go is one word for all of your projects.
  choose: (word) => kept(`# new rules apply to ${word === 'here' ? 'this project' : 'every project'}`),
  means: (word, s) => {
    if (word === 'here' && s.view?.rules.here === false) return 'this folder has no git: a rule said here holds in every project';
    // Where your new rules go is one word for every project, so the line says only whose word it is.
    const h = heldOf(s, 'fresh');
    return `${word === 'here' ? 'this project: kept in the project you say it in' : 'every project: kept for all your projects'}${h === undefined ? whose(h) : ` — ${back(h)}`}`;
  },
};

const coauthor: ChoiceRow = {
  kind: 'choice',
  id: 'rules-coauthor',
  name: 'Co-author line',
  help: 'Whether commits by Briefy’s agents may carry a co-author line.',
  choices: ON_OFF,
  current: (s) => (s.view === null ? '' : (heldOf(s, 'coauthor')?.value ?? 'off')),
  choose: (word, s) => placed(`# ${word === 'on' ? COAUTHOR_ON : COAUTHOR_OFF}`, heldOf(s, 'coauthor')),
  means: (word, s) => `${word === 'on' ? 'on: each agent may add one, as its CLI does' : 'off: a commit carrying one is refused, and every agent is told'}${whose(heldOf(s, 'coauthor'))}`,
};

/** A branch as it is typed: one word, as long as a branch name gets. */
const BRANCH = /^\S{0,200}$/u;

const into: TypedRow = {
  kind: 'typed',
  id: 'rules-into',
  name: 'Merge into',
  help: 'The branch Briefy merges into and opens pull requests against, whatever branch your checkout is on. Full-auto too.',
  unit: '',
  shown: (s) => {
    if (s.view === null) return WAITING;
    const h = heldOf(s, 'into');
    return h === undefined ? { text: 'your checkout’s branch', tone: 'quiet' } : { text: h.value, tone: 'good', detail: `${WHERE[h.where]} · ${back(h)}` };
  },
  fits: (t) => BRANCH.test(t),
  // Typed in the row (task row 127): the line you could have typed, kept where the rule in force holds.
  rule: (branch, s) => (branch === '' ? null : placedLine(`always merge into ${branch}`, heldOf(s, 'into'))),
  wants: 'type the branch work should land on',
  more: '↵ lets you type the branch. It is kept as your rule.',
};

/** The way's word while no rule names one: a choice of its own, so one is always lit and ←→ walks from it. */
const NO_RULE = 'default';

const WAYS: readonly { readonly word: MergeWay; readonly label: string; readonly line: string; readonly means: string }[] = [
  { word: 'squash', label: 'squash', line: '# always squash merges', means: 'squash: each task lands as one commit' },
  { word: 'merge', label: 'merge commit', line: '# always use merge commits', means: 'merge commit: a task’s commits land under one merge commit' },
  { word: 'rebase', label: 'rebase', line: '# always rebase merges', means: 'rebase: the commits are replayed, with no merge commit' },
];

const way: ChoiceRow = {
  kind: 'choice',
  id: 'rules-way',
  name: 'How work lands',
  help: 'How a finished task is merged. A project’s .briefy.json overrides it.',
  choices: [{ word: NO_RULE, label: 'default' }, ...WAYS.map((w) => ({ word: w.word, label: w.label }))],
  current: (s) => (s.view === null ? '' : (heldOf(s, 'way')?.value ?? NO_RULE)),
  choose: (word, s) => (word === NO_RULE ? unsaid(heldOf(s, 'way')) : placed(WAYS.find((w) => w.word === word)?.line ?? '', heldOf(s, 'way'))),
  means: (word, s) => (word === NO_RULE ? 'default: a task is squashed to one commit, planned work keeps a merge commit' : `${WAYS.find((w) => w.word === word)?.means ?? ''}${whose(heldOf(s, 'way'))}`),
};

/** **Whether full-auto pushes and merges** (`/github`), on the work tab (2026-12-12): it was only a command and a card
 *  asked once, and no setting showed it. `ask` takes the word back, so the card asks again before the next push. */
export const publish: ChoiceRow = {
  kind: 'choice',
  id: 'publish',
  name: 'Send to GitHub',
  standard: 'ask',
  help: 'How full-auto sends finished work to GitHub from this project.',
  choices: [{ word: 'ask', label: 'ask' }, { word: 'pr', label: 'open PRs' }, { word: 'merge', label: 'merge' }, { word: 'local', label: 'keep local' }],
  current: (s) => s.view?.publishing ?? '',
  choose: (word) => kept(`/github ${word}`),
  means: (word) => (word === 'ask' ? 'ask: a card asks once, before the first push' : `${word}: ${Object.entries(PUBLISHING_SAID).find(([w]) => w === word)?.[1] ?? ''}`),
};

/** **The rules tab**: each row says where its own rule holds, so the head names the one thing they share — every one of
 *  them is a line you can say in the chat too. */
export const rulesTab: Tab = { name: 'Rules', groups: [{ head: () => 'Your rules · you can also say them in the chat', rows: [fresh, coauthor, into, way] }] };
