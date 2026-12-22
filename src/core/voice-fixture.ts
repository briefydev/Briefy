// F-e78's deterministic reply judge, moved unchanged from voice.ts after its eval retired.
// Only tests score replies; the product uses the shared voice contract, never this verdict.
//
// **And a reading of one answer** (`readingOf`, the owner, 2026-11-26: "nothing should be vague", "avoid being
// robotic", as Briefy's default): what a program can count in an answer's prose. It is lists, counts and regular
// expressions, never a model. It cannot tell whether an answer is right, whether it answered what was meant, or
// whether a doubt was earned — a made-up path passes "names a fact" — so it scores a run of answers beside a
// person's eye, and decides nothing in the product.
import { alike, saidLines } from './words.js';
import { VOICE } from './voice.js';

/** Openers that say nothing: praise, throat-clearing, narration of what is about to happen, and the one phrase
 *  no product should ever print about itself. The list *is* the judge, so it is data and it is short. */
export const FILLER: readonly string[] = [
  'great question',
  'good question',
  "i'd be happy to",
  'i would be happy to',
  'happy to help',
  'certainly',
  'of course',
  'absolutely',
  'as an ai',
  'as a large language model',
  'let me',
  'i will now',
  "i'll go ahead",
  'thanks for asking',
  'i hope this helps',
  'sure',
];

/** The filler this text opens with, or null. Anchored at the start of a line: "certainly" inside a sentence about
 *  a certainty is not an opener, and a judge that fired on it would be measuring English, not voice. */
export const fillerIn = (text: string): string | null => {
  const heads = saidLines(text).map((l) => l.replace(/^[\s>*_#·•\-–—]+/u, '').toLowerCase());
  // The phrase has to *end* where it ends: `sure` opens a reply, `surely` opens a sentence about certainty, and
  // a judge that could not tell them apart would be measuring English rather than voice.
  const opens = (head: string, f: string): boolean => head.startsWith(f) && !/[a-z']/u.test(head.charAt(f.length));
  return FILLER.find((f) => heads.some((h) => opens(h, f))) ?? null;
};

/** A path or a file: a slash between words, or a name with an extension. E108's language judge takes these out
 *  before it counts a script (T29): a path stays English whatever the line's language. */
const PATH = /(?<![\w.@~-])[\w.@~-]+\/[\w./@~-]+|\b[\w-]+\.(?:[a-z]{1,5})\b/u;

/** Being explained is something you ask for: `/why` and `/report` exist for it, and so do these words. */
const EXPLAIN = /^\/(?:why|report|help|trace|hunks|memory|models|grants|board|status|diff)\b|\b(?:explain|walk me through|in detail|step by step|elaborate|teach me|how does it work)\b/iu;

export const askedToBeExplained = (input: string): boolean => EXPLAIN.test(input.trim());

/** How many lines this input's answer may be. */
export const lineBudget = (input: string): number => (askedToBeExplained(input) ? VOICE.explainedLines : VOICE.answerLines);

/** `#12`, `g3` — a task or goal by its id. */
const ID = /(?:^|[\s(#])#\d+|\bg\d+\b/u;
const NUMBER = /\d/u;
/** A word wearing a code fence or a slash command is a name, and naming the thing *is* the answer. */
const NAMED = /`[^`]+`|(?:^|\s)\/[a-z]+\b/u;

/** The verbs a short answer is built from — said, done, judged, or pointed at. A closed list, because "contains
 *  a verb" has to mean something a program can decide; a first line that carries none of these and no number, no
 *  path and no id is a preamble, which is exactly what this exists to catch. */
const VERBS = [
  'is', 'are', 'was', 'were', 'has', 'have', 'had', 'no', 'not', 'none', 'nothing', 'yes',
  'ran', 'run', 'runs', 'running', 'set', 'sets', 'added', 'changed', 'kept', 'wrote', 'writes', 'reads',
  'failed', 'fails', 'passed', 'passes', 'merged', 'merges', 'started', 'stopped', 'queued', 'done',
  'answers', 'answered', 'says', 'said', 'needs', 'needed', 'takes', 'took', 'gives', 'gave', 'shows',
  'use', 'try', 'type', 'fix', 'see', 'name', 'names', 'named', 'call', 'make', 'made', 'want', 'wants',
  'can', 'cannot', "can't", 'will', 'would', 'should', 'must', 'does', 'do', 'did', 'lists', 'holds',
  'spent', 'priced', 'revoked', 'forgot', 'dismissed', 'parked', 'waiting', 'ready', 'mode', 'front',
] as const;
const VERB = new RegExp(`\\b(?:${VERBS.join('|')})\\b`, 'iu');

/** The first line carries the answer: an id, a number, a path, a named thing, or a verb. */
export const firstLineAnswers = (text: string): boolean => {
  const first = saidLines(text)[0];
  if (first === undefined) return false;
  return [ID, NUMBER, PATH, NAMED, VERB].some((r) => r.test(first));
};

export type Verdict = { readonly ok: boolean; readonly why: string; readonly lines: number; readonly budget: number; readonly leads: boolean; readonly filler: string | null };

/** One reply, judged: leads with the answer, inside its line budget, opens with no filler. */
export const voiceOf = (input: string, text: string): Verdict => {
  const lines = saidLines(text).length;
  const budget = lineBudget(input);
  const filler = fillerIn(text);
  const leads = firstLineAnswers(text);
  const why = [leads ? '' : 'the first line carries no answer', lines <= budget ? '' : `${String(lines)} lines over ${String(budget)}`, filler === null ? '' : `filler: ${filler}`].filter((w) => w !== '').join(' · ');
  return { ok: why === '', why, lines, budget, leads, filler };
};

/** A sentence is long past this many words: ASD-STE100 rule 6.3 ("a maximum of 25 words" in a description) and
 *  GOV.UK ("split up sentences that are over 25 words long"). The one bar here with a published number. */
const LONG_SENTENCE = 25;
/** Ours, with no published number behind them: one doubt in this many words is honest and more is hedging; an answer
 *  of this many sentences that names no fact in any of them is vague; a heading belongs on no answer this short. */
const WORDS_A_HEDGE = 50;
const VAGUE_FROM = 3;
const HEADED_FROM = 6;
/** The question said back: this much of its words in the first sentence, on a question of at least this many. */
const SAID_BACK = 0.8;
const ASKED_WORDS = 4;

/** Words that make a claim fuzzier (Lakoff's "hedges"; LIWC's "tentative"), and the disclaimers that stand for one. */
const HEDGES = ['maybe', 'perhaps', 'possibly', 'probably', 'might', 'could be', 'may be', 'seems', 'appears to', 'generally', 'typically', 'usually', 'somewhat', 'fairly', 'sort of', 'kind of', 'i think', 'i believe', 'it depends', 'important to note', 'in general', 'more or less', 'roughly'] as const;
/** A formula where the answer should end (the Wikipedia editors' list; the Gemini CLI's "no postambles"). An offer of
 *  the next step is no formula: "Want me to file a fix?" is the answer's last useful line. */
const CLOSERS = ['i hope this helps', 'hope this helps', 'hope that helps', 'let me know if', 'feel free to', 'happy to help', 'is there anything else', 'in summary', 'in conclusion', 'to summarize'] as const;
/** The long word where a short one says it (plainlanguage.gov's swaps), and the words that mark a machine's prose
 *  (the Wikipedia editors' list, 2026-11): each has a plain twin. Words with a plain technical meaning are not here. */
const STUFFY = ['utilize', 'utilise', 'in order to', 'prior to', 'subsequent to', 'in the event', 'commence', 'facilitate', 'leverage', 'delve', 'pivotal', 'testament', 'tapestry', 'multifaceted', 'seamless', 'additionally', 'furthermore', 'moreover'] as const;

const listed = (words: readonly string[]): RegExp => new RegExp(`\\b(?:${words.join('|')})\\b`, 'giu');
const HEDGE = listed(HEDGES);
const STUFF = listed(STUFFY);
/** Two clauses joined by a dash (task row 81), and a comment tacked on after a comma or built on "not just … but". */
const DASHED = /\s[—–]\s|\s--\s/gu;
const TACKED = /,\s+(?:ensuring|highlighting|underscoring|emphasizing|showcasing|reflecting)\b|\bnot (?:just|only)\b[^.\n]*\bbut\b/giu;
const ASKED_BACK = /^(?:you(?:'|’)re asking|you asked|so you want|the question is)\b/iu;
const FENCED = /```[\s\S]*?(?:```|$)/gu;
const MARKED = /^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+/u;
const SPAN = /`[^`]*`/gu;

/** An answer's prose a line at a time: no fenced code, no table row, no list or heading mark. */
const proseLines = (text: string): readonly string[] => saidLines(text.replace(FENCED, ' ')).filter((l) => !/^\s*\|/u.test(l)).map((l) => l.replace(MARKED, ''));

/** Its sentences: a line is at least one, and a full stop, a question or an exclamation ends one inside it. */
const sentencesOf = (text: string): readonly string[] => proseLines(text).flatMap((l) => l.split(/(?<=[.!?])\s+/u)).filter((x) => /\p{L}/u.test(x));

/** The words of a sentence: what is left once code and paths, which are names and not words, are out of it. */
const wordsOf = (sentence: string): number => sentence.replace(SPAN, ' ').split(/\s+/u).filter((w) => /\p{L}/u.test(w) && !PATH.test(w)).length;

/** A sentence that names something to act on: a number, an id, a path, a command, or a name in a code span. */
const namesFact = (sentence: string): boolean => [ID, NUMBER, PATH, NAMED].some((r) => r.test(sentence));

const found = (re: RegExp, text: string): readonly string[] => [...text.matchAll(re)].map((m) => m[0].toLowerCase().trim());

/** Whether the first sentence only says the question back. */
const saidBack = (input: string, first: string): boolean => ASKED_BACK.test(first.trim()) || (input.trim().split(/\s+/u).length >= ASKED_WORDS && !namesFact(first) && alike(input, first) >= SAID_BACK);

/** The formula an answer ends on, or null: looked for in its last line that says something. */
const closerIn = (text: string): string | null => {
  const last = (proseLines(text).at(-1) ?? '').toLowerCase();
  return CLOSERS.find((x) => last.includes(x)) ?? null;
};

export type Reading = {
  readonly words: number;
  readonly sentences: number;
  /** The longest sentence in words, how many run past twenty-five, and the longest less the shortest. */
  readonly longest: number;
  readonly long: number;
  readonly spread: number;
  /** Sentences that name no number, id, path or command. */
  readonly bare: number;
  readonly hedges: readonly string[];
  readonly stuffy: readonly string[];
  /** Clauses joined by a dash, and comments tacked onto a sentence. */
  readonly dashed: number;
  readonly tacked: number;
  readonly closer: string | null;
  readonly restates: boolean;
  /** Its formatting: list items, headings, and spans in bold. */
  readonly bullets: number;
  readonly headings: number;
  readonly bold: number;
  /** What is off, in words — empty where nothing counted is. */
  readonly faults: readonly string[];
};

type Counted = Omit<Reading, 'faults'>;

/** What is off in what was counted, each as the line a person would read; '' where that count is fine. */
const FAULTS: readonly ((r: Counted, lines: number) => string)[] = [
  (r) => (r.long > 0 ? `a sentence of ${String(r.longest)} words` : ''),
  (r) => (r.hedges.length > Math.max(1, Math.floor(r.words / WORDS_A_HEDGE)) ? `${String(r.hedges.length)} hedges in ${String(r.words)} words: ${r.hedges.join(', ')}` : ''),
  (r) => (r.sentences >= VAGUE_FROM && r.bare === r.sentences ? `no number, name, path or command in ${String(r.sentences)} sentences` : ''),
  (r) => (r.stuffy.length > 0 ? `stuffy: ${r.stuffy.join(', ')}` : ''),
  (r) => (r.dashed > 0 ? `${String(r.dashed)} clauses joined by a dash` : ''),
  (r) => (r.tacked > 0 ? `${String(r.tacked)} comments tacked on` : ''),
  (r) => (r.closer === null ? '' : `ends on a formula: ${r.closer}`),
  (r) => (r.restates ? 'says the question back' : ''),
  (r, lines) => (r.headings > 0 && lines < HEADED_FROM ? 'a heading on a short answer' : ''),
];
const faultsIn = (r: Counted, lines: number): readonly string[] => FAULTS.map((fault) => fault(r, lines)).filter((f) => f !== '');

/** **One answer, read**: what can be counted in its prose, and what of that is off. Code blocks, table rows, code
 *  spans and paths are no prose: a command is as long as it is. */
export const readingOf = (input: string, text: string): Reading => {
  const sentences = sentencesOf(text);
  const sizes = sentences.map(wordsOf);
  const prose = proseLines(text).join('\n').replace(SPAN, ' ');
  const counted: Counted = {
    words: sizes.reduce((n, w) => n + w, 0),
    sentences: sentences.length,
    longest: Math.max(0, ...sizes),
    long: sizes.filter((w) => w > LONG_SENTENCE).length,
    spread: sizes.length === 0 ? 0 : Math.max(...sizes) - Math.min(...sizes),
    bare: sentences.filter((x) => !namesFact(x)).length,
    hedges: found(HEDGE, prose),
    stuffy: found(STUFF, prose),
    dashed: found(DASHED, prose).length,
    tacked: found(TACKED, prose).length,
    closer: closerIn(text),
    restates: saidBack(input, sentences[0] ?? ''),
    bullets: saidLines(text.replace(FENCED, ' ')).filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+/u.test(l)).length,
    headings: saidLines(text.replace(FENCED, ' ')).filter((l) => /^#{1,6}\s+/u.test(l)).length,
    bold: found(/\*\*[^*\n]+\*\*/gu, text.replace(FENCED, ' ')).length,
  };
  return { ...counted, faults: faultsIn(counted, saidLines(text).length) };
};
