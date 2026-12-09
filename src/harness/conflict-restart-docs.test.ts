// Goal g200, task #2650 (src/harness/disposition.ts: unchangedConflict/fixedSince) stopped a finished task's merge
// conflict from being retried and re-reported on every daemon boot while the branch and its base sat unchanged. A
// reader of the shared docs relies on knowing this: that the conflict is still said, just not said again for
// nothing, and what makes Briefy try again. This is the goal's one docs task's work (`goal-docs.ts` DOCS_MARKER),
// checked here rather than pinning a diff, since a hand-written doc update owes no one its exact words.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runningFrom } from './install.js';

const root = runningFrom();

const sharedDocsText = (): string => {
  const docsDir = join(root, 'docs');
  const docFiles = readdirSync(docsDir).filter((f) => f.endsWith('.md'));
  return [readFileSync(join(root, 'README.md'), 'utf8'), ...docFiles.map((f) => readFileSync(join(docsDir, f), 'utf8'))].join('\n\n');
};

/** A claim is one sentence of one list item, table row or paragraph — never a whole unbroken paragraph, where an
 *  unrelated word two sentences away would read as the same claim. */
const claimsIn = (text: string): readonly string[] =>
  text.split(/\n{2,}/u).flatMap((p) => {
    const units = p.split('\n').some((l) => l.trimStart().startsWith('|')) ? [p] : p.split(/\n(?=[-*] |\d+\. )/u);
    return units.flatMap((u) => u.split(/(?<=[.:])\s+(?=[A-Z`])/u));
  });

describe('shared docs: a finished task’s unchanged merge conflict across a daemon restart', () => {
  it('says a conflict already said is not merged or said again while nothing about it has changed', () => {
    const claims = claimsIn(sharedDocsText());
    const saysOnce = claims.some(
      (c) => /\bconflict/iu.test(c) && /\b(restart|reboot|boot|boots)\b/iu.test(c) && (/\bonce\b/iu.test(c) || /again and again/iu.test(c) || /\bno longer\b/iu.test(c)),
    );
    expect(saysOnce).toBe(true);
  });

  it('names the unchanged state this holds for: the same branch and base it already refused on', () => {
    const claims = claimsIn(sharedDocsText());
    const namesUnchanged = claims.some((c) => /\bconflict/iu.test(c) && (/\bunchanged\b/iu.test(c) || /nothing (has )?changed/iu.test(c)));
    expect(namesUnchanged).toBe(true);
  });

  it('names what makes Briefy try the merge again: the branch or its base moving, or the conflict’s own fix landing', () => {
    const claims = claimsIn(sharedDocsText());
    const namesRetry = claims.some(
      (c) => /\bconflict/iu.test(c) && ((/\btip\b/iu.test(c) && /\b(moves?|moved|changes?|changed)\b/iu.test(c)) || (/\bfix\b/iu.test(c) && /\b(lands|landed)\b/iu.test(c))),
    );
    expect(namesRetry).toBe(true);
  });
});
