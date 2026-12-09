// **Two tasks that each added a line to the same README keep both** (task row 38). Outside a goal nobody writes the
// docs once (`goal-docs.ts`): every task adds its own line, and the second to land conflicted where the first had
// written — measured live, three helpers, three bullets at the same spot — and the merge was aborted back to you.
// Git's `union` driver is the usual answer and a known hazard in Markdown: it keeps both sides of a line either side
// *changed* (contradictory READMEs, row 35's replay), drops repeated lines (fences, separators) and orders at random.
// So this takes only the case it is right for: every conflicted path is a text doc, and every conflict in it is two
// insertions at one place — the diff3 base empty, nothing changed or deleted on either side. Then the landed side's
// lines come first and the task's after them, a line both added kept once. Anything else conflicts as before.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstFrom } from '../core/ahead.js';
import { attempt, type Result } from '../core/result.js';
import { isTextFile } from './shape.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** The marker lines of a diff3 block, each at the start of a line as a multiline `^` reads one — after any line break —
 *  in the order a block holds them: its opening and its base's open a line that ends in a break, `=======` is a line
 *  of its own, and the closing ends the text or its line. */
const [OPEN, BASE, SPLIT, CLOSE] = ['<<<<<<<', '|||||||', '=======\n', '>>>>>>>'] as const;
const LINE_BREAK = /[\n\r\u2028\u2029]/u;
const MARKER = /^(?:<{7}|\|{7}|>{7})/mu;

/** One diff3 block, `[from, to)`: what landed, the base, what the task wrote — each part its lines with their newlines. */
type Block = { readonly from: number; readonly to: number; readonly ours: string; readonly base: string; readonly theirs: string };

/** The first line a marker starts at or after each position asked, -1 where none does — asked in order. */
const markedFrom = (text: string, mark: string): ((from: number) => number) => {
  const at: number[] = [];
  for (let i = text.indexOf(mark); i >= 0; i = text.indexOf(mark, i + 1)) if (i === 0 || LINE_BREAK.test(text[i - 1] ?? '')) at.push(i);
  let next = 0;
  return (from) => {
    while ((at[next] ?? Infinity) < from) next += 1;
    return at[next] ?? -1;
  };
};

/** **Each block, read once from the top** (row 41). Each part is the shortest that lets the rest of the block follow,
 *  so a block's every marker is the first of its kind after the one before — and where one is missing, every block
 *  after is missing it too. As one regex, each opening read on to the end for a `=======` from every base after it,
 *  and a doc of marker lines with none cost the cube of it: 271 s at 32k. */
const blocksIn = (text: string): readonly Block[] => {
  const [opening, basing, splitting, closing] = [markedFrom(text, OPEN), markedFrom(text, BASE), markedFrom(text, SPLIT), markedFrom(text, CLOSE)] as const;
  const lineEnd = firstFrom(text, '\n');
  const blocks: Block[] = [];
  for (let open = opening(0); open >= 0; open = opening(blocks.at(-1)?.to ?? 0)) {
    const opened = lineEnd(open);
    const base = opened < 0 ? -1 : basing(opened + 1);
    const based = base < 0 ? -1 : lineEnd(base);
    const split = based < 0 ? -1 : splitting(based + 1);
    const close = split < 0 ? -1 : closing(split + SPLIT.length);
    if (close < 0) break;
    const to = lineEnd(close) < 0 ? text.length : lineEnd(close) + 1;
    blocks.push({ from: open, to, ours: text.slice(opened + 1, base), base: text.slice(based + 1, split), theirs: text.slice(split + SPLIT.length, close) });
  }
  return blocks;
};

const linesOf = (part: string): readonly string[] => (part === '' ? [] : part.slice(0, -1).split('\n'));

/** A block resolved as both insertions: the landed side's lines, then the task's, a line both added kept once. */
const both = (b: Block): string => {
  const landed = new Set(linesOf(b.ours));
  return [...linesOf(b.ours), ...linesOf(b.theirs).filter((l) => !landed.has(l))].map((l) => `${l}\n`).join('');
};

/** A diff3 conflict text with every block resolved as both insertions, or null where any block is not two pure
 *  insertions (a base line) or a marker is left that no whole block accounts for. */
export const bothInsertions = (text: string): string | null => {
  const blocks = blocksIn(text);
  if (blocks.some((b) => b.base !== '')) return null;
  const out = blocks.reduce((acc, b, i) => `${acc}${text.slice(blocks[i - 1]?.to ?? 0, b.from)}${both(b)}`, '') + text.slice(blocks.at(-1)?.to ?? 0);
  return MARKER.test(out) ? null : out;
};

/** Settles a stopped merge whose every conflict is docs both sides only added to, and stages it: whether it did.
 *  Nothing is resolved unless every file settles: a refusal leaves the conflict for the abort that follows it. */
export const settleDocs = async (git: Git, repo: string): Promise<boolean> => {
  const listed = await git(repo, ['diff', '--name-only', '--diff-filter=U']);
  const files = listed.ok ? listed.value.split('\n').filter((f) => f !== '') : [];
  if (files.length === 0 || !files.every(isTextFile)) return false;
  const settled: (readonly [string, string])[] = [];
  for (const file of files) {
    const shown = await git(repo, ['checkout', '--conflict=diff3', '--', file]);
    const text = shown.ok ? attempt(() => readFileSync(join(repo, file), 'utf8')) : null;
    const both = text?.ok === true ? bothInsertions(text.value) : null;
    if (both === null) return false;
    settled.push([file, both]);
  }
  for (const [file, text] of settled) writeFileSync(join(repo, file), text);
  return (await git(repo, ['add', '--', ...files])).ok;
};
