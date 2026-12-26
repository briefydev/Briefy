// The models an agent CLI offers its chat, against a stand-in that answers as the protocol's page says. No real agent.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { acpCandidates } from './acp.js';
import { acpAgent } from './acp-fixture.js';
import { catalog, EMPTY_CATALOG, loadCatalog, setCatalog } from './catalog.js';
import { discoverAll, type Probes } from './discover.js';
import { listCandidates } from './front.js';
import { NOTHING_SIGNED_IN } from './auth.js';
import { loginsBehind } from './keys.js';
import type { StreamEvent } from './types.js';

vi.mock('node:child_process', async (actual) => ({ ...(await actual<typeof import('node:child_process')>()), spawn: vi.fn() }));
afterEach(() => { setCatalog(EMPTY_CATALOG); });

const options = (on: string, models: readonly unknown[] = [{ value: 'fast-1', name: 'Fast' }, { group: 'big', name: 'Big', options: [{ value: 'deep:2', name: 'Deep' }] }]) =>
  ({ configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'ask', options: [{ value: 'ask', name: 'Ask' }] }, { id: 'llm', name: 'Model', category: 'model', type: 'select', currentValue: on, options: models }] });
/** An agent on `fast-1` that answers every line; `takes` is what it says it stands on once asked for another. */
const agent = (o: { readonly offers?: Readonly<Record<string, unknown>>; readonly takes?: string } = {}) => {
  const cli = acpAgent((m) => { cli.send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }); }, () => o.offers ?? options('fast-1'));
  cli.child.stdin.on('data', () => {
    const m = cli.calls.at(-1);
    if (m?.method === 'session/set_config_option') cli.send({ jsonrpc: '2.0', id: m.id, result: options(o.takes ?? String(m.params?.['value'])) });
  });
  return cli;
};
const rows = () => acpCandidates({ prefix: 'p', cwd: process.cwd(), tools: [], dispatch: () => Promise.reject(new Error('unused')), toolOwner: () => 'turn-one-private-tool-owner-capability', acpBin: () => '/installed/agent' });
/** One line said on the row `id`, and how it ended. */
const say = async (id: string): Promise<StreamEvent | undefined> => {
  const row = rows().find((r) => r.id === id);
  if (row === undefined) throw new Error(`${id} is not listed`);
  const provider = row.open(), events: StreamEvent[] = [];
  for await (const e of provider.stream({ model: row.model, prefix: 'p', messages: [{ role: 'user', content: 'hi' }], tools: [], maxOutputTokens: 100, effort: 'none' })) events.push(e);
  await provider.close();
  return events.at(-1);
};
/** A machine with no other CLI: the refresh asks nobody, and no wait for an answer runs out. */
const unasked = (): Promise<never> => Promise.reject(new Error('not asked'));
const NO_CLIS: Probes = { pick: () => Promise.resolve(null), session: unasked, codex: unasked, messagesKey: unasked, responsesKey: unasked };
const ids = () => listCandidates(rows()).map((r) => r.id);

describe('the models of an agent chat', () => {
  it('are learned from the session your own chat opens, told, kept for the next daemon, and carried over a refresh of the sign-ins', async () => {
    const file = join(await tempDir(), 'models.json'), told = vi.fn();
    setCatalog(await loadCatalog(file));
    loginsBehind(() => Promise.resolve({}), told);
    expect(ids()).toEqual(['acp:cursor', 'acp:copilot']);
    const cli = agent();
    expect((await say('acp:cursor'))?.type).toBe('done');
    expect(cli.calls.map((c) => c.method)).not.toContain('session/set_config_option');
    const now = ['acp:cursor', 'acp:copilot', 'acp:cursor:fast-1', 'acp:cursor:deep:2'];
    expect(ids()).toEqual(now);
    agent();
    await say('acp:cursor');
    expect(told).toHaveBeenCalledTimes(1);
    await expect.poll(() => readFile(file, 'utf8').catch(() => '')).toContain('deep:2');
    setCatalog(await loadCatalog(file));
    setCatalog((await discoverAll(NOTHING_SIGNED_IN, NO_CLIS, catalog())).catalog);
    expect(ids()).toEqual(now);
  });

  it('put the chat on the one you chose before your line is said, and ask nothing where it stands there already', async () => {
    setCatalog({ at: '', families: { 'acp:cursor': ['fast-1', 'deep:2'] } });
    const cli = agent();
    expect((await say('acp:cursor:deep:2'))?.type).toBe('done');
    expect(cli.calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt']);
    expect(cli.calls[2]?.params).toEqual({ sessionId: 's1', configId: 'llm', value: 'deep:2' });
    const there = agent();
    expect((await say('acp:cursor:fast-1'))?.type).toBe('done');
    expect(there.calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
  });

  it.each([
    { name: 'is gone', o: { offers: options('fast-1', [{ value: 'fast-1' }]) }, says: 'does not offer deep:2 now' },
    { name: 'is not listed at all', o: { offers: {} }, says: 'does not offer deep:2 now' },
    { name: 'is not taken', o: { takes: 'fast-1' }, says: 'did not take deep:2 and stayed on fast-1' },
  ])('never answer on another model where the one you chose $name', async ({ o, says }) => {
    setCatalog({ at: '', families: { 'acp:cursor': ['fast-1', 'deep:2'] } });
    const cli = agent(o);
    expect(await say('acp:cursor:deep:2')).toMatchObject({ type: 'error', message: expect.stringContaining(says) as unknown });
    expect(cli.calls.map((c) => c.method)).not.toContain('session/prompt');
  });
});
