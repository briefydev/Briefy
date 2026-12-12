// **The assertion lines a change rewrote, shown exactly** — the before and after of each, by `file:line`, for the
// verifier's warning and the reviewer who reads it (`hollow.ts assertionsDropped`). A count alone cannot say whether a
// rewritten assertion still checks what it did; the two lines side by side can.
//
// This file imports nothing that leads back to `hollow.ts`: the verifier's own constants are read at module load
// (`pr-body.ts`), so a way back from here would leave them unset for whichever side loads second.
import { SPEC } from '../core/budgets.js';
import { approxTokens } from '../core/tokens.js';

/** The same assertion spellings the verifier already counts, with spacing ignored only for comparison: `expect(`,
 *  `assert…(`, `assert x`, `assert_eq!(`, `self.assertEqual(`, Go's `t.Errorf(` and testify's `require.Equal(`. */
const ASSERTING = /\b(?:expect|assert\w*|require\.\w+|t\.(?:Error|Fatal)\w*)\b\s*[(!.\s]/u;
const compact = (text: string): string => text.replace(/\s+/gu, '');
export const assertionLines = (text: string): readonly string[] => text.split('\n').filter((line) => ASSERTING.test(line)).map(compact);

/** Exact lines from one changed block. Unequal sides stay together rather than inventing a one-to-one match. */
/** One existing test line, by where it is: `src/core/branch.test.ts:59` and the line as written. */
type Pin = { readonly at: string; readonly text: string };
type PinChange = { readonly before: readonly Pin[]; readonly after: readonly Pin[] };
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;
const hunkPins = (path: string, text: string): PinChange => {
  const head = HUNK.exec(text), before: Pin[] = [], after: Pin[] = [];
  if (head === null) return { before, after };
  let from = Number(head[1]), to = Number(head[2]);
  for (const line of text.split('\n').slice(1)) {
    const sign = line.charAt(0), value = line.slice(1);
    if (sign === '-') {
      if (ASSERTING.test(value)) before.push({ at: `${path}:${String(from)}`, text: value });
      from += 1;
    } else if (sign === '+') {
      if (ASSERTING.test(value)) after.push({ at: `${path}:${String(to)}`, text: value });
      to += 1;
    } else if (sign === ' ') { from += 1; to += 1; }
  }
  return { before, after };
};

const paired = (block: PinChange): readonly PinChange[] => {
  if (block.after.length !== 0 && block.before.length !== block.after.length) return [block];
  return block.before.map((before, n) => ({ before: [before], after: block.after.slice(n, n + 1) }));
};

/** Only assertions the existing multiset comparison found missing. A move, spacing edit or addition is not a loss. */
export const changedPins = (path: string, patch: string, lost: readonly string[]): readonly PinChange[] => {
  const left = new Map<string, number>();
  for (const text of lost) left.set(text, (left.get(text) ?? 0) + 1);
  const take = (pin: Pin): boolean => {
    const key = compact(pin.text), count = left.get(key) ?? 0;
    if (count === 0) return false;
    left.set(key, count - 1); return true;
  };
  return patch.split(/(?=^@@ )/mu).flatMap((hunk) => paired(hunkPins(path, hunk))).flatMap((block) => {
    const before = block.before.filter(take);
    return before.length === 0 ? [] : [{ before, after: block.after }];
  });
};

/** An explicit file:line in one original request line is a link we can establish without guessing its meaning. */
const cites = (line: string, at: string): boolean => {
  const parts = line.split(at);
  return parts.slice(1).some((after, n) => /(?:^|[\s("'`\[])$/u.test(parts[n] ?? '') && !/^\d/u.test(after));
};
const requestFor = (pins: readonly Pin[], request: string): string => {
  const cited = request.split('\n').filter((line) => pins.some((pin) => cites(line, pin.at)));
  return cited.length === 1 ? `Request: ${cited[0]?.trim() ?? ''}` : 'Request: no exact clause identified; compare with the original request.';
};

const changeText = (change: PinChange, request: string): string => [
  requestFor(change.before, request),
  'Before (base):', ...change.before.map((pin) => `${pin.at}\n${pin.text}`),
  'After (reviewed change):', ...(change.after.length === 0 ? ['(removed; no replacement assertion in this block)'] : change.after.map((pin) => `${pin.at}\n${pin.text}`)),
].join('\n');

/** Whole before/after blocks under the existing pin limits. The omitted assertion count is always explicit.
 *  `request` is the task's own request lines, its spec left out (`spec.ts splitSpec`): the caller splits it. */
export const changedPinsText = (changes: readonly PinChange[], request: string, total: number): string => {
  const shown: string[] = []; let count = 0;
  for (const change of changes) {
    const text = changeText(change, request);
    if (count + change.before.length > SPEC.pinLines || approxTokens([...shown, text].join('\n\n')) > SPEC.pinTokens) break;
    shown.push(text); count += change.before.length;
  }
  return [...shown, ...(count < total ? [`and ${String(total - count)} more (inspect the full diff)`] : [])].join('\n\n');
};
