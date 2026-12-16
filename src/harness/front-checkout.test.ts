// **The checkout, read at every turn** (S6): the chat said "main stays at 62e74508 … origin doesn't have it yet" while
// main and origin were both at 1072f8d3, off a git line from earlier in its thread. This boots a front on a model,
// moves main between two typed lines, and reads what the model was sent: each turn names the commit main is at then.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mustBoot } from '../evals/scripted.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { commitAll, headSha, tempRepo } from '../workers/fixture.js';
import { listeningModel, onlyModel } from './model-fixture.js';

/** Every message the model was sent, one a turn. */
const sent: string[] = [];
const MODEL = 'plan-b:model-b';
/** What the dial set on the chat's session. */
const tune = vi.fn(() => Promise.resolve());
vi.mock(import('../providers/index.js'), async (importOriginal) => ({ ...(await importOriginal()), candidates: () => onlyModel(MODEL, () => ({ ...listeningModel(sent, (content) => { if (content.endsWith('fail')) throw new Error('the line dropped'); return 'noted'; }), tune })) }));

const chatIn = async (repo: string): ReturnType<typeof mustBoot> => {
  const b = await mustBoot({ cwd: repo, db: ':memory:', auth: NOTHING_SIGNED_IN, workers: 'none', preferred: MODEL });
  // A chat is chosen at its first turn, never at boot: taken here as `/use` takes it.
  await b.front.select(MODEL);
  sent.length = 0;
  return b;
};

describe('the front on a model, asked where the checkout stands', () => {
  it('sends the commit main is at as of each turn, never the one an earlier turn read', async () => {
    const repo = await tempRepo();
    const b = await chatIn(repo);
    const before = headSha(repo);
    await b.front.run('where is main?');
    await writeFile(join(repo, 'b.txt'), 'b\n');
    commitAll(repo, 'moved on');
    const after = headSha(repo);
    await b.front.run('and now?');
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain(`your checkout, read at this turn: main at ${before.slice(0, 8)} · no upstream · clean`);
    expect(sent[1]).toContain(`your checkout, read at this turn: main at ${after.slice(0, 8)} · no upstream · clean`);
    expect(sent[1]).not.toContain(before.slice(0, 8));
    await b.stop();
  });
});

// 2026-12-16: `medium` was set on the chat's session before its first line in every folder with no level chosen, over the
// `xhigh` its person had set in their own CLI, and the same model was weaker here than alone.
describe('the level of a chat on an installed CLI', () => {
  it('is the CLI’s own until the person chooses one in Briefy', async () => {
    const b = await chatIn(await tempRepo());
    tune.mockClear();
    await b.front.run('hello');
    expect(tune).not.toHaveBeenCalled();
    await b.front.run('/effort high');
    await b.front.run('hello again');
    expect(tune.mock.calls).toEqual([['high']]);
    await b.stop();
  });
});

// The review of 2026-12-16: cleared before the turn was sent, a piece of news was gone with a turn that never reached
// the model, and from every thread opened after it. Never cleared, it rode on every later line.
describe('news of the workers, in the lines after it', () => {
  it('is told again after a turn that failed, then once, and once more to a new thread', async () => {
    const b = await chatIn(await tempRepo());
    await b.front.wake('event: task #3 merged');
    const told = async (line: string): Promise<boolean> => { await b.front.run(line); return sent.at(-1)?.includes('task #3 merged') === true; };
    expect([await told('fail'), await told('what landed?'), await told('and now?')]).toEqual([true, true, false]);
    await b.front.clear();
    expect(await told('what landed?')).toBe(true);
    await b.stop();
  });
});
