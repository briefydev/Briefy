// A click its runner says the page did not answer is pressed again by the browser itself. The runner sees only its
// own document; a page may answer in another of its documents — a frame's click in the top page, a top click in a frame.
// Before that press the page's other documents are asked: a check that holds in one of them, or a fact one raised,
// says the click was answered, and it is not pressed again.
import { ok, type Result } from '../core/result.js';
import type { Answer, Fact, Step } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;
type Heard = { readonly tabId: number; readonly fact: Fact; readonly frame?: number };
const TOP = 0;
/** No waiting for a check tried in another document: the click's own already waited its time out. */
const AT_ONCE_MS = 1;

/** The facts a page's answer is made of, as the runner counts them: an `idle` or a `loaded` says only that nothing is. */
const answers = (f: Fact): boolean => f.kind !== 'idle' && f.kind !== 'loaded';
const withoutRefusal = (stopped: RunAnswer): RunAnswer => {
  const out = { ...stopped };
  delete out.untrusted;
  return out;
};

/** The frame a refused click ran in, and where the facts of the run that held it begin: the daemon hears no finer moment
 *  for the click itself. */
const refusedIn = new WeakMap<RunAnswer, { readonly frame: number; readonly since: number }>();
/** A run's answer, with where it ran kept when it carries a refusal. */
export const refusal = (ran: RunAnswer, o: { readonly frame: number; readonly since: number }): RunAnswer => {
  if (ran.untrusted !== undefined) refusedIn.set(ran, o);
  return ran;
};

export type Elsewhere = {
  readonly tabId: number;
  readonly heard: readonly Heard[];
  readonly frames: () => readonly number[];
  readonly tried: (step: Step, frame: number) => Promise<Result<RunAnswer, string>>;
  readonly onward: (from: number, frame: number) => Promise<Result<RunAnswer, string>>;
};

/** A failed wait for words, tried at once in each other document: where they stand, the program goes on from the step
 *  after it, there. No other wait or check: one for quiet, for a dialog closed or for something gone holds in any document
 *  that has none of it, and says nothing of the click. A check of words was tried elsewhere before the refusal stood. */
const holdsElsewhere = async (failed: Step | undefined, stopped: RunAnswer, frame: number, o: Elsewhere): Promise<Result<RunAnswer, string> | null> => {
  if (failed?.step !== 'wait' || failed.signal !== 'text') return null;
  for (const other of o.frames().filter((f) => f !== frame)) {
    const there = await o.tried({ ...failed, timeoutMs: AT_ONCE_MS }, other);
    if (!there.ok || there.value.error !== '') continue;
    const rest = await o.onward(stopped.done + 1, other);
    if (!rest.ok) return rest;
    const done = stopped.done + 1, error = rest.value.error.replace(/^step (\d+)/u, (_, n: string) => `step ${String(done + Number(n))}`);
    return ok(withoutRefusal({ ...rest.value, done: done + rest.value.done, error, facts: [...stopped.facts, ...there.value.facts, ...rest.value.facts] }));
  }
  return null;
};

/** The program's answer where another document answered the click, else null: press it, as before. Only a click is
 *  judged: a hover moved again does nothing twice, and a press the site refuses to a script (`real`) was never made. */
export const answeredElsewhere = async (steps: readonly Step[], stopped: RunAnswer, at: number, o: Elsewhere): Promise<Result<RunAnswer, string> | null> => {
  const ran = refusedIn.get(stopped);
  if (ran === undefined || stopped.real === true || steps[at]?.step !== 'click') return null;
  const held = await holdsElsewhere(steps[stopped.done], stopped, ran.frame, o);
  if (held !== null) return held;
  const raised = o.heard.slice(ran.since).some((h) => h.tabId === o.tabId && (h.frame ?? TOP) !== ran.frame && answers(h.fact));
  return raised ? ok(withoutRefusal(stopped)) : null;
};
