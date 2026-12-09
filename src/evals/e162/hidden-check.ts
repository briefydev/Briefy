// What a failing hidden check said, kept for the result row (`what-happened.ts`). Every oracle here answered with a
// bare yes or no and threw its child's output away, so a row read `oracle=FAIL` and nothing else: on 2026-11-16 a build
// that said "done" failed its hidden tests twice and nobody could name the assertion without paying for the run again.
// The oracles now hand what they caught to a listener (`history.ts`, `ladder-judge.ts`, `ui-oracle.ts`), and the one
// reading of it is here.
import { z } from 'zod';
import { withoutAnsi } from '../../workers/filter.js';

/** How a failing hidden check hands over what it caught (a failed child's error) or what it has to say (a sentence). */
export type Hear = (said: unknown, result?: 'fail' | 'unavailable') => void;

/** What a row keeps of a failing check's output. */
const OUTPUT_CHARS = 2_000;
/** Said where there was no branch to test: the tool left no work, so the check never ran. */
export const NO_BRANCH = 'no branch held work: the hidden check did not run';

const child = z.object({ message: z.string().catch(''), stdout: z.string().catch(''), stderr: z.string().catch('') });

/** A failed child's own words. Its error's message is the command line and then its stderr (read off a real failing
 *  run under this runtime, 2026-11-16), so stderr is added only where the message does not hold it; stdout comes last. */
const saidBy = (caught: unknown): string => {
  if (typeof caught === 'string') return caught;
  const said = child.safeParse(caught);
  if (!said.success) return String(caught);
  const { message, stdout, stderr } = said.data;
  return [message, message.includes(stderr) ? '' : stderr, stdout].filter((part) => part.trim() !== '').join('\n');
};

/** Where the failure starts in what the two runners print, read off real failing runs (2026-11-16). vitest 4.1.11
 *  writes its own warnings and whatever the tests wrote to stderr first, then `⎯ Failed Tests 1 ⎯`, ` FAIL  file > test`
 *  and the assertion; `node --test` prints every test and its counts, then `✖ failing tests:` and the assertion. Kept
 *  from there, the assertion is inside the first OUTPUT_CHARS instead of behind the noise. */
const FAILURE = /^.*⎯ Failed (?:Tests|Suites) \d+ ⎯|^✖ failing tests:|^ FAIL |^not ok /mu;
/** A line that only announces what follows: left out of the short form. */
const HEADING = /⎯ Failed (?:Tests|Suites) \d+ ⎯|^✖ failing tests:$|^Command failed: /u;

/** The first OUTPUT_CHARS characters of a failing check's output from where its failure starts — from the top where
 *  no runner's mark is found (a time-out, a page's script, a setup that threw). */
const failureExcerpt = (output: string): string => {
  const plain = withoutAnsi(output);
  const from = Math.max(0, plain.search(FAILURE));
  return plain.slice(from, from + OUTPUT_CHARS).trim();
};

const SHORT_LINES = 3;
const SHORT_CHARS = 300;
/** The kept output as one log line: its first lines that say something, joined. */
export const shortForm = (kept: string): string =>
  kept.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !HEADING.test(line)).slice(0, SHORT_LINES).join(' | ').slice(0, SHORT_CHARS);

/** One task's hidden check, listened to. The first thing a failing check says is what the row keeps: a later word
 *  (the checkout torn down after a red run) never replaces the assertion. null where nothing was said. */
export const hearing = (): { readonly hear: Hear; readonly kept: () => string | null; readonly result: () => 'fail' | 'unavailable' } => {
  let kept: string | null = null;
  let result: 'fail' | 'unavailable' = 'fail';
  const hear: Hear = (said, status = 'fail') => {
    const text = failureExcerpt(saidBy(said));
    if (kept === null && text !== '') { kept = text; result = status; }
  };
  return { hear, kept: () => kept, result: () => result };
};
