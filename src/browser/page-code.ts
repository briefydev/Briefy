// Code run in the page, and what became of it where its answer was not heard. A program goes on in the page when the
// wait for its answer ends, so its promise is kept there under a name of its own: the page is asked for that same end,
// and the code is never run again. The name is gone once the end is read, or a while after it came.
import { randomUUID } from 'node:crypto';
import { GOAL } from '../core/budgets.js';
import { fitted } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import { isRecord, type Debug, type Params } from './hand-acts.js';

/** How long a program that still runs is waited for once its answer did not come, and again before the next act. */
const HOLD_MS = 30_000;
/** One question to the page waits this long, so a stop is heard between two. */
const ROUND_MS = 3000;
/** An end nobody asked for is kept in the page this long. */
const KEPT_MS = 120_000;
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

type Program = { readonly name: string; readonly debug: Debug };
/** A program not known to have ended. `told`: the next act was held for it once. */
type Left = { readonly program: Program; readonly told: boolean };
const evaluated = { awaitPromise: true, returnByValue: true };
/** The code as the body of an async function, its promise kept under the program's name. */
const started = (name: string, js: string): string => `(() => {
const run = (async () => {\n${js}\n})();
Object.defineProperty(globalThis, ${JSON.stringify(name)}, { value: run, configurable: true });
const drop = () => { setTimeout(() => { delete globalThis[${JSON.stringify(name)}]; }, ${String(KEPT_MS)}); };
run.then(drop, drop);
return run;
})()`;
const askedFor = (name: string, ms: number): string => `(() => {
const run = globalThis[${JSON.stringify(name)}];
if (run === undefined) return { is: 'gone' };
return Promise.race([run.then((value) => ({ is: 'ended', value })), new Promise((done) => { setTimeout(() => { done({ is: 'running' }); }, ${String(ms)}); })]);
})()`;

/** `gone`: the page no longer has it, so another document came. `unheard`: the page could not be asked. */
type End = { readonly is: 'ended'; readonly said: Result<string, string> } | { readonly is: 'running' | 'gone' | 'unheard' };
const ended = (said: Result<string, string>): End => ({ is: 'ended', said });
const asked = async (p: Program, ms: number): Promise<End> => {
  const got = await p.debug('Runtime.evaluate', { expression: askedFor(p.name, ms), ...evaluated });
  if (!got.ok) return { is: 'unheard' };
  const threw = thrownIn(got.value.result), end = valueIn(got.value.result);
  if (threw !== null) return ended(err(threw));
  if (!isRecord(end)) return { is: 'unheard' };
  return end['is'] === 'ended' ? ended(answerOf(null, end['value'])) : { is: end['is'] === 'running' ? 'running' : 'gone' };
};
const forget = async (p: Program): Promise<void> => { await p.debug('Runtime.evaluate', { expression: `delete globalThis[${JSON.stringify(p.name)}]`, returnByValue: true }); };

const tellingOf = (end: End, { told }: Pick<Left, 'told'>): readonly string[] => {
  if (end.is === 'ended') return [`the code that still ran in the page has ended since: ${end.said.ok ? end.said.value : end.said.error}`];
  return end.is === 'running' && !told ? [STILL] : [];
};

export type PageCode = {
  /** Code in the page, the body of an async function, with a person's gesture: what it returns, as words, as much as one
   *  part of a page's text. */
  readonly run: (js: string) => Promise<Result<string, string>>;
  /** What the next act has to know of a program that still ran: how it ended, or, once, that it has not after another
   *  wait. Null where there is nothing to tell. */
  readonly since: () => Promise<string | null>;
};
/** `debug`: the debugger of the tab the hands are on, which stays that tab's. `waiting`: told once a wait begins. */
export const pageCode = (o: { readonly debug: () => Debug; readonly waiting: (said: string) => void; readonly stopped: () => boolean; readonly holdMs?: number }): PageCode => {
  const { holdMs = HOLD_MS } = o;
  let left: readonly Left[] = [];
  const endOf = async (p: Program, ms: number): Promise<End> => {
    const by = Date.now() + ms;
    let end = await asked(p, 0);
    if (end.is === 'running' && ms > 0) o.waiting(RUNNING);
    while (end.is === 'running' && Date.now() < by && !o.stopped()) end = await asked(p, Math.min(ROUND_MS, by - Date.now()));
    if (end.is === 'ended') await forget(p);
    return end;
  };
  return {
    run: async (js) => {
      const p: Program = { name: `__briefy_${randomUUID()}`, debug: o.debug() };
      const ran = await p.debug('Runtime.evaluate', { expression: started(p.name, js), ...evaluated, userGesture: true });
      if (ran.ok) {
        await forget(p);
        return answerOf(thrownIn(ran.value.result), valueIn(ran.value.result));
      }
      const end = await endOf(p, holdMs);
      if (end.is === 'ended') return end.said;
      if (end.is !== 'gone') left = [...left, { program: p, told: false }];
      return err(end.is === 'running' ? STILL : ran.error);
    },
    since: async () => {
      const lines: string[] = [], still: Left[] = [];
      for (const { program, told } of left) {
        const end = await endOf(program, told ? 0 : holdMs);
        lines.push(...tellingOf(end, { told }));
        if (end.is === 'running' || end.is === 'unheard') still.push({ program, told: told || end.is === 'running' });
      }
      left = still;
      return lines.length === 0 ? null : lines.join('; ');
    },
  };
};
