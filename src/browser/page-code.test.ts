import { setTimeout as sleep } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';
import { GOAL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { isRecord, type Debug } from './hand-acts.js';
import { pageCode, RUNNING, STILL, type PageCode } from './page-code.js';

const LOST = 'the browser went away';
let tabs = 0;
/** A page that runs what it is sent as a browser does. `loses`: how many answers never arrive, while what was sent runs on. */
const pageOf = ({ loses = 0, leaves = false }: { readonly loses?: number; /** The page moves on as an answer is lost. */ readonly leaves?: boolean } = {}) => {
  const fresh = (): Record<string, unknown> => createContext({ setTimeout, added: 0 });
  let page = fresh(), left = loses;
  const told: string[] = [];
  const debug: Debug = async (_method, params = {}) => {
    const at = page, ran = Promise.resolve().then((): unknown => runInContext(String(params['expression']), at)).then(
      (value: unknown) => ({ result: { value } }),
      (e: unknown) => ({ exceptionDetails: { exception: { description: `Error: ${isRecord(e) ? String(e['message']) : ''}\n    at …` } } }),
    );
    if (left > 0 && params['awaitPromise'] === true) {
      left -= 1;
      if (leaves) page = fresh();
      return err(LOST);
    }
    return ok({ result: await ran, event: null });
  };
  const read = (expression: string): unknown => runInContext(expression, page);
  tabs += 1;
  const tabId = tabs;
  const code = (holdMs: number, signal?: AbortSignal): PageCode => pageCode({ tab: () => tabId, debug: () => debug, waiting: (said) => { told.push(said); }, signal, holdMs });
  return { code, debug, told, added: () => read('added'), kept: () => read('Object.getOwnPropertyNames(globalThis).filter((n) => n.startsWith("__briefy")).length'), moves: () => { page = fresh(); } };
};
const adds = (ms: number, answer = 'added'): string => `await new Promise((r) => setTimeout(r, ${String(ms)})); added += 1; return ${JSON.stringify(answer)};`;
const PAST_MS = 121_000, ANSWERS_MS = 5000, SHORT_MS = 20, PROGRAM_MS = 200;
const said = (r: Result<string, string>): string => (r.ok ? r.value : r.error);

describe('code run in the page', () => {
  it('reads back what it returned and what it threw, and the page keeps nothing of it past two minutes', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const page = pageOf(), code = page.code(ANSWERS_MS);
    expect(await code.run('return {n: 3}')).toEqual(ok('the code returned: {"n":3}'));
    expect(await code.run('throw new Error("no list")')).toEqual(err('the code threw: Error: no list'));
    expect([page.kept(), page.told, await code.since('act')]).toEqual([2, [], null]);
    vi.advanceTimersByTime(PAST_MS);
    expect(page.kept()).toBe(0);
  });

  it('gives a long answer whole, and says of a longer one what is missing and how to get it', async () => {
    const code = pageOf().code(ANSWERS_MS), answer = async (value: string): Promise<string> => said(await code.run(`return ${JSON.stringify(value)}`));
    const whole = 'x'.repeat(GOAL.textChars);
    expect(await answer(whole)).toBe(`the code returned: ${whole}`);
    const text = Array.from({ length: 5000 }, (_, i) => String(i)).join(' '), cut = await answer(text);
    const [, part = '', shown = '', total, next] = /^the code returned: (.*)\n\[(\d+) of (\d+) characters shown; .*from character (\d+),/su.exec(cut) ?? [];
    expect([total, next]).toEqual([String(text.length), shown]);
    expect(text.slice(0, Number(shown)).trimEnd()).toBe(part);
    expect(cut.length).toBeLessThanOrEqual('the code returned: '.length + GOAL.textChars);
    expect(part.length).toBeGreaterThan(GOAL.textChars * 0.9);
  });

  it('asks the page for the end of a program whose answer was lost, and never runs it again', async () => {
    const page = pageOf({ loses: 1 }), code = page.code(ANSWERS_MS);
    expect(await code.run(adds(PROGRAM_MS))).toEqual(ok('the code returned: added'));
    expect([page.added(), page.told, await code.since('act')]).toEqual([1, [RUNNING], null]);
    const throws = pageOf({ loses: 1 });
    expect(await throws.code(ANSWERS_MS).run('throw new Error("no list")')).toEqual(err('the code threw: Error: no list'));
  });

  it('says of a program past the wait that it goes on, once more before the next act, and then how it ended', async () => {
    const page = pageOf({ loses: 1 }), code = page.code(SHORT_MS);
    expect(await code.run(adds(PROGRAM_MS))).toEqual(err(STILL));
    expect([await code.since('act'), await code.since('act'), page.added()]).toEqual([STILL, null, 0]);
    await sleep(PROGRAM_MS * 2);
    expect(await code.since('act')).toBe('the code that still ran in the page has ended since: the code returned: added');
    expect([page.added(), await code.since('act')]).toEqual([1, null]);
  });

  it('knows nothing of a program whose page has moved on', async () => {
    const code = pageOf({ loses: 1, leaves: true }).code(SHORT_MS);
    expect(await code.run(adds(PROGRAM_MS))).toEqual(err(LOST));
    expect(await code.since('act')).toBeNull();
  });

  it('says why the page could not be asked, and that alone where nothing came back at all', async () => {
    const answers = (errors: readonly string[]): PageCode => {
      const left = [...errors];
      tabs += 1;
      const tabId = tabs;
      return pageCode({ tab: () => tabId, debug: () => (_method, params) => Promise.resolve(params?.['expression'] === '0' ? ok({ result: {}, event: null }) : err(left.shift() ?? LOST)), waiting: () => undefined });
    };
    expect(await answers([LOST, 'no debugger']).run('return 1')).toEqual(err(`${LOST}, and the page could not be asked what became of it: no debugger`));
    expect(await answers([]).run('return 1')).toEqual(err(LOST));
  });

  it('keeps the ends of two programs apart', async () => {
    const page = pageOf({ loses: 1 }), code = page.code(SHORT_MS);
    expect(await code.run(adds(PROGRAM_MS, 'first'))).toEqual(err(STILL));
    expect(await code.run('return "second"')).toEqual(ok('the code returned: second'));
    await sleep(PROGRAM_MS * 2);
    expect(await code.since('act')).toBe('the code that still ran in the page has ended since: the code returned: first');
    expect(page.added()).toBe(1);
  });

  it('tells the next goal in the tab how a program ended that the goal before it left', async () => {
    const page = pageOf({ loses: 1 }), before = page.code(SHORT_MS);
    expect(await before.run(adds(PROGRAM_MS))).toEqual(err(STILL));
    expect(before.runs()).toBe(true);
    const next = page.code(ANSWERS_MS);
    expect(await next.since('goal')).toBe('code that an earlier goal ran in this page has ended since: the code returned: added');
    expect([page.added(), next.runs(), before.runs(), await next.since('act')]).toEqual([1, false, false, null]);
  });

  it('lets go of the answer at a stop, and the next goal waits for the end', async () => {
    const page = pageOf(), stop = new AbortController(), before = page.code(ANSWERS_MS, stop.signal), ran = before.run(adds(PROGRAM_MS));
    setTimeout(() => { stop.abort(); }, SHORT_MS);
    expect((await ran).ok).toBe(false);
    expect([page.added(), page.told, before.runs()]).toEqual([0, [], true]);
    expect(await page.code(ANSWERS_MS).since('goal')).toContain('has ended since: the code returned: added');
    expect([page.added(), page.told]).toEqual([1, [RUNNING]]);
  });

  it('sends no code once a stop came while the debugger was put on the tab', async () => {
    const page = pageOf(), stop = new AbortController(), code = page.code(ANSWERS_MS, stop.signal), ran = code.run('added += 1');
    stop.abort();
    expect((await ran).ok).toBe(false);
    expect([page.added(), page.kept(), code.runs(), await page.code(ANSWERS_MS).since('goal')]).toEqual([0, 0, false, null]);
  });

  it('sends no code to a tab the debugger cannot be on', async () => {
    const sent = vi.fn<Debug>(() => Promise.resolve(err('another debugger is on it')));
    const code = pageCode({ tab: () => 0, debug: () => sent, waiting: () => undefined });
    expect([await code.run('return 1'), sent.mock.calls.length, code.runs()]).toEqual([err('another debugger is on it'), 1, false]);
  });

  it('holds the next goal once for a program that never ends, and forgets it with its page', async () => {
    const page = pageOf({ loses: 1 }), goes = 'code that an earlier goal ran in this page has not ended: it goes on there and may still change it';
    await page.code(SHORT_MS).run('await new Promise(() => undefined)');
    page.told.length = 0;
    const next = page.code(SHORT_MS);
    expect([await next.since('goal'), await next.since('act'), page.told]).toEqual([goes, null, [RUNNING]]);
    expect([await page.code(SHORT_MS).since('goal'), page.told]).toEqual([goes, [RUNNING]]);
    page.moves();
    expect(await page.code(SHORT_MS).since('goal')).toBeNull();
  });
});
