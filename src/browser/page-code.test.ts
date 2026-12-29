import { setTimeout as sleep } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { GOAL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { isRecord, type Debug } from './hand-acts.js';
import { pageCode, RUNNING, STILL, type PageCode } from './page-code.js';

const LOST = 'the browser went away';
/** A page that runs what it is sent as a browser does. `loses`: how many answers never arrive, while what was sent runs on. */
const pageOf = ({ loses = 0 }: { readonly loses?: number } = {}) => {
  const fresh = (): Record<string, unknown> => createContext({ setTimeout, added: 0 });
  let page = fresh(), left = loses;
  const told: string[] = [];
  const debug: Debug = async (_method, params = {}) => {
    const ran = Promise.resolve(runInContext(String(params['expression']), page)).then(
      (value: unknown) => ({ result: { value } }),
      (e: unknown) => ({ exceptionDetails: { exception: { description: `Error: ${isRecord(e) ? String(e['message']) : ''}\n    at …` } } }),
    );
    if (left > 0) {
      left -= 1;
      return err(LOST);
    }
    return ok({ result: await ran, event: null });
  };
  const read = (expression: string): unknown => runInContext(expression, page);
  const code = (holdMs: number): PageCode => pageCode({ debug: () => debug, waiting: (said) => { told.push(said); }, stopped: () => false, holdMs });
  return { code, debug, told, added: () => read('added'), kept: () => read('Object.getOwnPropertyNames(globalThis).filter((n) => n.startsWith("__briefy")).length'), moves: () => { page = fresh(); } };
};
const adds = (ms: number, answer = 'added'): string => `await new Promise((r) => setTimeout(r, ${String(ms)})); added += 1; return ${JSON.stringify(answer)};`;
const ANSWERS_MS = 5000, SHORT_MS = 20, PROGRAM_MS = 200;
const said = (r: Result<string, string>): string => (r.ok ? r.value : r.error);

describe('code run in the page', () => {
  it('reads back what it returned and what it threw, and leaves nothing of it in the page', async () => {
    const page = pageOf(), code = page.code(ANSWERS_MS);
    expect(await code.run('return {n: 3}')).toEqual(ok('the code returned: {"n":3}'));
    expect(await code.run('throw new Error("no list")')).toEqual(err('the code threw: Error: no list'));
    expect([page.kept(), page.told, await code.since()]).toEqual([0, [], null]);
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
    expect([page.added(), page.told, page.kept(), await code.since()]).toEqual([1, [RUNNING], 0, null]);
    const throws = pageOf({ loses: 1 });
    expect(await throws.code(ANSWERS_MS).run('throw new Error("no list")')).toEqual(err('the code threw: Error: no list'));
  });

  it('says of a program past the wait that it goes on, once more before the next act, and then how it ended', async () => {
    const page = pageOf({ loses: 1 }), code = page.code(SHORT_MS);
    expect(await code.run(adds(PROGRAM_MS))).toEqual(err(STILL));
    expect([await code.since(), await code.since(), page.added()]).toEqual([STILL, null, 0]);
    await sleep(PROGRAM_MS * 2);
    expect(await code.since()).toBe('the code that still ran in the page has ended since: the code returned: added');
    expect([page.added(), page.kept(), await code.since()]).toEqual([1, 0, null]);
  });

  it('knows nothing of a program whose page has moved on', async () => {
    const page = pageOf({ loses: 1 }), code = page.code(SHORT_MS);
    const ran = code.run(adds(PROGRAM_MS));
    page.moves();
    expect(await ran).toEqual(err(LOST));
    expect(await code.since()).toBeNull();
  });

  it('keeps the ends of two programs apart', async () => {
    const page = pageOf({ loses: 1 }), code = page.code(SHORT_MS);
    expect(await code.run(adds(PROGRAM_MS, 'first'))).toEqual(err(STILL));
    expect(await code.run('return "second"')).toEqual(ok('the code returned: second'));
    await sleep(PROGRAM_MS * 2);
    expect(await code.since()).toBe('the code that still ran in the page has ended since: the code returned: first');
    expect(page.added()).toBe(1);
  });
});
