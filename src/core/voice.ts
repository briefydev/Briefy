// The supervisor's voice, written so a program can check it (§27 P8). A staff engineer answers with the answer:
// the first line carries it — a number, a path, a task id, a verdict, a next step — and the whole reply is short
// unless being explained is what was asked for.
//
// **Every judge here is code or a list, never an adjective.** "Plain words, no hedging" is not checkable, so it
// is not claimed: what is checked is the shape of the first line, the number of lines, and a list of openers
// that are filler by definition. A rule nothing can count does not get a number — it gets the prefix's contract
// and a human's eye (E78's note says which is which).
//
// What counts against a budget is a line that *says* something: `saidLines` owns that, in `core/words.ts`.
import { saidLines } from './words.js';

/** Lines a reply is asked to be. Four for an answer (task row 81, the owner: "people struggle for ugly responses and
 *  they keep on saying answer me in precise way"): the answer, and at most three lines that it needs. Twelve is R24's
 *  ceiling, for a reply that was *asked* to explain. Both are what the model is told is usual, never a cut: a needed
 *  fact is never dropped to stay short (task row 95, the owner: "noone will use briefy chat if its not the smartest"),
 *  and since 2026-11-26 the prefix says so as a length that is usual, not a limit (`harness/prefix-segments.ts`) — a
 *  model holds a hard limit so closely that its prose turns choppy. Briefy's own replies are held to four (E78), and
 *  twice twelve is where a long answer's tail folds (`ui/screens/streamed.ts foldAt`). */
export const VOICE = { answerLines: 4, explainedLines: 12 } as const;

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
export const PATH = /(?<![\w.@~-])[\w.@~-]+\/[\w./@~-]+|\b[\w-]+\.(?:[a-z]{1,5})\b/u;
