// Code run in the page, and what became of it where its answer was not heard. A program goes on in the page when the
// wait for its answer ends, so what became of it is kept there under a name of its own: the page is asked for that end,
// and the code is never run again. The name is gone once the end is read, or a while after it came.
import { randomUUID } from 'node:crypto';
import { withAbort } from '../core/abort.js';
import { GOAL } from '../core/budgets.js';
import { fitted } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { isThawed } from './frozen.js';
import { isRecord, type Debug, type Params } from './hand-acts.js';

/** How long a program that still runs is waited for once its answer did not come, and again before the next act. */
const HOLD_MS = 30_000;
/** Between two questions to the page. */
const ROUND_MS = 300;
/** An end nobody asked for is kept in the page this long. */
const KEPT_MS = 120_000;
const CUT = 'the stop came before its answer';
export const RUNNING = 'the code in the page has not ended';
export const STILL = 'the code has not ended: it goes on in the page and may still change it';

/** How the rest of a long answer is had: only the code can give it. */
const restOf = (next: number): string => `the rest was not read: return it in parts, the next from character ${String(next)}, or return a shorter list`;
const saidOf = (value: unknown): string => fitted(value === undefined ? 'nothing' : typeof value === 'string' ? value : JSON.stringify(value), GOAL.textChars, restOf);
const valueIn = (answer: Params): unknown => (isRecord(answer['result']) ? answer['result']['value'] : undefined);
/** What the code threw, by its first line; null where it threw nothing. */
const thrownIn = (answer: Params): string | null => {
  const thrown = answer['exceptionDetails'];
  if (!isRecord(thrown)) return null;
  const ex = thrown['exception'];
  return `the code threw: ${isRecord(ex) && typeof ex['description'] === 'string' ? ex['description'].split('\n')[0] ?? '' : String(thrown['text'])}`;
};
const answerOf = (threw: string | null, value: unknown): Result<string, string> => (threw === null ? ok(`the code returned: ${saidOf(value)}`) : err(threw));

/** Who asks what became of a program: a goal that gets the tab, or an act about to go out. */
type Asker = 'goal' | 'act';
type Program = { readonly name: string; readonly tabId: number; readonly debug: Debug };
/** A program not known to have ended. `held`: who was held for it already, once each. */
type Left = { readonly name: string; readonly held: readonly Asker[] };
/** By tab, for longer than a goal: a stopped goal's program is still the next one's to hear of. */
const leftIn = new Map<number, readonly Left[]>();
const put = (tabId: number, name: string, held: readonly Asker[]): void => { leftIn.set(tabId, [...(leftIn.get(tabId) ?? []).filter((l) => l.name !== name), { name, held }]); };
const drop = (tabId: number, name: string): void => {
  const others = (leftIn.get(tabId) ?? []).filter((l) => l.name !== name);
  if (others.length === 0) leftIn.delete(tabId);
  else leftIn.set(tabId, others);
};
/** The code as the body of an async function, what became of it kept under the program's name. */
const started = (name: string, js: string): string => `(() => {
const run = (async () => {\n${js}\n})(), kept = { is: 'running' };
Object.defineProperty(globalThis, ${JSON.stringify(name)}, { value: kept, configurable: true });
const over = (end) => { Object.assign(kept, end); setTimeout(() => { delete globalThis[${JSON.stringify(name)}]; }, ${String(KEPT_MS)}); };
run.then((value) => { over({ is: 'ended', value }); }, (thrown) => { over({ is: 'threw', thrown }); });
return run;
})()`;
/** Answered at once, by no promise and no timer of the page: a hidden page's may stand still. */
const askedFor = (name: string): string => `(() => {
const kept = globalThis[${JSON.stringify(name)}];
if (kept === undefined) return { is: 'gone' };
if (kept.is === 'threw') throw kept.thrown;
return kept;
})()`;

/** `gone`: the page no longer has it, so another document came. `unheard`: the page could not be asked. */
type End = { readonly is: 'ended'; readonly said: Result<string, string> } | { readonly is: 'running' | 'gone' } | { readonly is: 'unheard'; readonly why: string };
const ended = (said: Result<string, string>): End => ({ is: 'ended', said });
const asked = async (p: Program): Promise<End> => {
  const got = await p.debug('Runtime.evaluate', { expression: askedFor(p.name), returnByValue: true }, undefined, { looks: true });
  if (!got.ok) return isThawed(got.error) ? ended(err(got.error)) : { is: 'unheard', why: got.error };
  const threw = thrownIn(got.value.result), end = valueIn(got.value.result);
  if (threw !== null) return ended(err(threw));
  if (!isRecord(end)) return { is: 'unheard', why: 'no answer of its own came back' };
  return end['is'] === 'ended' ? ended(answerOf(null, end['value'])) : { is: end['is'] === 'running' ? 'running' : 'gone' };
};
const forget = async (p: Program): Promise<void> => { await p.debug('Runtime.evaluate', { expression: `delete globalThis[${JSON.stringify(p.name)}]`, returnByValue: true }); };

const isOver = (end: End): boolean => end.is === 'ended' || end.is === 'gone';
const NAMED: Record<Asker, string> = { goal: 'code that an earlier goal ran in this page', act: 'the code that still ran in the page' };
const tellingOf = (end: End, who: Asker, { waited }: { readonly waited: boolean }): readonly string[] => {
  if (end.is === 'ended') return [`${NAMED[who]} has ended since: ${end.said.ok ? end.said.value : end.said.error}`];
  if (end.is !== 'running') return [];
  return who === 'goal' ? [`${NAMED.goal} has not ended: it goes on there and may still change it`] : waited ? [STILL] : [];
};

export type PageCode = {
  /** Code in the page, the body of an async function, with a person's gesture: what it returns, as words, as much as one
   *  part of a page's text. */
  readonly run: (js: string) => Promise<Result<string, string>>;
  /** What became of programs whose end was not heard, in the tabs these hands worked in and the one they are on: waited
   *  for once for each asker. Null where there is nothing to tell. */
  readonly since: (who: Asker) => Promise<string | null>;
  /** Whether a program these hands started may go on in its page. */
  readonly runs: () => boolean;
};
/** `waiting`: told once a wait begins. A stop lets go of an answer at once: the program is known by its tab. */
export const pageCode = (o: { readonly tab: () => number; readonly debug: (tabId: number) => Debug; readonly waiting: (said: string) => void; readonly signal?: AbortSignal | undefined; readonly holdMs?: number }): PageCode => {
  const { holdMs = HOLD_MS } = o, mine = new Set<string>(), tabs = new Set<number>();
  const debugOf = (tabId: number): Debug => (...call) => withAbort(o.debug(tabId)(...call), o.signal).catch((cause: unknown) => { if (o.signal?.aborted === true) return err(CUT); throw cause; });
  /** How a program ended, waited for up to `ms`; one that is over is forgotten. */
  const endOf = async (p: Program, ms: number): Promise<End> => {
    const by = Date.now() + ms;
    let end = await asked(p);
    if (end.is === 'running' && ms > 0) o.waiting(RUNNING);
    while (end.is === 'running' && Date.now() < by && o.signal?.aborted !== true) {
      await sleep(Math.min(ROUND_MS, by - Date.now()));
      end = await asked(p);
    }
    if (end.is === 'ended') await forget(p);
    if (isOver(end)) drop(p.tabId, p.name);
    return end;
  };
  return {
    run: async (js) => {
      const tabId = o.tab(), p: Program = { name: `__briefy_${randomUUID()}`, tabId, debug: debugOf(tabId) };
      // With the debugger on the tab first, the code goes out at once: let go of before that, it could start in the next goal's page.
      const on = await o.debug(tabId)('Runtime.evaluate', { expression: '0' });
      if (!on.ok) return on;
      if (o.signal?.aborted === true) return err(CUT);
      mine.add(p.name);
      tabs.add(tabId);
      put(tabId, p.name, []);
      const ran = await p.debug('Runtime.evaluate', { expression: started(p.name, js), awaitPromise: true, returnByValue: true, userGesture: true });
      if (ran.ok) {
        drop(tabId, p.name);
        await forget(p);
        return answerOf(thrownIn(ran.value.result), valueIn(ran.value.result));
      }
      if (isThawed(ran.error)) {
        drop(tabId, p.name);
        return ran;
      }
      const end = await endOf(p, holdMs);
      if (end.is === 'ended') return end.said;
      if (end.is === 'running') return err(STILL);
      return err(end.is === 'unheard' && end.why !== ran.error ? `${ran.error}, and the page could not be asked what became of it: ${end.why}` : ran.error);
    },
    since: async (who) => {
      const lines: string[] = [];
      for (const tabId of new Set([...tabs, o.tab()])) {
        for (const { name, held } of leftIn.get(tabId) ?? []) {
          const waited = !held.includes(who), end = await endOf({ name, tabId, debug: debugOf(tabId) }, waited ? holdMs : 0);
          lines.push(...tellingOf(end, who, { waited }));
          // A goal that was told of it at its start need not be held for it again at its first act.
          if (end.is === 'running') put(tabId, name, who === 'goal' ? ['goal', 'act'] : [...held, who]);
        }
      }
      return lines.length === 0 ? null : lines.join('; ');
    },
    runs: () => [...tabs].some((tabId) => (leftIn.get(tabId) ?? []).some((l) => mine.has(l.name))),
  };
};
