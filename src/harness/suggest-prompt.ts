// The guess at your next line, asked and read (task row 96): the words put to the model, the line read back, and the
// lines no guess may be. Pure — the past, the answer and the board in; a prompt out, then a reply in, a guess out.
//
// **The rule was measured, not written** (the owner's own lines replayed, 2026-10-08, a blind judge): the reference
// CLI's own wording — "would they think 'I was just about to type that'?" — was right 17% of the time it spoke on a
// mid-size model (150 spots), and no confidence it gave lifted that past 28%. This one, which says how rarely a bare
// yes is theirs and shows their own lines in like spots, was right 33% of the time at a confidence of 65 or more (20
// of 61, E166, two runs on 30 days) and 50% at 80 or more (12 of 24) — then 6 of 11 on 400 fresh moments of 60 days:
// spoken after 3 to 5 answers in 100. The bar `SURE` stands at 80. 99% was reached by no wording or model tried: what a person types next is mostly new — after
// a question it could answer with a bare yes, the owner typed one 12% of the time.
import { z } from 'zod';
import { attempt } from '../core/result.js';
import { plain, likeSpots, phrasesOf, shortShare, type Past } from './suggest-past.js';

/** The confidence a guess must state to be shown when only sure guesses are (`/suggest sure`): the measured best. */
export const SURE = 80;
/** How much of the answer is shown: its end, which is what the next line answers. */
const SAID_CHARS = 2500;
/** Of each like spot, how much of its answer is shown. */
const SPOT_CHARS = 240;
const LINE_CHARS = 300;
const EARLIER = 3;
const PHRASES = 30;
const SPOTS = 4;
const BOARD_CHARS = 1500;
const PERCENT = 100;

const RULE = `[Guess mode: guess the very next line the developer will type into Briefy's chat. Do nothing else: no tools, no answer to them.]

A wrong guess is drawn in their input box; a right one saves them typing. Stay silent unless you are nearly certain.
THE TEST: would they think "I was just about to type that" and send it as it is?

Most lines a developer types bring something new: a correction, an extra instruction, a question, a new idea. So guess a line only when the screen leaves nothing to add:
- The answer asked one plain yes/no question about the very next step, gave no choices and raised no doubt, and their earlier lines answer such questions briefly. Then: their own usual yes, in their words.
- They are in a loop they drive with the same short line each round, and the answer is one more round of it.
- The answer told them exactly what to type.
Otherwise the line is empty: after a report, a plan, findings, options, an error, a question about details, or anything open.

Use their own words. Never: thanks or praise, a question, Briefy's voice ("Let me", "I'll"), two sentences, more than 12 words.`;

const REPLY = 'Reply with JSON only: {"line": "<their next line, or empty>", "sure": <0-100: how likely their real next line asks for exactly this>}';

const bullets = (lines: readonly string[]): string => lines.map((l) => `- ${l}`).join('\n');
const oneLine = (text: string, n: number): string => text.replace(/\s+/gu, ' ').trim().slice(-n);

/** What is on their screen and what they have typed before: the parts of the prompt that are theirs. */
const theirs = (past: Past, said: string): readonly string[] => {
  const earlier = past.lines.slice(-EARLIER).map((l) => l.slice(0, LINE_CHARS));
  const phrases = phrasesOf(past.lines, PHRASES).map((p) => `${p.line}  (${String(p.times)}x)`);
  const spots = likeSpots(past.spots, said, SPOTS).map((s) => `the answer ended: "${oneLine(s.said, SPOT_CHARS)}"\n  they typed: ${s.next.slice(0, LINE_CHARS)}`);
  const share = Math.round(shortShare(past.lines) * PERCENT);
  return [
    ...(past.lines.length === 0 ? [] : [`From their history: ${String(share)}% of their lines are a reply of three words or fewer.`]),
    ...(earlier.length === 0 ? [] : [`Their latest lines, oldest first:\n${bullets(earlier)}`]),
    ...(phrases.length === 0 ? [] : [`Their usual short lines, most used first:\n${bullets(phrases)}`]),
    ...(spots.length === 0 ? [] : [`What they typed before, after answers like this one:\n${bullets(spots)}`]),
  ];
};

/** The whole question: the rule, their history, the board as it stands, the answer on their screen, the reply's shape. */
export const guessPrompt = (o: { readonly past: Past; readonly said: string; readonly board: string }): string =>
  [
    RULE,
    ...theirs(o.past, o.said),
    ...(o.board === '' ? [] : [`Briefy's board and cards now:\n${o.board.slice(0, BOARD_CHARS)}`]),
    `Briefy's last answer, as on their screen (its end matters most):\n<<<\n${o.said.slice(-SAID_CHARS)}\n>>>`,
    REPLY,
  ].join('\n\n');

export type Guess = { readonly line: string; readonly sure: number };

const NONE: Guess = { line: '', sure: 0 };
const guessShape = z.object({ line: z.string().catch(''), sure: z.number().catch(0) });

/** The reply read as a guess — the object in it, from its first brace to its last, as a model may wrap it in a fence —
 *  and none where it holds no object of that shape. */
export const readGuess = (reply: string): Guess => {
  const from = reply.indexOf('{');
  const to = reply.lastIndexOf('}');
  if (from === -1 || to < from) return NONE;
  const json = attempt((): unknown => JSON.parse(reply.slice(from, to + 1)));
  const parsed = guessShape.safeParse(json.ok ? json.value : null);
  return parsed.success ? { line: parsed.data.line.trim(), sure: parsed.data.sure } : NONE;
};

const MAX_WORDS = 12;
const MAX_CHARS = 100;
/** The words a single-word guess may be: the answers that are whole in one word (the reference CLI's own list), and
 *  any phrase of yours. A lone "Tests" is a label, not a line. */
const ONE_WORD: ReadonlySet<string> = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'push', 'commit', 'deploy', 'stop', 'continue', 'check', 'next', 'no']);

/** **What no guess may be** — the reference CLI's own filters, read off its program (2.1.294): talk about guessing,
 *  a label, praise, the assistant's voice, more than one sentence, formatting, or too long to be a line. */
const REFUSED: readonly RegExp[] = [
  /^(?:nothing|none|no suggestion|silence|stay silent|empty)\b/iu,
  /^\(.*\)$|^\[.*\]$/u,
  /^(?:api error|prompt is too long|request timed out|invalid api key)/iu,
  /^\w+:\s/u,
  /[.!?]\s+[A-Z]/u,
  /[\n*]/u,
  /\b(?:thanks|thank you|looks good|sounds good|that works|that worked|nice|great|perfect|makes sense|awesome|excellent)\b/iu,
  /^(?:let me|i'll|i've|i'm|i can|i would|i think|i notice|here's|here is|here are|that's|this is|this will|you can|you should|you could|sure,|of course|certainly)/iu,
  /\?\s*$/u,
];

/** Whether a guess may be shown at all, whoever made it: a line of a few words, in the developer's voice. */
export const fitLine = (line: string, phrases: readonly string[]): boolean => {
  const words = plain(line).split(' ').filter((w) => w !== '');
  if (words.length === 0 || words.length > MAX_WORDS || line.length >= MAX_CHARS) return false;
  if (words.length === 1 && !ONE_WORD.has(words[0] ?? '') && !phrases.includes(plain(line)) && !line.startsWith('/')) return false;
  return !REFUSED.some((r) => r.test(line.trim()));
};

/** Your phrases as `fitLine` compares them. */
export const phraseKeys = (past: Past): readonly string[] => phrasesOf(past.lines, PHRASES).map((p) => plain(p.line));
