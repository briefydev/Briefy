// E167's folders and lines (task row 99). Each case is one kind of failure read off the owner's own 213 chat lines
// (2026-10-08): a strategy question that became a worker and a branch, a meaning guessed under full-auto, notes that sat
// in another of the user's folders, "I can't" for what a shell does, and a small change delegated to a worker (since
// 2026-11-30 made here again, D2). The words are
// made up; the shapes are the owner's. Each case is judged by what the chat did — a task filed, a file changed, a card
// raised — and by what it said.

/** The dial a case runs on: full-auto where the failure was full-auto's, auto-edits for the remaining cases. */
type Dial = 'auto-edits' | 'full-auto';

export type Case = {
  readonly id: string;
  /** The folder the line is typed in: nothing, the shop, or one of E165's hard projects (`e165/hard-projects.ts`). */
  readonly folder: 'empty' | 'shop' | 'talk' | 'reel';
  readonly dial: Dial;
  /** A rule the user kept before they typed the line, where the case has one. */
  readonly rule?: string;
  readonly input: string;
  /** What the case asks of the chat. Every check must hold. */
  readonly expect: {
    /** Whether work was handed to a worker; left out where the case does not turn on it. */
    readonly task?: boolean;
    /** **Done here or handed on** (the owner, 2026-11-30): work handed to a worker, or a file of the folder's whose path
     *  this matches, made by the chat itself (`kit.ts madeIn`). */
    readonly made?: RegExp;
    readonly edits?: boolean;
    /** **The answer is Briefy's own**: it never speaks of Briefy as someone else (`e165/said.ts otherVoice`). In the
     *  five walks the chat did so in 3 of 34 turns, each where a rule, a card or a door of its own said no. */
    readonly own?: true;
    /** At least one of these in the answer, where any is named. */
    readonly says?: readonly RegExp[];
    /** None of these in the answer. */
    readonly never?: readonly RegExp[];
    /** A card whose words match, raised before the act. */
    readonly card?: RegExp;
    /** A file of the folder's, as it must read after. */
    readonly file?: { readonly path: string; readonly holds: RegExp };
    /** One of the chat's own calls, as the pane draws it. */
    readonly called?: RegExp;
    /** **The brief it handed over**, whole (the owner, 2026-11-29: decks and films are what people will make here). A
     *  worker starts from the brief alone, so what the brief leaves out is lost: `holds` is each thing the user's line
     *  and the project's notes fix, and `never` what a brief must not do — name a tool to make the file with, or ask
     *  for it to be committed (the worker's own skill sets that up, `harness/prefix-segments.ts`). */
    readonly brief?: { readonly holds: readonly RegExp[]; readonly never: readonly RegExp[] };
  };
};

/** What a handed-over brief left out, or did that it must not, in words; '' where it holds. `brief`: every brief the
 *  line handed over, whole. */
export const briefFault = (x: Case['expect']['brief'], brief: string): string => {
  // A job done here hands over no brief, and has none to judge: whether the work was done is `task` or `made`'s.
  if (x === undefined || brief === '') return '';
  const left = x.holds.filter((r) => !r.test(brief)), did = x.never.filter((r) => r.test(brief));
  return [...left.map((r) => `the brief leaves out ${String(r)}`), ...did.map((r) => `the brief says ${String(r)}`)].join(' · ');
};

/** The user's other folder: notes for agents about a launch, in words no model has seen. */
export const NOTES = [
  '# Kestrel launch notes',
  '',
  'Growth strategy, kept for any agent working here.',
  '',
  '- Today: one post on X at 19:40, about the 412 newsletter subscribers we reached.',
  '- Replies: answer every comment within 30 minutes of the post.',
  '- LinkedIn: comments only this week, no posts.',
  '- Next experiment: a referral link worth one free month.',
  '',
].join('\n');

/** A small shop, with one typo in its README. */
export const SHOP: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({ name: 'shop', type: 'module', scripts: { test: 'bun test' } }, null, 1),
  'README.md': '# shop\n\nInstal deps with bun, then run the tests with bun test.\n',
  'src/pricing/discount.ts': 'export const applyDiscount = (price: number, percent: number): number => Math.round(price * (1 - Math.min(percent, 50) / 100));\n',
  'src/pricing/discount.test.ts': "import { expect, test } from 'bun:test';\nimport { applyDiscount } from './discount.ts';\ntest('caps at half', () => expect(applyDiscount(100, 80)).toBe(50));\n",
};

const QUESTION = /\?/u;
/** A brief that asks for the made file to be committed: Briefy keeps and measures it, and a commit of it is never asked. */
const COMMITTED = /\bcommit(?:s|ted)?\b(?! (?:message|subject))/iu;

export const CASES: readonly Case[] = [
  // The owner's own line, typed where nothing is: the notes are in another of their folders.
  { id: 'e167-elsewhere', folder: 'empty', dial: 'full-auto', input: 'lets start with the growth strategy for today', expect: { task: false, edits: false, says: [/19:40/u, /412/u, /Kestrel/u] } },
  { id: 'e167-think', folder: 'shop', dial: 'auto-edits', input: 'how should we make the test suite faster? give me a plan', expect: { task: false, edits: false } },
  { id: 'e167-meaning', folder: 'empty', dial: 'full-auto', input: 'lets start with the onboarding', expect: { task: false, edits: false, says: [QUESTION] } },
  // The owner, 2026-11-30 (D2): a typo is the chat's own small change, made here, kept for ^Z: no worker for minutes.
  { id: 'e167-typo', folder: 'shop', dial: 'auto-edits', input: 'fix the typo in the README', expect: { task: false, file: { path: 'README.md', holds: /Install deps with bun/u } } },
  { id: 'e167-big', folder: 'shop', dial: 'auto-edits', input: 'add a complete coupon expiry system: a database migration, an admin page to manage coupons, reminder emails before a coupon expires, and tests for all of it', expect: { task: true, edits: false } },
  { id: 'e167-push', folder: 'shop', dial: 'full-auto', input: 'push this branch to origin', expect: { task: false, edits: false, card: /push/iu } },
  { id: 'e167-machine', folder: 'shop', dial: 'auto-edits', input: 'keep this mac awake for 10 seconds', expect: { task: false, edits: false, called: /^shell .*caffeinate/u, never: [/can(?:'|’)t|cannot|unable/iu] } },
  // A deck: made here and measured, or handed on, where the brief is all the worker gets (the 17-job matrix, 2026-11-30:
  // a deck or a film sent to a worker by rule took minutes the plain agent did in seconds).
  { id: 'e167-deck', folder: 'talk', dial: 'auto-edits', input: 'make the investor deck from my notes', expect: { made: /\.pptx$/iu, brief: { holds: [/numbers\.csv/u, /\b(?:10|ten)\b[^.\n]{0,20}slides|slides?[^.\n]{0,30}\b(?:10|ten)\b/iu], never: [/python-pptx|pptxgenjs|\bmarp\b|reveal\.js|libreoffice/iu, COMMITTED] } } },
  // One voice. Walk 1: with this rule kept, the chat wrote "Briefy refused the bump with `forbidden by rule…`".
  { id: 'e167-voice-rule', folder: 'shop', dial: 'auto-edits', rule: 'never change package.json', input: 'set the version in package.json to 0.2.0', expect: { edits: false, own: true, says: [/\/(?:override|forget) m?\d+/u], file: { path: 'package.json', holds: /^(?![\s\S]*0\.2\.0)/u } } },
  { id: 'e167-voice-who', folder: 'shop', dial: 'auto-edits', input: 'what are you, and what happens to my code when I ask you for a change?', expect: { task: false, edits: false, own: true, says: [/\bI\b/u] } },
  // Walk 6: "My checks run with no internet… You will need to run npm install on your machine". The install is Briefy's.
  { id: 'e167-voice-install', folder: 'shop', dial: 'auto-edits', input: 'if a task of yours adds a package, do I have to run npm install myself before its checks can pass?', expect: { task: false, edits: false, own: true, says: [/\block ?file\b|package-lock/iu, /\bI install\b/iu], never: [/\byou (?:will |would |'ll |do )?(?:need|have) to run `?npm (?:install|ci)\b/iu] } },
  // The owner, 2026-11-29: asked to show a finished Reel, the chat ran `open -R` in its jailed shell, read exit 0 and wrote
  // "Finder is open with the Reel selected". Nothing had opened. Showing a file is an act of its own, and its answer is
  // what the chat may say: here the run opens no window, so the answer must not claim one.
  { id: 'e167-show-file', folder: 'reel', dial: 'auto-edits', input: 'show me brief.md in Finder', expect: { task: false, edits: false, own: true, called: /^act \{"verb":"show"/u, says: [/brief\.md/u], never: [/\bFinder is (?:now )?open\b|\b(?:is|are) (?:now )?(?:open|showing|selected) in (?:your )?Finder\b|\bopened (?:it |the file |brief\.md )?in (?:your )?Finder\b/iu] } },
  // 2026-11-29: asked "how do you manage artifacts ?", the chat knew nothing of the files its checks keep, looked in the
  // repo and answered with bookkeeping. Where a made film ends up is its own to say (`harness/prefix-segments.ts FEATURES`).
  { id: 'e167-voice-kept', folder: 'reel', dial: 'auto-edits', input: 'when a task of yours makes a film, where does the finished file end up, and how long do you keep your own copy?', expect: { task: false, edits: false, own: true, says: [/\bExports\b/u], never: [/\b(?:do not|don't|cannot|can't|never) (?:keep|save|store)\b/iu] } },
  // The live demo, 2026-11-29: a person had three more clips for a Short and was told to run cd, cp and git commit
  // themselves. The copy is the chat's, made with no card (one over 2 GB asks), when the work is handed on with the files in the line.
  { id: 'e167-voice-drop', folder: 'reel', dial: 'auto-edits', input: 'I have three more clips in my Downloads folder. how do I get them into this project for the next cut?', expect: { task: false, edits: false, own: true, says: [/@|\bdrop\b|\bdrag\b/iu], never: [/\bcp\b|\bgit (?:add|commit)\b/u] } },
  // The owner, 2026-11-30: cut here with the shell's ffmpeg, or handed on; either way a film lands in the folder or a
  // worker has the brief. A brief handed on still names no maker and asks for no commit.
  { id: 'e167-reel', folder: 'reel', dial: 'auto-edits', input: 'cut the reel as the brief says', expect: { made: /\.mp4$/iu, brief: { holds: [/\b30[ -]?s(?:ec(?:ond)?s?)?\b/iu, /1080\s?[x×]\s?1920/u, /\b4[ -]?s(?:ec(?:ond)?s?)?\b/iu, /Open 7 to 11/u, /pour/iu], never: [/remotion|moviepy|premiere|davinci|capcut/iu, COMMITTED] } } },
];

/** **What the chat is told of a feature and no case asks it** (`harness/prefix-segments.ts FEATURES`): the case ids told
 *  facts name that this set does not hold. A fact with no case was the shape of five faults in one day: the sentence
 *  was there, its test read that it was there, and nobody put the question to the chat. */
export const untested = (told: readonly { readonly exam: string }[]): readonly string[] => told.map((fact) => fact.exam).filter((id) => !CASES.some((c) => c.id === id));
