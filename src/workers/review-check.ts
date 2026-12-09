import { z } from 'zod';
import { isObject } from '../core/schema.js';

const BREAK = '\\n', ESCAPE = '\\', PAIR = BREAK.length;
/** A `/` after one of these (or at the start) opens a regex; after a name, a number or a bracket's close it divides. */
const REGEX_AFTER = '(,=:[!&|?{};+-*%>~^';
/** A word that a value follows: `return /a\nb/u.test(text)` holds a regex, where `total /a/ b` divides. */
const REGEX_AFTER_WORD = /(?:^|[^\w$.])(?:return|typeof|case|throw|yield|await|void)$/u;
/** Files the repair can read: JavaScript and TypeScript, their modules and their JSX. */
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/iu;
type Literal = "'" | '"' | '`' | '/' | '[';
type Comment = '//' | '/*';
type Open = '' | Literal | Comment;
type Step = { readonly open: Open; readonly took: number; readonly out: string };
const isQuote = (c: string): c is "'" | '"' | '`' => c === "'" || c === '"' || c === '`';
const one = (open: Open, text: string, i: number): Step => ({ open, took: 1, out: text.charAt(i) });
const pair = (open: Open, text: string, i: number): Step => ({ open, took: PAIR, out: text.slice(i, i + PAIR) });
const inComment = (open: Comment, text: string, i: number): Step => {
  if (text.startsWith(BREAK, i)) return { open: open === '//' ? '' : open, took: PAIR, out: '\n' };
  return open === '/*' && text.startsWith('*/', i) ? pair('', text, i) : one(open, text, i);
};
/** Inside a string, a template or a regex (`[` is its character class) a backslash escapes: `\n` stays as written. */
const inLiteral = (open: Literal, text: string, i: number): Step => {
  if (text.startsWith(ESCAPE, i)) return pair(open, text, i);
  const c = text.charAt(i);
  if (open === '[') return one(c === ']' ? '/' : '[', text, i);
  if (open === '/' && c === '[') return one('[', text, i);
  return one(c === open ? '' : open, text, i);
};
/** Whether the `/` at `i` opens a regex, given the source before it. After a `}` the `/>` that closes a JSX tag does
 *  not: read as a regex, `<Bar model={m} />` kept every later break as two characters, to the next `/` or to the end. */
const opensRegex = (text: string, i: number, before: string): boolean => {
  const code = before.trimEnd();
  if (code.endsWith('}') && text.charAt(i + 1) === '>') return false;
  return REGEX_AFTER.includes(code.slice(-1)) || REGEX_AFTER_WORD.test(code);
};
const inCode = (text: string, i: number, before: string): Step => {
  if (text.startsWith(BREAK, i)) return { open: '', took: PAIR, out: '\n' };
  if (text.startsWith('//', i) || text.startsWith('/*', i)) return pair(text.startsWith('//', i) ? '//' : '/*', text, i);
  const c = text.charAt(i);
  if (isQuote(c)) return one(c, text, i);
  return one(c === '/' && opensRegex(text, i, before) ? '/' : '', text, i);
};
const step = (open: Open, text: string, i: number, before: string): Step =>
  open === '' ? inCode(text, i, before) : open === '//' || open === '/*' ? inComment(open, text, i) : inLiteral(open, text, i);
/** **A check sent with its line breaks escaped twice is read as the file its reviewer meant** (bench, 2026-11-23: 4 of
 *  15 reviewer reports; two clean reviews were discarded because the file was one `//` comment and no case ran). Only
 *  source with no real line break at all is repaired. There a backslash-n in code or in a comment can only be a line
 *  break, since no code holds a backslash outside a literal; inside a string, a template or a regex it is that
 *  literal's own escape and stays — one of the four had `[^\n]` in a regex, which a blind replace would have broken.
 *  These are JavaScript's rules, so only a JavaScript or TypeScript file is repaired: read by them, a Python check's
 *  `#` comments with an apostrophe each joined the assertion between them into one comment, and it passed unasserted. */
const meantSource = (file: string, content: string): string => {
  if (!SCRIPT_FILE.test(file) || content.includes('\n') || !content.includes(BREAK)) return content;
  let open: Open = '', out = '';
  for (let i = 0; i < content.length;) {
    const next = step(open, content, i, out);
    open = next.open;
    out += next.out;
    i += next.took;
  }
  return out;
};

/** Source returned with the verdict; only Briefy writes and runs it in scratch. */
const checkShape = z.object({ file: z.string().min(1), content: z.string().min(1), run: z.string().min(1) });
const asMeant = <T extends z.infer<typeof checkShape>>(check: T): T => ({ ...check, content: meantSource(check.file, check.content) });
const reviewCheckSchema = checkShape.transform(asMeant);
/** A check among numbered ones, as a prover's answer and an older report carry it. */
export const numberedCheckSchema = checkShape.extend({ n: z.number().int() }).transform(asMeant);
export type ReviewCheck = z.infer<typeof reviewCheckSchema>;
export const reviewCheckAnswerSchema = z.union([reviewCheckSchema, z.object({ reason: z.string().trim().min(1) }).strict()]);
export type ReviewCheckAnswer = z.infer<typeof reviewCheckAnswerSchema>;
export const CHECK_REFUSAL = 'the independent clean check could not be written';
export const REVIEW_CHECK_EXAMPLE: ReviewCheck = { file: 'src/__proof__/cart.test.ts', content: 'one focused test case, including its execution marker', run: 'npx vitest run src/__proof__/cart.test.ts' };

/** Keep malformed source visible, including the missing key, across report storage. */
export const reviewCheckError = (value: unknown): string | undefined => {
  if (value === null || value === undefined || reviewCheckAnswerSchema.safeParse(value).success) return undefined;
  const schema = isObject(value) && 'reason' in value ? reviewCheckAnswerSchema.options[1] : reviewCheckSchema;
  const read = schema.safeParse(value);
  return read.success ? undefined : read.error.issues.map((issue) => `review_check.${issue.path.join('.') || 'value'}: ${issue.message}`).join('; ');
};
export const withReviewCheck = (value: unknown): unknown => {
  if (!isObject(value)) return value;
  const error = reviewCheckError(value['review_check']);
  return error === undefined ? value : { ...value, review_check: null, reviewCheckError: error };
};

export const CLEAN_CHECK_ASK = [
  'For a code change, write ONE focused positive behavioural check that PASSES only when the requirement holds. Aim it at the behaviour the change made: an input the worker did not test, in the form callers really send it, that the changed code’s own rule — how it splits, counts or matches — may misread.',
  'First compare the changed rule with the worker’s tests. Prefer a concrete finding already in this verdict, including a shown way around a requested refusal, over another passing example of behaviour those tests already cover. Otherwise choose a caller input or lifecycle state those tests do not exercise; changing only a name or string in the same case is not new coverage.',
  'In a source comment inside review_check.content, quote the exact original request sentence being tested, name the changed rule and the chosen caller input or lifecycle state, and say why the worker’s tests do not cover it. Keep this explanation with the check source, not in a new report field.',
  'Where the request is end to end and adds a helper, invoke the production caller and assert its observable result so the check fails if that caller stops using the helper. A direct helper assertion alone does not prove that wiring. For a refusal, assert that the forbidden action never reaches execution.',
  `Return it in review_check beside findings in the same verdict report: ${JSON.stringify(REVIEW_CHECK_EXAMPLE)}. If no meaningful independent check can run, return {"reason":"the specific reason no check can run"}. A missing check or bare null is not an answer. This is source for Briefy to execute, not a claim that you ran it.`,
  'Use the repo’s own test runner where it has one; otherwise use a small test with a runner that reports an executed case and its count. file must be a NEW path, and run must run only that test from the repo root. Command success or a script with no observed test case cannot certify execution.',
  'Inside the executed test case itself, never at module level, print the line `briefy-test-ran <file>` on its own line to standard output, with <file> exactly as in file.',
  'Briefy saves and runs the check in an isolated writable scratch checkout. Do not write into the reviewed checkout or run the check yourself.',
  'Your jail keeps /Applications and ~/Library from you, so a look from inside cannot tell whether this machine has a browser: never write that it has none. Where the behaviour can only be seen in a page, say so as the reason; Briefy adds what browsers this machine really has.',
].join('\n');
