// What a finished task's line says about the tester's tests (P10, §25.79 row 1 — the card half; `/decisions` is the
// other). Two facts, each off the event that established it: `task.tested` — who wrote them, their files, whether
// they failed at the tester's tip, and whether that model was the builder's own — and the verifier's check on them,
// which is whether the build left them alone. The same two `harness/digest.ts` reads, and never a sentence: the
// verifier's own words ride along whole, for the trace. And whether any check ran at all (row 41, 2026-10-01): a
// verdict that ran none is `ungated` on the line, never `verified`.
import type { Stamped } from '../core/events.js';
import { TESTS_KEPT } from '../core/words.js';

type Tested = Extract<Stamped, { type: 'task.tested' }>;

/** A task's tester record — null where no tester wrote any — and the verifier's newest check on those files, null
 *  until a verdict has read them; `ungated`: the newest passing verdict ran no check. */
type Held = { readonly tested: Tested | null; readonly check: { readonly ok: boolean; readonly evidence: string } | null; readonly ungated: boolean };
export type TestedFacts = Readonly<Record<string, Held>>;

/** Files the line names before it counts the rest. */
const FILES_SHOWN = 2;

/** What a finish says of its tests, the verifier's sentence behind it for the trace, and whether no check ran. */
export type TestsSaid = { readonly said: string; readonly why: string; readonly ungated: boolean };
export const NO_TESTS: TestsSaid = { said: '', why: '', ungated: false };

/** Every event that changes what a task's finish can say about its tests. A refused build is not a finish, so its
 *  entry waits for the next verdict. */
const NOTHING_HELD: Held = { tested: null, check: null, ungated: false };

const reduceTested = (t: TestedFacts, e: Stamped): TestedFacts => {
  if (e.type === 'task.tested') return { ...t, [e.taskId]: { ...NOTHING_HELD, tested: e } };
  if (e.type !== 'task.verified') return t;
  const was = t[e.taskId] ?? NOTHING_HELD;
  const ungated = e.passed && e.ungated === true;
  if (was === NOTHING_HELD && !ungated) return t;
  return { ...t, [e.taskId]: { ...was, check: e.checks.find((c) => c.name === TESTS_KEPT) ?? was.check, ungated } };
};

/** '' where no verdict held them: a line that claimed tests the verifier never read would be the digest's "not
 *  verified yet", unsaid. */
const testsSaid = ({ tested, check, ungated }: Held): TestsSaid => {
  if (tested === null || check?.ok !== true) return { ...NO_TESTS, ungated };
  const { by, files, red, independent } = tested;
  const who = independent ? by : `${by}, the builder’s own model,`;
  const more = files.length > FILES_SHOWN ? ` +${String(files.length - FILES_SHOWN)}` : '';
  const said = red ? `tests by ${who} untouched: ${files.slice(0, FILES_SHOWN).join(', ')}${more}` : `tests by ${who} passed before the build — they bound nothing`;
  return { said, why: check.evidence, ungated };
};

/** One event against the facts: what they are after it, and — for a finish — what its line says of its tests. A
 *  finish reads its entry once and lets it go. */
export const stepTested = (t: TestedFacts, e: Stamped): { readonly facts: TestedFacts; readonly tests: TestsSaid } => {
  const facts = reduceTested(t, e);
  const held = e.type === 'task.done' ? facts[e.taskId] : undefined;
  if (e.type !== 'task.done' || held === undefined) return { facts, tests: NO_TESTS };
  return { facts: Object.fromEntries(Object.entries(facts).filter(([id]) => id !== e.taskId)), tests: testsSaid(held) };
};
