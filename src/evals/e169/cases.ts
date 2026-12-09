// E169's decision inputs: one aside of each kind, the same words on every run and in both arms, around the fixture's
// own project card — the one input the session's prefix carries too.
import { ASIDE_INPUT } from '../../core/budgets.js';
import { err, ok, type Result } from '../../core/result.js';
import type { AsideInput } from '../../harness/aside-input.js';
import { askInput } from '../../harness/answerer.js';
import { depthInput, recourseInput, sizeInput } from '../../harness/arbiter.js';
import { judgeInput } from '../../harness/judge.js';
import { planInput } from '../../harness/planner.js';
import { specInput } from '../../harness/spec-expand.js';

/** One aside kind: its input, the budget it is put under, and whether its door points to what the session holds —
 *  the spec's ladder rung holds no card, so it sends the card whole (`spec-expand.ts`). */
export type AsideCase = { readonly input: AsideInput; readonly budget: number; readonly holds: boolean };

const LINE = 'add a --json flag to the identity command';

const ASIDES: Readonly<Record<string, (card: string) => AsideCase>> = {
  answerer: (card) => ({ input: askInput({ question: 'Should --json print one object per line or one array?', options: ['one object per line', 'one array'], brief: LINE, card, recalled: ['the CLI prints plain text today'], trace: ['read_file', 'grep'] }), budget: ASIDE_INPUT.answerer, holds: true }),
  judge: () => ({ input: judgeInput({ line: LINE, call: 'run: node --test src/' }), budget: ASIDE_INPUT.judge, holds: true }),
  size: (card) => ({ input: sizeInput({ line: LINE, card, checks: ['test', 'lint'] }), budget: ASIDE_INPUT.arbiter, holds: true }),
  recourse: () => ({ input: recourseInput({ line: LINE, failed: [{ name: 'test', tail: 'not ok 1 - identity --json\n  expected {"n":1}, got 1' }], report: 'added --json; the test for it fails', decided: ['one object per line'], repeated: false, retries: 0, canAsk: true }), budget: ASIDE_INPUT.arbiter, holds: true }),
  depth: () => ({ input: depthInput({ line: LINE, size: 'small', summary: 'added --json to identity, with a test', changed: ['src/index.ts', 'src/index.test.ts'] }), budget: ASIDE_INPUT.arbiter, holds: true }),
  spec: (card) => ({ input: specInput({ card, mode: 'implement', line: LINE }), budget: ASIDE_INPUT.spec, holds: false }),
  planner: (card) => ({ input: planInput({ line: LINE, owner: LINE, card, board: '(nothing running)', effort: 'medium', map: ['src/index.ts', 'src/index.test.ts'], sized: { legs: 4, mark: 8, cap: 12, over: false, line: '~4 of 12 legs' } }), budget: ASIDE_INPUT.planner, holds: true }),
};

/** The chat's case: a line typed into the chat, put behind the chat's own state (`front-state.ts`). */
export const CHAT = 'chat';
export const CHAT_LINE = 'what does this repo do?';

/** The kinds a case id may name: every aside, and the chat. */
export const KINDS: readonly string[] = [...Object.keys(ASIDES), CHAT];

/** The aside a case's kind names, or why it names none. */
export const asideCase = (kind: string, card: string): Result<AsideCase, string> => {
  const of = ASIDES[kind];
  return of === undefined ? err(`“${kind}” is no kind this probe puts: ${KINDS.join(', ')}`) : ok(of(card));
};
