import { z } from 'zod';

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

/** A must-fix's check, returned with its finding; only Briefy writes and runs it in scratch. */
const checkShape = z.object({ file: z.string().min(1), content: z.string().min(1), run: z.string().min(1) });
const asMeant = <T extends z.infer<typeof checkShape>>(check: T): T => ({ ...check, content: meantSource(check.file, check.content) });
/** The check a blocker or must-fix carries (`report.ts findingSchema`): what Briefy runs after its one fix round. */
export const findingCheckSchema = checkShape.transform(asMeant);
/** A check among numbered ones, as a prover's answer carries it. */
export const numberedCheckSchema = checkShape.extend({ n: z.number().int() }).transform(asMeant);
export type ReviewCheck = z.infer<typeof findingCheckSchema>;
export const REVIEW_CHECK_EXAMPLE: ReviewCheck = { file: 'src/__proof__/cart.test.ts', content: 'one focused test case, including its execution marker', run: 'npx vitest run src/__proof__/cart.test.ts' };

/** **A must-fix comes with a check Briefy can run** (wave 7: one reviewer, its must-fixes proven by a check). The finding
 *  goes back to the worker for one fix round, with its check where it has one; then Briefy runs the check and reads its
 *  exit code. */
export const FINDING_CHECK_ASK = [
  `Give every blocker and must-fix a "check": ONE small test that FAILS on this code because of exactly that defect and PASSES once it is fixed — an assertion about behaviour, never a missing import or a syntax error. Its shape is ${JSON.stringify(REVIEW_CHECK_EXAMPLE)}.`,
  'Briefy sends each must-fix back to the worker for one fix round, then runs its check and reads the exit code. A must-fix with no check goes back too, but nothing then shows it fixed, so give one wherever behaviour can show the defect. Never leave a real defect out, or call it a nit, because no test can show it. A nit needs no check.',
  'Use the repo’s own test runner where it has one; file must be a NEW path, and run must run only that test from the repo root. As the first line inside the executed test case itself, never at module level, print the line `briefy-test-ran <file>` on its own line to standard output, with <file> exactly as in file.',
  'Briefy saves and runs the check in an isolated writable scratch checkout. Do not write into the reviewed checkout or run the check yourself.',
].join('\n');
