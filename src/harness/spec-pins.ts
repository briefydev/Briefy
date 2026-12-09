// **The existing test lines that pin what a line changes** (the thin-line research, 2026-11-16). Eight hard tasks ran
// across eight arms on 2026-11-15/16 and the branch-naming one was built wrong in five: its right answer overturned
// `slugOf('ajoute une tâche — écrans')`, an expectation in `branch.test.ts` the line never names, and a build that kept
// that test as it stood failed. The spec's one model call could not have asked about it: it is handed the rules, the
// card, the mode and the line (`spec-expand.ts specInput`), never a test, and it was told a name is not worth a question.
//
// So, with no model, the compile reads the test lines that assert on the files the line's own words point to — the
// repo map's focus and its tests (`repo-map.ts`), so the two can never mean different files — and hands them to the
// expansion as one more fact. A question that cites one of them by its `file:line` is the one worth a person's time
// before the work starts. The code half decides, as the arbiter's does (`arbiter.ts`): a cited line must be one that
// was handed over, copied back exactly, or the question is read as any other. A pin is evidence; it is never a check.
import { z } from 'zod';
import { SPEC } from '../core/budgets.js';
import { tryCatch } from '../core/result.js';
import { approxTokens } from '../core/tokens.js';
import { daemonGit } from '../workers/daemon-git.js';
import { graphAt } from './repo-map-graph.js';
import { pointedAt, testsOf } from './repo-map.js';
import type { Answered } from './spec-answered.js';
import { clauseSchema } from './spec.js';

/** One existing test line, by where it is: `src/core/branch.test.ts:59` and the line as written. */
export type Pin = { readonly at: string; readonly text: string };

/** What a test line says when it pins a value. */
const ASSERTS = 'expect(';
/** A name as code writes it: what a test line is read for. */
const NAME = /[A-Za-z_$][\w$]*/gu;
const SCRIPT_END = /\.[cm]?[jt]sx?$/u;

/** The pins as the expansion is shown them, one a line, each after the place it is. */
export const pinsText = (pins: readonly Pin[]): string => pins.map((p) => `${p.at}: ${p.text}`).join('\n');

/** The test lines that assert on a name the source exports. A line that calls none of them pins something else. */
const pinsIn = (file: string, text: string, names: ReadonlySet<string>): readonly Pin[] =>
  text.split('\n').flatMap((line, n) => (line.includes(ASSERTS) && (line.match(NAME) ?? []).some((w) => names.has(w)) ? [{ at: `${file}:${String(n + 1)}`, text: line.trim() }] : []));

/** The source's own test first — `branch.ts`'s `branch.test.ts` — then the others that import it, by name. */
const besideFirst = (source: string, tests: readonly string[]): readonly string[] => {
  const own = (t: string): number => (t.startsWith(`${source.replace(SCRIPT_END, '')}.`) ? 0 : 1);
  return [...new Set(tests)].sort((a, b) => own(a) - own(b) || (a < b ? -1 : a > b ? 1 : 0));
};

/** Whole pins in order until the next would pass either cap: a pin cut in half would cite a line nobody wrote. */
const capped = (pins: readonly Pin[]): readonly Pin[] => {
  const kept: Pin[] = [];
  for (const p of pins) {
    if (kept.length === SPEC.pinLines || approxTokens(pinsText([...kept, p])) > SPEC.pinTokens) break;
    kept.push(p);
  }
  return kept;
};

/** One test file's pins at `ref`, none where git cannot show it. */
const readPins = async (o: { readonly cwd: string; readonly ref: string }, test: string, names: ReadonlySet<string>): Promise<readonly Pin[]> => {
  const shown = await daemonGit(o.cwd, ['show', `${o.ref}:${test}`], { raw: true });
  return shown.ok ? pinsIn(test, shown.value, names) : [];
};

/** The pins for a line in the tree `base` holds: none where the tree cannot be read, and none for a line whose words
 *  point at no file a test imports. Never a reason for a compile to fail. */
export const pinsAt = async (o: { readonly cwd: string; readonly base: string; readonly line: string }): Promise<readonly Pin[]> => {
  const ref = o.base === '' ? 'HEAD' : o.base;
  const graph = await tryCatch(() => graphAt(o.cwd, ref));
  if (!graph.ok || graph.value === null) return [];
  const g = graph.value;
  const reads = pointedAt(g, o.line).flatMap((at) => {
    const names = new Set(g.exports[at] ?? []);
    return besideFirst(g.files[at] ?? '', testsOf(g, at)).map((test) => readPins({ cwd: o.cwd, ref }, test, names));
  });
  return capped((await Promise.all(reads)).flat());
};

/** One question the expansion could not settle. `undo`: how a wrong assumption is put right (#182, 2026-10-13: a snake
 *  game waited four minutes on "which key restarts it?", "should it start on load?" and "should it speed up?", then the
 *  owner killed it). `easy` — a small edit once the work is seen — is assumed and said, never waited on; `hard`, or none
 *  said, asks as it always has. `at`: the pin it is about, copied from the ones the expansion was shown. */
export const questionSchema = z.object({ ask: clauseSchema, assume: clauseSchema, undo: z.enum(['easy', 'hard']).default('hard'), at: z.string().max(SPEC.lineChars).default('') });
type Question = z.infer<typeof questionSchema>;

/** What nobody answered, and what the developer did, apart (T58 row 3). */
export type Settled = { readonly assumptions: readonly string[]; readonly answered: readonly Answered[] };

/** Who may be asked, and the pins the expansion was shown. */
type Asking = { readonly nobodyAsked: boolean; readonly ask: (questions: readonly string[]) => Promise<readonly string[]>; readonly pins?: readonly Pin[] | undefined };

/** The pin a question cites, where it is one that was handed over. One nobody handed is an invention: it asks, or is
 *  assumed, as any other question. */
const pinOf = (q: Question, pins: readonly Pin[]): Pin | undefined => (q.at.trim() === '' ? undefined : pins.find((p) => p.at === q.at.trim()));

/** The questions a person is asked. **A cited pin is asked even where the model called it easy**: a wrong guess there
 *  rewrites what this repo's own tests expect, the one wrong done the branch-naming task kept producing. It is then the
 *  only one: one precise question, never a list beside it. Otherwise only what is hard to undo (#182). */
const toAsk = (three: readonly Question[], pins: readonly Pin[]): readonly Question[] => {
  const cited = three.find((q) => pinOf(q, pins) !== undefined);
  return cited === undefined ? three.filter((q) => q.undo === 'hard') : [cited];
};

/** A question as the card and the brief say it: a cited one with its test line, so the developer reads the line
 *  itself and not the model's account of it. */
const said = (q: Question, pins: readonly Pin[]): string => {
  const pin = pinOf(q, pins);
  return pin === undefined ? q.ask : `${q.ask} (${pin.at}: ${pin.text})`;
};

/** At most three, once, before the work — and where nobody is asked, none at all. Each arrives with the assumption
 *  the expansion would make, so full-auto is an *answer* rather than a shrug, and the report is asked to restate it
 *  (`verify.ts`). The two halves come back apart (T58 row 3): what nobody answered is assumed, what was answered
 *  re-derives the lines it settles (`spec-answered.ts`), its pin with it. */
export const settle = async (i: Asking, questions: readonly Question[]): Promise<Settled> => {
  const three = questions.slice(0, SPEC.questions);
  const pins = i.pins ?? [];
  const asked = i.nobodyAsked ? [] : toAsk(three, pins);
  const answers = asked.length === 0 ? [] : await i.ask(asked.map((q) => said(q, pins)));
  const answerOf = (q: Question): string => (answers[asked.indexOf(q)] ?? '').trim();
  return {
    assumptions: three.filter((q) => answerOf(q) === '').map((q) => `${said(q, pins)} — assumed: ${q.assume}`),
    answered: three.flatMap((q) => {
      const pin = pinOf(q, pins);
      return answerOf(q) === '' ? [] : [{ ask: q.ask, answer: answerOf(q), ...(pin === undefined ? {} : { pin }) }];
    }),
  };
};
