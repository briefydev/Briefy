// **None of Briefy's own prompts on the plan login whose terms forbid them** (S116, task row 106), on a booted front:
// the machine's one sign-in is that login, every row of it as detection builds it, with a session standing in for each
// door so nothing reaches a vendor. Its chat is the developer's own and goes on exactly as before; the aside, the
// ladder and a goal's calls — every call whose prompt is Briefy's — are refused, and its sealed session never opens.
import { describe, expect, it, vi } from 'vitest';
import { mustBoot, NO_AUTH } from '../evals/scripted.js';
import type { Provider } from '../providers/types.js';
import { tempRepo } from '../workers/fixture.js';
import { listeningModel } from './model-fixture.js';

const sent: string[] = [];
const opened = { chat: 0, sealed: 0 };
const chat = (): Provider => {
  opened.chat += 1;
  return listeningModel(sent, (content) => `heard “${content.split('\n').at(-1) ?? ''}”`);
};
const sealed = (): Provider => {
  opened.sealed += 1;
  return listeningModel(sent, () => '{}');
};

/** The login's rows are the ones `forOwnPrompts` changes: picked out by the rule itself, never by a name. */
vi.mock(import('../providers/index.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    candidates: (auth, ctx) => actual.candidates({ ...auth, sessionLogin: true, codexLogin: false }, { ...ctx, planChat: () => true }).filter((c) => actual.forOwnPrompts(c) !== c).map((c) => ({ ...c, open: chat, sealed })),
  };
});

/** On the old way, said off at boot: the login's chat rows and its refused sealed door are that way's. With own calls on,
 *  the default since the owner's decision 1 (2026-11-16), chat runs only in an installed CLI and Briefy's own calls go
 *  to workers, so no sealed door is opened on any login (`front.ts sealedFor`). */
const booted = async (): ReturnType<typeof mustBoot> => {
  sent.length = 0;
  opened.chat = 0;
  opened.sealed = 0;
  return mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'none', preferred: null, ownCalls: 'off' });
};

describe('the plan login whose terms forbid Briefy’s own prompts (S116)', () => {
  it('keeps its chat as it was: every row listed, one chosen, and a typed line put to its own session', async () => {
    const b = await booted();
    const rows = b.front.list();
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.filter((r) => r.selected)).toHaveLength(1);
    const said = await b.front.run('how do I run the parser?');
    expect(said.ok).toBe(true);
    expect(sent.at(-1)).toContain('how do I run the parser?');
    expect(opened.chat).toBeGreaterThan(0);
    await b.stop();
  });

  it('puts none of Briefy’s own calls to it — no aside, no rung, no goal call — whichever of its models is the supervisor', async () => {
    const b = await booted();
    const refusedEverywhere = async (): Promise<void> => {
      for (const call of [b.front.sealed, b.front.goal.plan, b.front.goal.quick]) {
        const r = await call('answer with {}', 8, 1000);
        // Refused for the login's terms, not for a session it lacks: it says why, and what moves the calls.
        const said = r.ok ? r.value : r.error;
        expect(said).toMatch(/never used for Briefy.s own prompts/v);
        expect(said).toMatch(/`\/role supervisor <model>` picks a key or another vendor.s plan/v);
        expect(said).not.toContain('cannot open a session without tools');
      }
      expect(b.front.ladder()).toEqual([]);
    };
    await refusedEverywhere();
    const other = b.front.list().find((r) => !r.selected)?.id ?? '';
    await b.front.chooseRole('supervisor', other);
    await refusedEverywhere();
    expect(opened.sealed).toBe(0);
    await b.stop();
  });
});
