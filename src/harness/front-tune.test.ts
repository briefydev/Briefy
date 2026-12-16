// 2026-12-16: `medium` was set on the chat's session before its first line in every folder with no level chosen, over the
// `xhigh` its person had set in their own CLI, and the same model was weaker here than alone.
import { describe, expect, it, vi } from 'vitest';
import { mustBoot } from '../evals/scripted.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { tempRepo } from '../workers/fixture.js';
import { listeningModel, onlyModel } from './model-fixture.js';

const MODEL = 'plan-b:model-b';
const tune = vi.fn(() => Promise.resolve());
vi.mock(import('../providers/index.js'), async (importOriginal) => ({ ...(await importOriginal()), candidates: () => onlyModel(MODEL, () => ({ ...listeningModel([], () => 'noted'), tune })) }));

describe('the level of a chat on an installed CLI', () => {
  it('is the CLI’s own until the person chooses one in Briefy', async () => {
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NOTHING_SIGNED_IN, workers: 'none', preferred: MODEL });
    await b.front.select(MODEL);
    await b.front.run('hello');
    expect(tune).not.toHaveBeenCalled();
    await b.front.run('/effort high');
    await b.front.run('hello again');
    expect(tune.mock.calls).toEqual([['high']]);
    await b.stop();
  });
});
