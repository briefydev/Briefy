import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { toolCtx as ctx } from './fixture.js';
import { tools } from './index.js';
import { createRegistry, recordedTurn } from './registry.js';
import { REPLY_FIRST } from './turn-records.js';
import { defineTool, toolOk } from './types.js';
import { recordedHarness } from '../harness/fixture.js';
import { createLedger, ledgerOf } from '../harness/ledger.js';
import { LEDGER, LEDGER_CONTEXT_CHARS } from '../harness/ledger-read.js';
import { AFTER_RECORDING, TURN_RECORDING } from '../harness/prefix-segments.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { ok } from '../core/result.js';

describe('registry', () => {
  it('validates input with the zod schema and exposes a JSON schema', async () => {
    const echo = defineTool({
      name: 'echo',
      description: 'echo',
      schema: z.object({ text: z.string() }),
      permission: 'read',
      cost: 'free',
      handler: (input) => Promise.resolve(toolOk(input.text)),
    });
    const reg = createRegistry([echo]);
    expect(reg.get('echo')?.inputSchema['type']).toBe('object');
    expect(await reg.call('echo', { text: 'hi' }, ctx())).toEqual({ ok: true, value: 'hi' });
    expect((await reg.call('echo', { text: 1 }, ctx())).ok).toBe(false);
    expect((await reg.call('nope', {}, ctx())).ok).toBe(false);
  });
  it('rejects duplicate names', () => {
    const t = defineTool({ name: 'a', description: 'a', schema: z.object({}), permission: 'read', cost: 'free', handler: () => Promise.resolve(toolOk(null)) });
    expect(() => createRegistry([t, t])).toThrow('duplicate');
  });
  it.each([25, 60, 80, 280])('shares the ledger quote budget without losing eligible IDs or their order (%i chat commitments)', async (promiseCount) => {
    const h = recordedHarness();
    const reg = tools();
    const door = vi.fn(() => Promise.resolve(ok('{}')));
    const ledger = createLedger({ ...h, folder: '', door });
    const base = ctx('', h);
    const seed = (kind: 'fact' | 'commitment', words: string): number => {
      const e = h.bus.emit({ type: 'ledger.noted', kind, words, about: '', turn: 0, from: 'chat', ref: '' });
      if (e === null) throw new Error('could not seed the ledger');
      return e.seq;
    };
    const kept: number[] = [];
    const promises: number[] = [];
    const signal = new AbortController().signal;
    const run = (turnId: string, input: string, said: string, record: (content: string, c: ReturnType<typeof ctx>) => Promise<void>) =>
      recordedTurn({ ...base, registry: reg, enabled: true, tooled: true }, { turnId, kind: 'chat', input, signal }, async (t) => {
        h.bus.emit({ type: 'turn.started', turnId, kind: 'chat', input });
        h.bus.emit({ type: 'turn.delta', turnId, text: said });
        await record(t.content ?? '', { ...base, turnId, signal, tasks: { ...base.tasks, ownCalls: () => true } });
        h.bus.emit({ type: 'turn.done', turnId, usage: EMPTY_USAGE, ttftMs: 0, totalMs: 0 });
        return ok({ text: said, finish: 'stop', usage: EMPTY_USAGE, messages: [], ttftMs: 0, totalMs: 0 });
      });
    const idsIn = (content: string): number[] => [...content.matchAll(/^#(\d+) /gmu)].map((m) => Number(m[1]));
    const idFor = (content: string, kind: 'decision' | 'fact'): number => {
      const row = [...content.matchAll(/^#(\d+) (decision|fact|commitment):/gmu)].findLast((m) => m[2] === kind);
      if (row === undefined) throw new Error(`ledger context did not expose a ${kind}`);
      return Number(row[1]);
    };
    const checkQuotes = (content: string): void => {
      // The open items stand before the owner's line, which is the last thing the model reads.
      const context = content.slice(content.indexOf('Open items:'), content.lastIndexOf('\n\n'));
      if (promiseCount <= 60) {
        expect(context.length).toBeLessThanOrEqual(LEDGER_CONTEXT_CHARS);
        expect(context).toMatch(/^#\d+ commitment: promise 0 x+…$/mu);
        for (const quote of context.matchAll(/^#\d+ commitment: (promise .*)$/gmu)) {
          expect(quote[1]?.length).toBeGreaterThanOrEqual(41);
          expect(quote[1]?.length).toBeLessThanOrEqual(LEDGER.itemChars + 1);
        }
      } else {
        expect(context).toMatch(/^Open items:(?:\n#\d+ (?:decision|fact|commitment):)+$/u);
        if (promiseCount === 280) expect(context.length).toBeGreaterThan(LEDGER_CONTEXT_CHARS);
      }
    };
    await run('empty', 'hello', 'Hi.', (content) => {
      expect(content).toBe(`${TURN_RECORDING}\n\nhello`);
      return Promise.resolve();
    });
    for (let n = 0; n <= LEDGER.openShown; n += 1) kept.push(seed('fact', `old fact ${String(n)}`));
    for (let n = 0; n < promiseCount; n += 1) promises.push(seed('commitment', `promise ${String(n)} ${'x'.repeat(LEDGER.itemChars)}`));
    await run('first', 'use sqlite; my laptop has 8 GB', 'I will add a retry', async (content, c) => {
      // Seen live, 2026-11-29: with the ledger after the line, a short question was answered with bookkeeping alone.
      expect(content.endsWith('\n\nuse sqlite; my laptop has 8 GB')).toBe(true);
      const visible = idsIn(content);
      expect(visible).toEqual([...kept.slice(1), ...promises]);
      checkQuotes(content);
      expect(await reg.call('record_ledger', {
        decisions: [{ words: 'use sqlite' }], facts: [{ words: 'my laptop has 8 GB' }], commitments: [{ words: 'I will add a retry' }],
      }, c)).toEqual({ ok: true, value: `Ledger items kept for when this turn ends. ${AFTER_RECORDING}` });
    });
    const added = ledgerOf(h.store, '').slice(-3);
    const decision = added[0]?.id ?? 0, fact = added[1]?.id ?? 0, promise = added[2]?.id ?? 0;
    await run('next', 'use postgres; the retry is done; drop the laptop fact', 'Done.', async (content, c) => {
      expect(idsIn(content)).toEqual([...kept.slice(3), ...promises, decision, fact, promise]);
      checkQuotes(content);
      if (promiseCount <= 60) {
        expect(content).toContain(`#${String(decision)} decision: use sqlite`);
        expect(content).toContain(`#${String(fact)} fact: my laptop has 8 GB`);
        expect(content).toContain(`#${String(promise)} commitment: I will add a retry`);
        for (const [n, id] of promises.entries()) expect(content).toContain(`#${String(id)} commitment: promise ${String(n)} `);
      }
      const commitments = [...content.matchAll(/^#(\d+) commitment:/gmu)].map((m) => Number(m[1]));
      expect(commitments).toHaveLength(promiseCount + 1);
      expect(await reg.call('record_ledger', {
        decisions: [{ words: 'use postgres', replaces: idFor(content, 'decision') }],
        done: commitments, dropped: [idFor(content, 'fact')],
      }, c)).toEqual({ ok: true, value: `Ledger items kept for when this turn ends. ${AFTER_RECORDING}` });
    });
    await run('last', 'thanks', 'You’re welcome.', (content) => {
      const current = ledgerOf(h.store, '');
      expect(idsIn(content)).toEqual([...kept.slice(2), current.at(-1)?.id]);
      expect(current.find((i) => i.id === promises[0])?.status).toBe('done');
      expect(current.slice(-4).map((i) => [i.words, i.status])).toEqual([
        ['use sqlite', 'superseded'], ['my laptop has 8 GB', 'dropped'], ['I will add a retry', 'done'], ['use postgres', 'open'],
      ]);
      return Promise.resolve();
    });
    // The hard questions, 2026-11-29: the chat recorded before a word of its reply was shown, was told "Your answer is
    // already on the owner's screen", and then wrote only "The plan is above". Matrix run 7 (2026-12-03): refusing that
    // call cost a second one on 6 of 17 jobs. A call before the reply is kept, and told the truth: write the reply now.
    await run('unsaid', 'limit invoices to 100 a minute', '', async (_content, c) => {
      expect(await reg.call('record_ledger', { decisions: [{ words: 'limit invoices to 100 a minute' }] }, c)).toEqual({ ok: true, value: `Ledger items kept for when this turn ends. ${REPLY_FIRST}` });
      // Past the gate now: refused only by its own state (no suggester in this chat), never for coming first.
      expect(await reg.call('suggest_next', { line: 'go ahead', sure: 90 }, c)).toEqual({ ok: false, error: 'suggestions are not available in this chat' });
      h.bus.emit({ type: 'turn.delta', turnId: 'unsaid', text: 'Reuse the window in src/limits.' });
      expect(await reg.call('record_ledger', { decisions: [{ words: 'limit invoices to 100 a minute' }] }, c)).toEqual({ ok: true, value: `Ledger items are already kept for this turn; these were not added. ${AFTER_RECORDING}` });
    });
    // The owner's walk, 2026-12-04: a progress line, more work, then a recording call — told "already on the screen", the
    // turn ended with no closing word. Words before the last piece of work are not the reply to it.
    await run('worked', 'add weather stats', '', async (_content, c) => {
      h.bus.emit({ type: 'turn.delta', turnId: 'worked', text: 'Tests pass. I am now fixing one thing I spotted.' });
      h.bus.emit({ type: 'tool.called', turnId: 'worked', callId: 'e1', name: 'edit', input: { path: 'a.js' } });
      expect(await reg.call('record_ledger', { decisions: [{ words: 'add weather stats' }] }, c)).toEqual({ ok: true, value: `Ledger items kept for when this turn ends. ${REPLY_FIRST}` });
    });
    expect(door).toHaveBeenCalledTimes(0);
    ledger.stop(); h.store.close();
  });
  it('ships remember, recall, delegate and ask_user, and they round-trip through the store and bus', async () => {
    const c = ctx();
    const reg = tools();
    expect(reg.list().map((t) => t.name)).toEqual(['board', 'act', 'git', 'delegate', 'remember', 'recall', 'ask_user', 'read_file', 'search', 'list_files', 'edit_file', 'browser', 'github', 'device', 'shell', 'suggest_next', 'record_ledger']);
    expect(reg.list().filter((t) => t.recordOnly).map((t) => t.name)).toEqual(['suggest_next', 'record_ledger']);
    // The browser tool in a process with no link says so, and refuses what is not a web page before it reaches one.
    expect(await reg.call('browser', { read: 'https://docs.example/' }, c)).toEqual({ ok: false, error: 'browser: no link in this process' });
    expect((await reg.call('remember', { text: 'node is 24' }, c)).ok).toBe(true);
    const found = await reg.call('recall', { query: 'node' }, c);
    expect(found.ok && Array.isArray(found.value) && found.value.length).toBe(1);
    // `delegate` files through the front's own door (`ctx.file`, fix 2) and answers with the door's ack.
    expect(await reg.call('delegate', { task: 'pin node' }, c)).toEqual({ ok: true, value: '→ implement #1: pin node' });
    expect(await reg.call('ask_user', { text: 'merge?', options: ['yes', 'no'] }, c)).toEqual({ ok: true, value: { answer: 'yes' } });
    for (const name of ['suggest_next', 'record_ledger']) {
      expect((await reg.call(name, name === 'suggest_next' ? { line: 'go ahead', sure: 80 } : {}, c))).toEqual({ ok: false, error: `${name} is not enabled for this turn` });
      expect((await reg.call(name, name === 'suggest_next' ? { line: 'go ahead', sure: 101 } : { facts: 'not quotes' }, c)).ok).toBe(false);
    }
  });
});
