// The pins and the one question they ground, with no model in it: which existing test lines a line is shown, in what
// order and under which caps, and what is asked, assumed or answered of a question that cites one. The expansion that
// reads them is proved against a fake provider in `spec.test.ts`.
import { describe, expect, it, vi, type Mock } from 'vitest';
import { SPEC } from '../core/budgets.js';
import { approxTokens } from '../core/tokens.js';
import { fixtureRepo } from '../workers/fixture.js';
import { pinsAt, pinsText, settle, type Pin } from './spec-pins.js';

const SOURCE = "export const slugOf = (line: string): string => line;\nexport const typeOf = (): string => 'feat';\n";
const asserting = (calls: readonly string[]): string => ["import { expect, it } from 'vitest';", "import { slugOf, typeOf } from './branch.js';", "it('names a branch', () => {", ...calls.map((c) => `  ${c}`), '});', ''].join('\n');
const HEAD_CLAUSE = "expect(slugOf('ajoute une tâche — écrans')).toBe('ajoute-une-tache-ecrans');";
const LINE = 'branches named by the head clause of the line';

describe('the existing test lines that pin what a line changes', () => {
  it('reads the lines that assert on the file the line points to, by file:line, its own test first', async () => {
    const dir = await fixtureRepo({
      'src/branch.ts': SOURCE,
      'src/branch.test.ts': asserting([HEAD_CLAUSE, 'expect(1).toBe(1);', "expect(typeOf()).toBe('feat');"]),
      'src/a-caller.test.ts': asserting(["expect(slugOf('x')).toBe('x');"]),
    }, 'init');
    expect(await pinsAt({ cwd: dir, base: '', line: LINE })).toEqual([
      { at: 'src/branch.test.ts:4', text: HEAD_CLAUSE },
      { at: 'src/branch.test.ts:6', text: "expect(typeOf()).toBe('feat');" },
      { at: 'src/a-caller.test.ts:4', text: "expect(slugOf('x')).toBe('x');" },
    ]);
  });

  it('stops at either cap, and only ever on a whole line', async () => {
    const short = Array.from({ length: SPEC.pinLines + 10 }, (_v, n) => `expect(slugOf('${String(n)}')).toBe('${String(n)}');`);
    const long = short.map((c) => `${c} // ${'a long reason for this case '.repeat(6)}`);
    const read = async (calls: readonly string[]): Promise<readonly Pin[]> =>
      pinsAt({ cwd: await fixtureRepo({ 'src/branch.ts': SOURCE, 'src/branch.test.ts': asserting(calls) }, 'init'), base: 'HEAD', line: LINE });
    expect(await read(short)).toHaveLength(SPEC.pinLines);
    const cut = await read(long);
    expect(cut.length).toBeGreaterThan(0);
    expect(cut.length).toBeLessThan(SPEC.pinLines);
    expect(approxTokens(pinsText(cut))).toBeLessThanOrEqual(SPEC.pinTokens);
    expect(cut.every((p, n) => p.text === long[n]?.trim())).toBe(true);
  });

  it('finds none for a line that points at no tested file, nor where the tree cannot be read', async () => {
    const dir = await fixtureRepo({ 'src/branch.ts': SOURCE, 'src/branch.test.ts': asserting([HEAD_CLAUSE]) }, 'init');
    expect(await pinsAt({ cwd: dir, base: '', line: 'say hello in the readme' })).toEqual([]);
    expect(await pinsAt({ cwd: dir, base: 'no-such-ref', line: LINE })).toEqual([]);
  });
});

const PIN: Pin = { at: 'src/branch.test.ts:4', text: HEAD_CLAUSE };
const CITED = { ask: 'does a dash end the head clause?', assume: 'no, the test stays', undo: 'easy', at: PIN.at } as const;
const HARD = { ask: 'may it drop the old branch names?', assume: 'no', undo: 'hard', at: '' } as const;
/** A developer who answers yes to whatever the card asks. */
type Ask = (questions: readonly string[]) => Promise<readonly string[]>;
const answering = (): Mock<Ask> => vi.fn<Ask>(() => Promise.resolve(['yes']));

describe('the one question a pin grounds', () => {
  it('is asked even where the model called it easy, alone, with the test line itself on the card', async () => {
    const ask = answering();
    const settled = await settle({ nobodyAsked: false, ask, pins: [PIN] }, [HARD, CITED]);
    expect(ask.mock.calls).toEqual([[[`${CITED.ask} (${PIN.at}: ${PIN.text})`]]]);
    expect(settled.answered).toEqual([{ ask: CITED.ask, answer: 'yes', pin: PIN }]);
    expect(settled.assumptions).toEqual([`${HARD.ask} — assumed: ${HARD.assume}`]);
  });

  it('reads a cited line nobody handed over as any other question', async () => {
    const ask = answering();
    const settled = await settle({ nobodyAsked: false, ask, pins: [PIN] }, [{ ...CITED, at: 'src/branch.test.ts:99' }]);
    expect(ask).not.toHaveBeenCalled();
    expect(settled.assumptions).toEqual([`${CITED.ask} — assumed: ${CITED.assume}`]);
  });

  it('asks nobody under full-auto, and the assumption names the pinned line', async () => {
    const ask = answering();
    const settled = await settle({ nobodyAsked: true, ask, pins: [PIN] }, [CITED]);
    expect(ask).not.toHaveBeenCalled();
    expect(settled.answered).toEqual([]);
    expect(settled.assumptions).toEqual([`${CITED.ask} (${PIN.at}: ${PIN.text}) — assumed: ${CITED.assume}`]);
  });
});
