// A saved pick follows its model's retirement (task row 63): to the model the vendor names once its date has passed, or
// to the newest of a gone model's line where the login answered without it — and never while the model is offered.
import { describe, expect, it } from 'vitest';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import type { Catalog } from '../providers/catalog.js';
import { candidates, OWN_CLI_CHAT } from '../providers/index.js';
import { savedConfig } from './fixture.js';
import { movePicks, pickOf, successorOf } from './model-moves.js';

const RETIRES = Date.parse('2026-10-14T19:00:00Z');
const DAY = 86_400_000;
/** The second vendor's catalog as its 0.160.0 listed it on 2026-10-04, GPT-5.5 dated to retire. */
const CATALOG: Catalog = {
  at: '2026-10-04T04:26:44.349Z',
  families: { 'codex-thread': ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'] },
  facts: { 'gpt-5.5': { efforts: ['low'], fast: false, retires: { at: '2026-10-14T19:00:00Z', to: 'gpt-6.1-sol', by: 'codex-thread' } } },
};
const ANSWERED = new Set(['codex-thread'] as const);

describe('where a saved model goes', () => {
  it('to the model the vendor names, once the retirement date has passed — not a day before', () => {
    const at = { model: 'gpt-5.5', family: 'codex-thread', catalog: CATALOG, answered: ANSWERED } as const;
    expect(successorOf({ ...at, now: RETIRES - DAY })).toBeNull();
    expect(successorOf({ ...at, now: RETIRES })).toEqual({ to: 'gpt-6.1-sol', said: 'gpt-5.5 retired' });
  });

  it('a model the login answered without goes to the newest of its own line — gpt-5.6-sol to gpt-6.1-sol', () => {
    expect(successorOf({ model: 'gpt-5.6-sol', family: 'codex-thread', catalog: CATALOG, answered: ANSWERED, now: 0 })).toEqual({ to: 'gpt-6.1-sol', said: 'gpt-5.6-sol is no longer offered' });
  });

  it('a retirement is its own family’s: the plan catalog that dated it does not move a key’s pick on the same name', () => {
    const keyed: Catalog = { ...CATALOG, families: { ...CATALOG.families, 'openai-api': ['gpt-6.1-sol', 'gpt-5.5'] } };
    expect(successorOf({ model: 'gpt-5.5', family: 'openai-api', catalog: keyed, answered: new Set(['openai-api'] as const), now: RETIRES })).toBeNull();
  });

  it('stays while it is offered, while its login has not answered, and where its line has nothing newer', () => {
    expect(successorOf({ model: 'gpt-5.6-luna', family: 'codex-thread', catalog: CATALOG, answered: ANSWERED, now: 0 })).toBeNull();
    expect(successorOf({ model: 'gpt-5.6-sol', family: 'codex-thread', catalog: CATALOG, answered: new Set(), now: 0 })).toBeNull();
    expect(successorOf({ model: 'gpt-7-sol', family: 'codex-thread', catalog: CATALOG, answered: ANSWERED, now: 0 })).toBeNull();
  });
});

describe('the saved picks, moved', () => {
  it('the front and every role on the retired model move, are saved, and are said once', async () => {
    const picks = savedConfig({ front: 'codex-thread:gpt-5.5', roles: { '/repo': { worker: 'codex:gpt-5.5', reviewer: 'codex:gpt-6-astra', supervisor: 'codex-thread:gpt-5.6-sol' } } });
    const said = await movePicks(picks, { catalog: CATALOG, answered: ['codex-thread'], now: RETIRES });
    expect(said).toBe('gpt-5.5 retired · your picks now use gpt-6.1-sol · gpt-5.6-sol is no longer offered · your picks now use gpt-6.1-sol');
    expect(picks.saved).toHaveLength(1);
    expect(picks.config().front).toBe('codex-thread:gpt-6.1-sol');
    expect(picks.config().roles['/repo']).toEqual({ worker: 'codex:gpt-6.1-sol', reviewer: 'codex:gpt-6-astra', supervisor: 'codex-thread:gpt-6.1-sol' });
  });

  it('a local model, an endpoint of your own and a bare adapter are never moved; nothing moved is nothing saved', async () => {
    const picks = savedConfig({ front: 'ollama:qwen3:8b', roles: { '': { worker: 'codex', reviewer: 'openai-compat:local:gpt-5.6-sol' } } });
    expect(await movePicks(picks, { catalog: CATALOG, answered: ['codex-thread'], now: RETIRES })).toBe('');
    expect(picks.saved).toEqual([]);
  });

  // 2026-11-24: a folder that chose an installed CLI saves that CLI's own row, and its `cli` was read as a model's name.
  it('an installed CLI’s own row names no model, whichever CLI it is: it stays the pick beside a model named as a later `cli`', async () => {
    const found = (): string => '/installed/cli';
    const rows = candidates(NOTHING_SIGNED_IN, { prefix: '', cwd: '/tmp', tools: [], dispatch: () => Promise.reject(new Error('not asked')), ownCalls: () => true, cliBin: found, planBin: found, acpBin: found }).map((c) => c.id);
    expect(rows).toContain(OWN_CLI_CHAT);
    expect(rows.filter((id) => id.endsWith(':cli'))).toHaveLength(2);
    expect(rows.map((id) => [id, pickOf(id)])).toEqual(rows.map((id) => [id, null]));
    const picks = savedConfig({ front: OWN_CLI_CHAT, roles: { '/repo': { front: OWN_CLI_CHAT } } });
    expect(await movePicks(picks, { catalog: { at: '', families: { 'codex-native-thread': ['cli-2'] } }, answered: ['codex-native-thread'], now: RETIRES })).toBe('');
    expect(picks.saved).toEqual([]);
    // A model named on the same sign-in is a pick as before.
    expect(pickOf('codex-native-thread:gpt-6.1-sol')).toEqual({ family: 'codex-native-thread', model: 'gpt-6.1-sol' });
  });
});
