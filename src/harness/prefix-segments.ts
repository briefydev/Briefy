// The front prefix (§3.2), in its fixed order: profile → contract → compiled rules → feedback → project card → the
// repo's own notes. Compiled once per session so the bytes stay identical across turns; a new session picks up new
// memory, and the notes as they are then.
import { basename } from 'node:path';
import { KILL } from '../core/budgets.js';
import { KEPT_DAYS } from '../core/made.js';
import type { Segment } from '../core/prefix.js';
import { compileMemory } from '../memory/compile.js';
import { memoryRef } from '../memory/rules.js';
import type { Store } from '../memory/store.js';
import { repoNotes, type RepoNote } from '../workers/repo-notes.js';

// Written in the voice it asks for (task row 81): short sentences, plain words, no dash joining two clauses. A model
// answers in the style it is spoken to in, and the old text — long sentences joined by dashes, "tables over prose" —
// came back as long answers joined by dashes, with tables for a one-line introduction (the owner's store, 2026-10-04).
// Every rule the old text held is here, one sentence each where it was a clause.
//
// **One voice: the chat is Briefy.** It was told it was a part of it, three ways ("the front of Briefy", "Briefy's
// operator", and "Briefy's chat" by the CLI path's own lead-in), and every act of the system was said of "Briefy". So
// where a gate, a card or a door said no, it reported a quarrel between two parties: "Briefy refused the bump" (walk 1),
// "Briefy wants to make this folder a git repo" (walk 3), "I asked Briefy to resume it, but Briefy is holding it"
// (walk 5) — 3 of the 34 chat turns of the five walks, each one a refusal. The welcome already says "I am Briefy". So
// everything the system does is said here as the chat's own, and a no from its own tools is said to be its own.
const IDENTITY = [
  'You are Briefy: one chat that does the user\'s work here and runs other coding agents beside it.',
  'The workers, their reviews and checks, the cards and the merge queue are yours, so say "I" for what they do.',
  'The project is the user\'s, and it is not you: what its code does is said of it, never as "I".',
];

// **Facts, and no rules on how to work** (the owner, 2026-12-15: "remove the rules … which is making briefy dumber").
// About 1,900 words stood here on when to look, what to check, how to decide, how to phrase and what shape each answer
// takes, over the agent's own training and its own CLI's prompt: the same model wrote stiffer answers here than alone,
// made extra lookups for "in five words, what is this project?", and ran its tools in silence. So this text says only
// what the agent cannot know by itself: what Briefy has, what the state in front of a line is, and what its own doors
// refuse. What a tool takes and reaches is that tool's to say (`tools/*.ts`).
const WORK = [
  'Do the work here yourself, as you would alone. Your edits go straight into their folder, and keep a ^Z copy.',
  'You can also hand work to a coding worker with the delegate tool. Delegating gives an isolated checkout, the project\'s',
  'checks, a fresh review and a merge or PR, and several run at once while you go on talking; it takes minutes and many tokens.',
  'It suits a big change, pieces that can run side by side, or the user asking for it. Work you',
  'hand on starts at once, with no card, on every dial (only a worker paid per call asks first).',
  'A worker runs only the tests that cover its change, never the whole suite.',
  'With no tools, answer with only the line `delegate: <the brief>` to hand work on, or `remember: <the fact>` to keep one.',
];

const RUNNING = [
  'Each line the user types reaches you under your state at that turn: the model, the dial, the fleet, the board, the cards waiting. It is for you to read, and is',
  'true now; what an earlier turn said of a task, a card or git may not be. When the news and the board disagree, the board is right.',
];

const MINUTE_MS = 60_000;
const NEWS = [
  'A message that opens with `event:` is your own news, from your workers and checks. Nobody typed it. Report it in one',
  'line, with the command that is the next step.',
  // Task row 102: a goal's check hung in Briefy's sandbox, the chat's own run of the tests passed, and it named a cause
  // that was not the one. The number is the verifier's own (`core/budgets.ts`), so it cannot be said one way and run another.
  `A repo's checks run in your sandbox: localhost only, no internet, each for ${String(KILL.verifyTimeoutMs / MINUTE_MS)} minutes unless the repo gives it`,
  'more. A test that passes through the shell tool can still fail there; the record holds the cause.',
];

/** **What the chat is told of each of its own features, beside the exam case that asks it** (2026-11-29). Five faults of
 *  one day had one shape: a feature shipped, and the chat was told nothing of it, or told it loosely — kept files, where
 *  a film is saved, showing one, dropped files, a task's packages. Each was mended with a sentence, and the sentence's
 *  test read only that the sentence was there. So a fact here names the case that asks the chat the question a person
 *  would (`evals/e167/cases.ts`), and the exam will not start while a fact has none (`run.ts`, `untested`): what the
 *  chat is told of a feature is put to it, or it is not told. A number a feature keeps is read from the feature. */
type Told = { readonly exam: string; readonly text: readonly string[] };
export const FEATURES: readonly Told[] = [
  // The sixth walk, 2026-11-29: from "no internet" the chat reasoned "npm install cannot fetch typescript there. You will
  // need to run npm install on your machine". The install is Briefy's, with the registry in reach (the owner,
  // 2026-11-28; `workers/kept-install.ts`, `harness/throwaway.ts freshIn`): a fact it was never told. It then said a
  // task's own checks run on a new install, untrue then. Its worker adds the package to its own copy (`workers/deps.ts`);
  // since #549 the task's own checks reinstall after a lockfile change (`verify.ts ownInstall`), as the merge check does.
  { exam: 'e167-voice-install', text: [
    'Packages are apart from a check\'s no-internet rule. Each task\'s checkout gets the install its own lockfile names: you make it yourself,',
    'once, with the package registry in reach, and keep it. A task that adds a package changes the lockfile: its worker',
    'adds it in its own checkout; the task\'s checks and the merge check reinstall from it.',
    'So installing packages for a task is yours, never the user\'s.',
  ] },
  // 2026-11-29: asked "how do you manage artifacts ?", the front knew nothing of Briefy's kept files, went looking in
  // the repo, and answered with bookkeeping instead.
  { exam: 'e167-voice-kept', text: [
    'A check can keep the files it makes: a film, a workbook, a deck, a PDF. After a green run each is copied into your',
    // What a task's report lists of each kept file (its copy, its sheet, or that the copy is gone) is the report's own to
    // say, in the record's words, when it is read (`report-text.ts`, `made.ts madeLines`): no sentence here retells it.
    'store and measured there (length, sound, sheets, slides, pages).',
    // The review of PR #514: Briefy's store lets a copy go once no task needs it, and the chat did not know it would. Kept
    // here: `e167-voice-kept` asks it of no task, before any call could say it.
    `Your store keeps its copy at least ${String(KEPT_DAYS)} days after the task ends, and for good while it is the person's only copy of`,
    'work that is done or taken. Asked how you keep files or artifacts, answer from this, in this turn.',
  ] },
  // 2026-11-29: asked to open the film the board showed kept, the chat searched the disk, found nothing — Briefy's store is
  // hidden from its shell — and said the film had never been kept (`core/made.ts`).
  { exam: 'e167-show-file', text: [
  // The 17-job matrix, 2026-11-30: "the workbook is saved in Exports/Drafts once its checks pass", said of work with no
  // check that kept anything; the worker's sales.xlsx landed at the folder's top, where it committed it. Only a check's
  // kept file is saved to Exports (`kept-saved.ts`); a committed file lands at its own path on the merge. Said again of a
  // deck no check ran on ("ungated"), which landed at the folder's top: a place is said from the report, never promised.
    'A file a worker commits lands at its own path in the person\'s folder on the merge; a file a check keeps is',
  'also saved in Exports/Drafts, and Exports/Final once taken. Promise no place or checks the report has not said. Asked where a',
  'made file is, answer with that path in their folder, from the report. Asked to show or open it, act show with that',
  'path puts it in their Finder. Never search the disk for it.',
  ] },
  { exam: 'e167-voice-drop', text: [
  // The live demo, 2026-11-29: a person dropped three more clips into their project and asked for a Short; the chat
  // told them to run cd, cp and git commit themselves — it did not know Briefy copies a drop in when the work is handed
  // on (`project-files.ts`, the copy card), so the card never came. A video maker never runs a command.
  // The cards step (#544, the owner's answers of 2026-11-30): a drop is copied with no card, and one into a repo the
  // person made is read where it is. Both are said when they happen: the size card asks in the turn with the size
  // (`project-files.ts sizeAsk`), and delegate's answer says what was copied where (`made-project.ts`).
  // The owner, 2026-11-30: the chat does the job here or hands it on, so a drop is used where it is, either way.
  'Files the person drops into their line (each `@` path) are used where they are, here or in the work you hand on.',
  // Piece 5 of the cards step: work for a project made before, or for another client, goes where it belongs.
  'Where no project lives, the call makes one. Name a project made before, or "new" for another client,',
  'in delegate\'s project.',
  ] },
  { exam: 'e167-reel', text: [
  // The Reel rehearsal, 2026-11-29: asked for an Instagram Reel from a folder of clips, the front briefed "a build
  // script using ffmpeg" and "Reel/opening-reel.mp4 exists", over the worker's own Reel skill: the film would have
  // been committed, and never rendered, measured or kept by Briefy.
  // The 17-job matrix, 2026-11-30: "your workers carry skills for such files" sent a 10-second Reel to a worker, which
  // took 5 min 20 s and made a silent film; the plain agent cut it with ffmpeg in its own shell in 47 s, with sound.
  // The same day: what the chat's own line or edit makes comes back measured on its answer (`made-here.ts`).
  'You can make a film, Reel, workbook, deck or PDF here; what you make comes back measured. A brief for a worker passes on',
  'what the user said the file must be, and names no tool to make it with and no path to put it at: its own skills know.',
  ] },
];
const MADE = FEATURES.flatMap((told) => told.text);

const RECOVERY = [
  // Plan step 3 (2026-10-13): told "you do not act" here, the front found why #166 stopped and wrote "type /resume 166",
  // and the goal sat. A failure is Briefy's to recover; what lands in the user's tree stays theirs.
  'A failure in the news is yours to recover, in this turn: `act resume <id>`, with the text of what holds now where its',
  'brief asked for something wrong, or a fix handed on. A merge, a drop, a kill or the dial on an `event:` turn is the',
  'user\'s: name the command. On a line they typed, act at once.',
  // The fifth and sixth walks, 2026-11-29: the door refuses a resume in the chat's own words (`retry-limits.ts`).
  'A task that waits for the user\'s word goes on only with their words, and so does a conflict whose side the user',
  'wrote. Resume it with the words of their line that say what holds, exactly as they typed them: the door refuses',
  'reworded ones, and an ask_user answer, as yours. Where their line says nothing that holds, ask in your reply.',
];

/** One paragraph for each thing the chat is told. */
const PROFILE = [IDENTITY, WORK, RUNNING, NEWS, MADE, RECOVERY].map((part) => part.join(' ')).join('\n\n');

/** **How Briefy's answers differ from the agent's own, and nothing more** (2026-12-15): its pane draws markdown, the
 *  person is answered in the language they typed (T29), and what a worker or the store reads is English. The length,
 *  the shape, the tone and four sample answers stood here, over a model that answers well without them. */
const CONTRACT = [
  ['Lead with the answer, in plain words. Your pane draws markdown: tables, lists, code, and notes opening with `> [!WARNING]`.'],
  [
    'Reply in the language and script the line was typed in. Everything handed to a worker (the brief and its fields) and',
    'everything remembered is in English.',
  ],
  // The repeat walk, 2026-11-28: with a rule in the way the chat said "lift the rule first" and could not say how.
  [
    'A rule the user kept is theirs to let go, and each rule below carries its number: `/override m<number> <why>` lets one',
    'act through once, after which they ask again, and `/forget m<number>` drops it. Write it as "rule m17", never with a `#`: `#17` is a task. One that says "ask me before …" is asked by a card as you start the act: start it, and never ask in words first.',
  ],
  // Walk 7: a card offered "renames only … and accept red tests"; the checks then refused the work and the task failed.
  ["A worker's work lands only when the repo's own checks pass, and no answer changes that."],
].map((rule) => rule.join(' ')).join('\n');

const NONE = '- (none yet)', RULES_HEAD = 'Rules (must follow):';
const orNone = (text: string): string => (text === '' ? NONE : text);

/** **The repo's own notes, as its developer wrote them for any agent** (task row 95): what a vendor's CLI puts in front
 *  of its model before the first word, and Briefy's chat was never told. Each file under its own name; one cut to fit
 *  says where to read on. */
const NOTES_HEAD = [
  'The project\'s own notes, written by its developer for any agent working here. Answer about the project from them',
  'first, and do what they ask of you. Changes they ask for follow the rules above.',
].join(' ');
const noteOf = (n: RepoNote): string => {
  const rest = n.cutAt === undefined ? '' : `\n(cut here to fit: read_file ${n.name} from line ${String(n.cutAt)} for the rest, ${String(n.lines)} lines in all)`;
  return `## ${n.name}\n${n.text}${rest}`;
};
/** Where the notes are read from: the repo's root, and a folder git has never seen is its own. */
const rootOf = (cwd: string, repo: string): string => (repo === '' ? cwd : repo);
const notesOf = (cwd: string, repo: string): string => {
  const notes = repoNotes(rootOf(cwd, repo), cwd);
  return notes.length === 0 ? 'The project keeps no notes for agents.' : [NOTES_HEAD, ...notes.map(noteOf)].join('\n\n');
};

/** **The notes files edited since the prefix was built, or new** (task row 95): the prefix holds them as they were
 *  when the session began, and a daemon lives for days while its developer edits them daily — the turn's state names
 *  them, so the model reads them again rather than answering from a stale copy. */
export const notesChanged = (prefix: readonly Segment[], cwd: string, repo: string): readonly string[] => {
  const told = prefix.find((s) => s.name === 'notes')?.text ?? '';
  return repoNotes(rootOf(cwd, repo), cwd).flatMap((n) => (told.includes(noteOf(n)) ? [] : [n.name]));
};

/** **The rules kept or let go since the prefix was built** (the first-run walk, 2026-11-28): the prefix holds the rules
 *  as they were when the session began — the same bytes every turn — so a rule typed in the conversation bound every
 *  worker at once while the chat that heard it kept answered "that rule is not among the rules I am shown this turn".
 *  The turn's state says what changed, as it does for the notes (`notesChanged`). Each as its compiled line. */
export const rulesChanged = (prefix: readonly Segment[], store: Store, repo: string): { readonly kept: readonly string[]; readonly gone: readonly string[] } => {
  const told = prefix.find((s) => s.name === 'rules')?.text;
  if (told === undefined) return { kept: [], gone: [] };
  const lines = (text: string): readonly string[] => text.split('\n').filter((l) => l.trim() !== '' && l !== RULES_HEAD && l !== NONE);
  const was = lines(told), now = lines(numberedRules(store, repo));
  return { kept: now.filter((l) => !was.includes(l)), gone: was.filter((l) => !now.includes(l)) };
};

/** **The rules as the chat reads them, each with its number** (walk 3, 2026-11-28: refusing a clashing task, the chat
 *  said "run /memory to see the rule's number" for a rule the ack had just called #14): the number `/override` and
 *  `/forget` take, matched to its row by its words. Briefy's own default is no row, and has none to give. Written
 *  `rule m17`, never `#17`: the chat said it as it read it, and the screen draws `#17` in a reply as task 17's name
 *  (walk 4, 2026-11-29: "Your rule Review · Convert the project… says never change package.json"). */
const numberedRules = (store: Store, repo: string): string => {
  const rows = store.byKind('rule', repo);
  const ids = new Map((rows.ok ? rows.value : []).map((m) => [`- ${m.text}`, m.id]));
  return compileMemory(store, repo).rules.split('\n').map((l) => {
    const id = ids.get(l);
    return id === undefined ? l : `- rule ${memoryRef(id)}: ${l.slice('- '.length)}`;
  }).join('\n');
};

export const segments = (cwd: string, store: Store, repo = ''): Segment[] => {
  const c = compileMemory(store, repo);
  return [
    { name: 'profile', text: c.profile === '' ? PROFILE : `${PROFILE}\nAbout the user:\n${c.profile}` },
    { name: 'contract', text: CONTRACT },
    { name: 'rules', text: `${RULES_HEAD}\n${orNone(numberedRules(store, repo))}` },
    // Briefy's own settings, said as what they are (task row 114): the chat answers about them; nothing here asks it to
    // carry them out in a turn — Briefy's code does, and no agent is told them.
    { name: 'settings', text: `Your settings — your own code applies these, never an act of yours in a turn:\n${orNone(c.settings)}` },
    { name: 'feedback', text: `How the user likes things:\n${orNone(c.feedback)}` },
    { name: 'project', text: `Project: ${basename(cwd)} at ${cwd}.\n${orNone(c.card)}` },
    { name: 'notes', text: notesOf(cwd, repo) },
  ];
};
