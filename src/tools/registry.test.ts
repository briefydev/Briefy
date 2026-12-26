import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { askPerson } from './ask_user.js';
import { toolCtx as ctx } from './fixture.js';
import { tools } from './index.js';
import { createRegistry } from './registry.js';
import { defineTool, toolOk, type ToolContext } from './types.js';
import { NO_CLIENT, UNASKED, WITHDRAWN } from '../harness/ask.js';
import { managed } from '../harness/front-session.js';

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
  // The chat's ledger and its guess at the next line were bookkeeping calls a turn made after its answer, often one
  // model request more (until 2026-12-13). The conversation is the CLI's own now, and a standing rule still goes through `remember`.
  it('gives a chat turn no bookkeeping tool', () => {
    const sent = managed(tools()).map((t) => t.name);
    expect(sent).toEqual(tools().list().map((t) => t.name));
    expect(sent.filter((name) => ['record_ledger', 'suggest_next'].includes(name))).toEqual([]);
    expect(sent).toContain('remember');
  });
  it('ships remember, recall, delegate and ask_user, and they round-trip through the store and bus', async () => {
    const c = ctx();
    const reg = tools();
    expect(reg.list().map((t) => t.name)).toEqual(['board', 'act', 'git', 'delegate', 'remember', 'recall', 'ask_user', 'read_file', 'search', 'list_files', 'edit_file', 'browser', 'github', 'device', 'shell']);
    // The browser tool in a process with no link says so, and refuses what is not a web page before it reaches one.
    expect(await reg.call('browser', { read: 'https://docs.example/' }, c)).toEqual({ ok: false, error: 'browser: no link in this process' });
    expect((await reg.call('remember', { text: 'node is 24' }, c)).ok).toBe(true);
    const found = await reg.call('recall', { query: 'node' }, c);
    expect(found.ok && Array.isArray(found.value) && found.value.length).toBe(1);
    // `delegate` files through the front's own door (`ctx.file`, fix 2) and answers with the door's ack.
    expect(await reg.call('delegate', { task: 'pin node' }, c)).toEqual({ ok: true, value: '→ implement #1: pin node' });
    expect(await reg.call('ask_user', { text: 'merge?', options: ['yes', 'no'] }, c)).toEqual({ ok: true, value: { answer: 'yes' } });
  });

  it('raises a question for a secret as a card that masks its answer', async () => {
    const ask = vi.fn<ToolContext['ask']>(() => Promise.resolve('hunter2'));
    expect(await askPerson('The password?', [], { ctx: { ...ctx(), ask }, secret: true })).toEqual({ ok: true, value: 'hunter2' });
    expect(ask).toHaveBeenCalledExactlyOnceWith('The password?', [], { kind: 'question', secret: true });
  });

  it('never gives what nobody answered as an answer', async () => {
    const c = ctx();
    const call = (over: Partial<ToolContext>) => tools().call('ask_user', { text: 'merge?', options: ['yes', 'no'] }, { ...c, ...over });
    const auto = await call({ tasks: { ...c.tasks, profile: () => 'full-auto' } });
    expect(JSON.stringify(auto)).toMatch(/^\{"ok":true,"value":\{"unanswered":"Briefy did not put this question to the user, so this is not their answer: Briefy is set to full-auto/u);
    for (const closed of [NO_CLIENT, WITHDRAWN, UNASKED]) {
      expect(JSON.stringify(await call({ ask: () => Promise.resolve(closed) })), closed).toMatch(/^\{"ok":true,"value":\{"unanswered":"the user has not answered: /u);
    }
  });

  it('asks a question of any number of choices: a key for each of the first eight, and the rest named to type', async () => {
    const asked: [string, readonly string[]][] = [];
    const c = { ...ctx(), ask: (text: string, options: readonly string[]) => { asked.push([text, options]); return Promise.resolve('c'); } };
    const choices = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
    for (const n of [5, 10]) expect(await tools().call('ask_user', { text: 'which?', options: choices.slice(0, n) }, c)).toEqual({ ok: true, value: { answer: 'c' } });
    expect(asked).toEqual([['which?', choices.slice(0, 5)], ['which?\n\n2 more with no key here, to type instead:\n- i\n- j', choices.slice(0, 8)]]);
  });
});
