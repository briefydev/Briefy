// The front prefix (§3.2), in its fixed order: profile → compiled rules → feedback → project card → the
// repo's own notes. Compiled once per session so the bytes stay identical across turns; a new session picks up new
// memory, and the notes as they are then.
import { basename } from 'node:path';
import { assemblePrefix, type Prefix, type Segment } from '../core/prefix.js';
import { keptHere } from '../memory/store-repo.js';
import type { Launch } from '../providers/types.js';
import { compileMemory } from '../memory/compile.js';
import { memoryRef } from '../memory/rules.js';
import type { Store } from '../memory/store.js';
import { repoNotes, type RepoNote } from '../workers/repo-notes.js';

// **What the agent cannot know by itself, and nothing more**: the chat reads this on every turn, and does what it says
// where nobody asked. It names what Briefy has and whose word moves a task; what a tool takes, what a door refuses and
// where a made file is are said by that tool, when it is used. A fault is not mended with a sentence here.
//
// The chat is Briefy, in one voice: told it is a part, it reports its own refusals as another party's.
const PROFILE = [
  [
    'You are Briefy: one chat that does the user\'s work here and runs other coding agents beside it. What your workers and',
    'their checks do is yours, so say "I" for it. The project is the user\'s.',
  ],
  [
    'Do the work here yourself, as you would alone. The delegate tool hands a piece to a worker in an isolated checkout, with',
    'the checks the project declares, if any, a fresh review and a merge or PR, while you go on talking. It takes minutes and',
    'many tokens: it suits a big change, pieces that can run side by side, or the user asking for it. A worker\'s packages are',
    'installed for it.',
  ],
  ['What the board, the model, the limits and the cost are now is the board tool\'s to say.'],
].map((part) => part.join(' ')).join('\n\n');

/** How a kept rule is dropped, said beside the rules and only where there are some. Never `#17`: the screen draws that
 *  as task 17. */
const DROPPING = 'The user drops one with `/forget m<number>`.';

const RULES_HEAD = 'Rules (must follow):';
/** A part with nothing in it is not said. */
const said = (head: string, text: string): string => (text === '' ? '' : `${head}\n${text}`);

/** **The repo's own notes, as its developer wrote them for any agent** (task row 95): what a vendor's CLI puts in front
 *  of its model before the first word, and Briefy's chat was never told. Each file under its own name; one cut to fit
 *  says where to read on. */
const NOTES_HEAD = [
  'The project\'s own notes, written by its developer for any agent working here. Answer about the project from them',
  'first, and do what they ask of you. Changes they ask for follow the rules above.',
].join(' ');
const noteOf = (n: RepoNote): string => {
  const rest = n.cutAt === undefined ? '' : `\n(cut here to fit: read ${n.name} from line ${String(n.cutAt)} for the rest, ${String(n.lines)} lines in all)`;
  return `## ${n.name}\n${n.text}${rest}`;
};
/** Where the notes are read from: the repo's root, and a folder git has never seen is its own. */
const rootOf = (cwd: string, repo: string): string => (repo === '' ? cwd : repo);
const notesOf = (cwd: string, repo: string): string => {
  const notes = repoNotes(rootOf(cwd, repo), cwd);
  return notes.length === 0 ? '' : [NOTES_HEAD, ...notes.map(noteOf)].join('\n\n');
};

/** **The notes files edited since the prefix was built, or new** (task row 95): the prefix holds them as they were
 *  when the session began, and a daemon lives for days while its developer edits them daily — the turn's state names
 *  them, so the model reads them again rather than answering from a stale copy. */
export const notesChanged = (prefix: readonly Segment[], cwd: string, repo: string): readonly string[] => {
  const told = prefix.find((s) => s.name === 'notes')?.text ?? '';
  return repoNotes(rootOf(cwd, repo), cwd).flatMap((n) => (told.includes(noteOf(n)) ? [] : [n.name]));
};

/** **The rules kept or let go since the prefix was built**, each as its compiled line: the prefix stays the same bytes
 *  every turn, so the turn's state says what changed, as it does for the notes (`notesChanged`). */
export const rulesChanged = (prefix: readonly Segment[], store: Store, repo: string): { readonly kept: readonly string[]; readonly gone: readonly string[] } => {
  const told = prefix.find((s) => s.name === 'rules')?.text;
  if (told === undefined) return { kept: [], gone: [] };
  const lines = (text: string): readonly string[] => text.split('\n').filter((l) => l.trim() !== '' && l !== RULES_HEAD && l !== DROPPING);
  const was = lines(told), now = lines(numberedRules(store, repo));
  return { kept: now.filter((l) => !was.includes(l)), gone: was.filter((l) => !now.includes(l)) };
};

/** **The rules as the chat reads them, each with its number**: the number `/forget` takes, matched to its row by its
 *  words. Briefy's own default is no row, and has none to give. Written `rule m17`, never `#17`, which the screen draws
 *  in a reply as task 17's name. */
const numberedRules = (store: Store, repo: string): string => {
  const rows = store.byKind('rule', repo);
  const ids = new Map((rows.ok ? rows.value : []).map((m) => [`- ${m.text}`, m.id]));
  return compileMemory(store, repo).rules.split('\n').map((l) => {
    const id = ids.get(l);
    return id === undefined ? l : `- rule ${memoryRef(id)}: ${l.slice('- '.length)}`;
  }).join('\n');
};

const rulesOf = (rules: string): string => (rules === '' ? '' : `${RULES_HEAD}\n${rules}\n${DROPPING}`);

export const segments = (cwd: string, store: Store, repo = ''): Segment[] => {
  const c = compileMemory(store, repo);
  return [
    { name: 'profile', text: c.profile === '' ? PROFILE : `${PROFILE}\nAbout the user:\n${c.profile}` },
    { name: 'rules', text: rulesOf(numberedRules(store, repo)) },
    { name: 'feedback', text: said('How the user likes things:', c.feedback) },
    { name: 'project', text: `Project: ${basename(cwd)} at ${cwd}.${c.card === '' ? '' : `\n${c.card}`}` },
    { name: 'notes', text: notesOf(cwd, repo) },
  ];
};

/** **What each of the chat's two sessions opens on**, built once each until `again`: the person's own holds no memory
 *  another sender, a worker or a program kept (`keptHere`). */
export const openings = (o: { readonly cwd: string; readonly repo: string; readonly store: Store; readonly segments: readonly Segment[] }): { readonly of: (launch: Launch) => Prefix; readonly again: () => void } => {
  const built = (): Record<Launch, () => Prefix> => { const box = assemblePrefix(o.segments); let own: Prefix | undefined; return { sandbox: () => box, yours: () => own ??= assemblePrefix(segments(o.cwd, keptHere(o.store), o.repo)) }; };
  let now = built();
  return { of: (launch) => now[launch](), again: () => { now = built(); } };
};
