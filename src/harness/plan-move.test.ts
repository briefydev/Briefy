// A worker chosen but signed out inside Briefy: workers ran on another plan, the quota the person was saving, with no word.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { err } from '../core/result.js';
import { reportEvent } from '../evals/kit.js';
import { bootHarness } from './fixture.js';
import { answerLease, answerRunner } from './model-fixture.js';
import { MOVE_ON, planMoves, WAIT_FOR } from './plan-move.js';
import type { RoleRow } from './roles.js';
import { createTaskRunner } from './tasks.js';

const LOST: RoleRow = { role: 'worker', model: 'plan-cli:strong', by: 'signed out', why: 'other-cli:big is not signed in inside Briefy — sign-in-command signs it in' };

/** A folder's card and its kept answers: `answers` are what the card gets, in turn. */
const folder = (answers: readonly string[], kept: Config['planMoves'] = {}) => {
  let config: Config = { ...DEFAULT_CONFIG, planMoves: kept };
  let asked = 0;
  const ask = vi.fn<(text: string, options: readonly string[]) => Promise<string>>(() => Promise.resolve(answers[asked++] ?? ''));
  const save = vi.fn((patch: (now: Config) => Partial<Config>) => { config = { ...config, ...patch(config) }; return Promise.resolve(); });
  const may = planMoves({ asker: { ask }, repo: '/r', config: () => config, save });
  return { may, ask, kept: () => config.planMoves };
};

describe('work moves off the worker you chose only on your word, asked once per folder', () => {
  it('asks once, says what was lost and where it would run, and keeps the answer for this folder', async () => {
    const f = folder([MOVE_ON]);
    expect([await f.may(LOST), await f.may(LOST)]).toEqual([true, true]);
    expect(f.ask.mock.calls.map(([text, options]) => [text.startsWith(`${LOST.why}.`) && text.includes(LOST.model), options])).toEqual([[true, [MOVE_ON, WAIT_FOR]]]);
    expect(f.kept()).toEqual({ '/r': 'move' });
  });

  it('holds every task of the folder on wait, asking nothing more, and asks again after a card withdrawn unanswered', async () => {
    const waits = folder([WAIT_FOR]);
    expect([await waits.may(LOST), await waits.may(LOST), waits.ask.mock.calls.length, waits.kept()]).toEqual([false, false, 1, { '/r': 'wait' }]);
    const withdrawn = folder(['', MOVE_ON]);
    expect([await withdrawn.may(LOST), withdrawn.kept(), await withdrawn.may(LOST), withdrawn.ask.mock.calls.length]).toEqual([false, {}, true, 2]);
  });

  it('reads an answer kept before, and another folder’s answer is not this one’s', async () => {
    const kept = folder([], { '/r': 'move' });
    const other = folder([WAIT_FOR], { '/elsewhere': 'move' });
    expect([await kept.may(LOST), kept.ask.mock.calls.length, await other.may(LOST), other.ask.mock.calls.length]).toEqual([true, 0, false, 1]);
  });

  it('pauses a task of a folder that waits, starting no worker, and says the way out', async () => {
    const h = bootHarness();
    const f = answerRunner(h, answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); }));
    const runner = createTaskRunner({ ...f.options, asker: { ...h.asker, ask: () => Promise.resolve(WAIT_FOR) }, assign: { ...f.options.assign, lost: () => LOST } });
    expect(await runner.run('1', 'add auth', 'investigate')).toEqual(err(expect.stringContaining(`${LOST.why}; this folder waits for it — /role worker auto runs it on what is here`)));
    expect(f.acquire).not.toHaveBeenCalled();
    h.store.close();
  });
});
