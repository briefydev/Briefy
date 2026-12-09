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
vi.mock(import('../providers/index.js'), async (importOriginal) => ({ ...(await importOriginal()), candidates: () => onlyModel(MODEL, () => listeningModel(sent, () => 'noted')) }));

describe('the front on a model, asked where the checkout stands', () => {
  it('sends the commit main is at as of each turn, never the one an earlier turn read', async () => {
    const repo = await tempRepo();
    // The front on a model is the old way, said off at boot: own calls, the default since 2026-11-16, chat only in an installed CLI.
    const b = await mustBoot({ cwd: repo, db: ':memory:', auth: NOTHING_SIGNED_IN, workers: 'none', preferred: MODEL, ownCalls: 'off' });
    sent.length = 0;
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
