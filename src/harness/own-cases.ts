// **Whose a failing case in a test file the change touched is** (2026-11-15/16). The throw-probe took every failing case
// of such a file for the change's own and never ran the base, so one red on the base was excused or charged by where
// the worker happened to put its new tests. Bench task h-9bd19d7c, one red case of `throwaway.test.ts` the jail cannot
// pass: on 11-15 the worker left that file alone and the red was taken as "red on the base too"; on 11-16 it added three
// cases to the file, was sent back, and the task failed "refused it twice with the same output" (1.39M tokens, hidden
// tests green). Four old cases of `pool.test.ts` the jail refuses `ps` to cost a 600k-token round the same way.
//
// So a case is the change's own only where the change wrote it. One the base holds as the head does is not, and the
// base's run says whether it was red before — the same failure, by its full name and its first error line. Anything
// this cannot show stays the change's, as it was: a case that is new, one whose text moved, a title two cases share.
import { numbersMasked } from './arbiter.js';
import { caseNames, JS } from './cases.js';
import { failedCasesOf, redLinesOf } from './red-alone.js';

/** How a run's full case name is joined: `file > suite > case`. */
const JOIN = ' > ';

/** How deep a case begins: the blanks before it on its line, or past any depth where it begins mid-line. */
const depthAt = (text: string, index: number): number => {
  const lead = text.slice(text.lastIndexOf('\n', index - 1) + 1, index);
  return lead.trim() === '' ? lead.length : Infinity;
};

/** A line that is no part of the case above it: blank, a comment, or only the closers of what holds the case. */
const TRAILING = /^\s*(?:[})\];,]*|\/\/.*|\/?\*.*)$/u;

/** A case's text without what trails it — the comment over the next case, its `describe`'s `});` — so a case is held
 *  as it was whichever of those a change added after it: new tests go at the end of a file, after its last case. */
const untrailed = (region: string): string => {
  const lines = region.split('\n');
  let end = lines.length;
  while (end > 0 && TRAILING.test(lines[end - 1] ?? '')) end -= 1;
  return lines.slice(0, end).join('\n');
};

/** **Each case a JS test file spells, by its title, as the text it holds**: from its spelling to the next case that
 *  begins a line no deeper than it does. Its whole body is inside, and so is whatever a string or a comment in it
 *  spells like a case — `"it('x')"` ends no case early, where a reading to the next spelling would hide an edit after
 *  it. Too long is safe: text that moved reads as a case the change wrote. One reading of the file. */
const regionsOf = (text: string): ReadonlyMap<string, readonly string[]> => {
  const found = JS.cases(text);
  const titles = caseNames(text, JS);
  const depths = found.map((s) => depthAt(text, s.index));
  const ends = found.map(() => text.length);
  const open: number[] = [];
  found.forEach((s, i) => {
    while (open.length > 0 && (depths[i] ?? Infinity) <= (depths[open.at(-1) ?? 0] ?? Infinity)) ends[open.pop() ?? 0] = s.index;
    open.push(i);
  });
  const regions = new Map<string, string[]>();
  found.forEach((s, i) => regions.set(titles[i] ?? '', [...(regions.get(titles[i] ?? '') ?? []), untrailed(text.slice(s.index, ends[i]))]));
  return regions;
};

/** The failing cases, by full name, that the change left as the base holds them: one case of that title on each side,
 *  the same text. `sides`: the test file's text at the base and at the head. */
export const heldCases = (sides: { readonly base: string; readonly head: string }, cases: readonly string[]): readonly string[] => {
  const [was, is] = [regionsOf(sides.base), regionsOf(sides.head)];
  return cases.filter((c) => {
    const title = c.slice(c.lastIndexOf(JOIN) + JOIN.length);
    const [before = [], now = []] = [was.get(title), is.get(title)];
    return before.length === 1 && now.length === 1 && before[0] === now[0];
  });
};

/** Each case a run said failed, by full name, with the first error line under it — its numbers masked, as two rounds
 *  of one failure are compared (`arbiter.ts failureKey`): a pid in a temp path is no other failure. FAIL lines that
 *  share one error share it (`red-alone.ts redLinesOf`), and one with none under it has ''. */
export const failuresOf = (said: string): ReadonlyMap<string, string> => {
  const errors = new Map<string, string>();
  let open: readonly string[] = [];
  const under = (error: string): void => {
    for (const c of open) if (!errors.has(c)) errors.set(c, error);
    open = [];
  };
  // A line `redLinesOf` indented is the error under the FAIL lines before it, or the place it was thrown, after it.
  for (const line of redLinesOf(said)) {
    if (line.startsWith(' ')) under(numbersMasked(line.trim()));
    else open = [...open, ...(failedCasesOf(line) ?? [])];
  }
  under('');
  return errors;
};
