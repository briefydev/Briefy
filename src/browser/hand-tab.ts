// A program with the browser's own hands in it (2026-09-24): the page's steps run by the page's runner as they
// always were, in runs cut at each hand step, and each hand step made in between (`hand-run.ts`) on the tab's
// debugger — one `cdp` call per command, whichever backend holds the tab. A hand step that fails stops the program
// there, said as the runner says a step it could not do, so the ladder reads it the same (`drive/heal.ts`). What an
// act left to read is kept as the tab's words for the validator (`said` facts).
import { err, ok, type Result } from '../core/result.js';
import { isRecord, type Debug } from './hand-acts.js';
import { runHand } from './hand-run.js';
import { isHand, isLook, settleAfter, type HandStep } from './hand-steps.js';
import { untilPainted } from './painted.js';
import type { PageCode } from './page-code.js';
import { pictureInto } from './pixels.js';
import { captureScreen } from './read.js';
import type { Backend } from './backend.js';
import type { Answer, Fact, Ref, Step } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;
type Tree = { readonly refs: readonly Ref[]; readonly view?: { readonly w: number; readonly h: number } | undefined };
/** On a Mac the command key is ⌘: the browser runs on this machine, whichever backend holds it. */
const MAC = process.platform === 'darwin';

export type TabHands = {
  /** A program of page steps and hand steps, in order: how far it got, and why it stopped. */
  readonly run: (steps: readonly (Step | HandStep)[]) => Promise<Result<RunAnswer, string>>;
};

/** The tab's debugger as the acts call it: one `cdp` call, its answer read. */
export const debugOn = (link: Backend, tabId: () => number): Debug => async (method, params = {}, wait, o) => {
  const got = await link.ask({ type: 'cdp', tabId: tabId(), method, params, ...(wait === undefined ? {} : { wait }) }, { extraMs: wait?.ms ?? 0, ...o });
  if (!got.ok) return got;
  if (got.value.of === 'cdp') return ok({ result: got.value.result, event: got.value.event });
  return err(got.value.of === 'error' ? `browser: ${got.value.text}` : 'browser: the wrong answer came back');
};

/** Whether the tab's page had to be waited for until it had painted, for a real press in a step's place: what was measured
 *  on it before may have moved. A hover only moves the pointer, which every page gets. */
export const paintAwaited = async (link: Backend, tabId: number, step: Step | undefined): Promise<boolean> => step?.step !== 'hover' && untilPainted(debugOn(link, () => tabId), tabId);
/** The size of the part of the page that is shown, asked as a point is used: the window may have changed since the page was
 *  read, and the browser's own debugging bar takes some of its height. */
const shownOf = async (debug: Debug): Promise<{ readonly w: number; readonly h: number } | null> => {
  const got = await debug('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true }, undefined, { looks: true });
  const answer = got.ok ? got.value.result['result'] : undefined;
  const size = isRecord(answer) ? answer['value'] : undefined;
  if (!Array.isArray(size)) return null;
  const w: unknown = size[0], h: unknown = size[1];
  return typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0 ? { w, h } : null;
};
/** The steps whose input a page that has not painted does not get. */
const REAL_INPUT: ReadonlySet<HandStep['step']> = new Set(['pointer', 'drag', 'upload', 'paste', 'keys', 'wheel']);

/** A runner's word on a run of steps, re-counted from where that run began in the whole program. */
const rebased = (r: RunAnswer, base: number): RunAnswer => ({
  ...r,
  done: base + r.done,
  error: r.error.replace(/^step (\d+)/u, (_, n: string) => `step ${String(base + Number(n))}`),
  ...(r.untrusted === undefined ? {} : { untrusted: base + r.untrusted }),
});

/** A run of page steps right behind a hand's act: its first wait is told of the act, which the page's runner did not make, so
 *  that a page still to answer it is not taken for one that stands still. That wait runs in the top document: it has no ref. */
const behind = (act: Step | HandStep | undefined, page: readonly Step[]): readonly Step[] => {
  const [first, ...rest] = page;
  return act !== undefined && isHand(act) && !isLook(act) && first?.step === 'wait' && first.signal === 'idle' ? [{ ...first, after: settleAfter(act, 0) }, ...rest] : page;
};

/** `tabId`: the tab the hands are on now (`follow.ts`); `say`: what an act left to read, kept as the tab's words;
 *  `pictures`: the folder a picture is kept in; `keep`: one taken, by its path. */
export const handsOn = (o: { readonly link: Backend; readonly tabId: () => number; readonly code: PageCode['run']; readonly find: (text: string) => Promise<Result<string, string>>; readonly say: (line: string) => void; readonly pictures: string | undefined; /** The viewport, whose pixels a point read off a picture is in. */ readonly view: () => { readonly w: number; readonly h: number }; readonly keep: (path: string) => void; readonly tree: (ref: string) => Promise<Result<Tree, string>>; readonly onPage: (steps: readonly Step[]) => Promise<Result<RunAnswer, string>> }): TabHands => {
  /** Whether the hand step under way has sent anything to the browser. */
  let sent = false;
  const wasSent = (): boolean => sent;
  const debug = debugOn(o.link, o.tabId);
  const deps = {
    debug: (...a: Parameters<Debug>): ReturnType<Debug> => { sent = true; return debug(...a); },
    boxes: async (ref: string) => {
      const t = await o.tree(ref);
      return t.ok ? ok({ refs: t.value.refs, view: t.value.view }) : t;
    },
    shown: () => shownOf(debug),
    scroll: async (ref: string) => {
      await o.onPage([{ step: 'scroll', ref }]);
    },
    mac: MAC,
    code: (js: string) => { sent = true; return o.code(js); },
    find: o.find,
    picture: async (): Promise<Result<string, string>> => {
      const kept = await pictureInto(o.pictures, () => captureScreen(o.link, o.tabId(), o.view()));
      if (kept.ok) o.keep(kept.value);
      return kept;
    },
  };
  /** One hand step at `at` of the program: nothing on success, else the runner's answer that stops it — or the error that ends the goal. */
  const hand = async (s: HandStep, at: number, facts: readonly Fact[]): Promise<Result<RunAnswer | null, string>> => {
    sent = false;
    // Before a point is read off the page: one that has not painted may still move what stands there.
    if (REAL_INPUT.has(s.step)) await untilPainted(debug, o.tabId());
    const made = await runHand(deps, s);
    // A picture is what was asked for, not a way to it: no other plan makes up for one, so the goal ends here.
    if (!made.ok && s.step === 'picture') return err(`${s.step}: ${made.error}`);
    if (!made.ok) return ok({ of: 'run', done: at, error: `step ${String(at + 1)} ${s.step}: ${made.error}`, facts: [...facts], ...(wasSent() ? { sent: true } : {}) });
    if (made.value !== '') o.say(made.value);
    return ok(null);
  };
  const run = async (steps: readonly (Step | HandStep)[]): Promise<Result<RunAnswer, string>> => {
    let done = 0;
    const facts: Fact[] = [];
    while (done < steps.length) {
      const next = steps[done];
      if (next !== undefined && isHand(next)) {
        const stopped = await hand(next, done, facts);
        if (!stopped.ok) return stopped;
        if (stopped.value !== null) return ok(stopped.value);
        done += 1;
        continue;
      }
      const rest = steps.slice(done);
      const cut = rest.findIndex(isHand);
      const page = (cut === -1 ? rest : rest.slice(0, cut)).filter((x): x is Step => !isHand(x));
      const ran = await o.onPage(behind(steps[done - 1], page));
      if (!ran.ok) return ran;
      const whole = rebased({ ...ran.value, facts: [...facts, ...ran.value.facts] }, done);
      // A step failed, or a native box ended the batch (T40): the program stops where the runner did.
      if (ran.value.error !== '' || ran.value.done < page.length) return ok(whole);
      facts.push(...ran.value.facts);
      done = whole.done;
    }
    return ok({ of: 'run', done, error: '', facts });
  };
  return { run };
};
