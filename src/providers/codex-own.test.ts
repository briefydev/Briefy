// Codex's own harness behind Briefy's dial (task row 99), as codex 0.160 asks: every command with its own reading of it,
// and every file change after its item has started with its paths. A command made only of reads runs silently, every
// other call is put to the dial, and a file is shown and kept before its change is let through.
import { homedir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import { pngOf } from '../evals/png-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { scriptedNativeServer } from '../workers/native-fixture.js';
import type { AppServer, Notice } from './codex-app.js';
import { codexHarness } from './codex-own.js';
import { QUESTION_ASK } from './codex-tool-asks.js';
import { checkoutDoor, heardDoor } from './own-fixture.js';

const command = (actions: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({ threadId: 't', itemId: 'c', kind: 'command', command: '/bin/zsh -lc …', commandActions: actions, ...extra });
const notice = (method: string, item: Record<string, unknown>): Notice => ({ method, params: { threadId: 't', item } });
/** A server's tool call, and the approval the CLI asks for it (codex 0.166.0): the server and the arguments, not the call. */
const serverCall = (id: string, tool: string, args: unknown): Record<string, unknown> => ({ type: 'mcpToolCall', id, server: 'mine', tool, arguments: args, status: 'inProgress' });
const SERVER_ASK = 'mcpServer/elicitation/request';
/** The harness on a door that writes down what it is told, in a folder of its own. */
const harnessed = (): ReturnType<typeof codexHarness> & { readonly h: ReturnType<typeof heardDoor>['h'] } => {
  const { h, door } = heardDoor();
  return { h, ...codexHarness(door, '/r') };
};
const serverAsk = (args: unknown): Record<string, unknown> => ({ threadId: 't', turnId: 'u', serverName: 'mine', mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: args } });

describe('codexHarness', () => {
  // The owner, 2026-11-30 (D1/D2, de010170): a checkout edit is the dial's to decide on every route (`tools/own.ts
  // ownRefusal`), as `claude-own.test.ts` says; this dial allows everything, so the edits and the commands pass.
  it('puts checkout changes, commands and reads to the dial, which here allows everything', async () => {
    const { dir, door } = checkoutDoor();
    const { answer, observe } = codexHarness(door, dir);
    observe(notice('item/started', { type: 'fileChange', id: 'f1', changes: [{ path: join(dir, 'new.ts'), kind: { type: 'add' }, diff: '+made here' }], status: 'inProgress' }));
    expect(await answer('item/fileChange/requestApproval', { itemId: 'f1' })).toEqual({ decision: 'accept' });
    observe(notice('item/started', { type: 'fileChange', id: 'f2', changes: [{ path: join(dir, '..', 'plain.txt'), kind: { type: 'update', move_path: join(dir, 'moved.ts') } }], status: 'inProgress' }));
    expect(await answer('item/fileChange/requestApproval', { itemId: 'f2' })).toEqual({ decision: 'accept' });
    expect(await answer('item/commandExecution/requestApproval', command([{ type: 'unknown', command: 'git commit -am one' }]))).toEqual({ decision: 'accept' });
    expect(await answer('item/commandExecution/requestApproval', command([{ type: 'read', path: join(dir, 'a.ts'), command: 'cat a.ts' }]))).toEqual({ decision: 'accept' });
  });

  it('hands on the picture its model looked at, read from where the CLI says it is', async () => {
    const { dir, door, events } = checkoutDoor();
    const data = pngOf(6, 4, () => [0, 128, 255]).toString('base64');
    writeFileSync(join(dir, 'shot.png'), Buffer.from(data, 'base64'));
    const { observe } = codexHarness(door, dir);
    for (const method of ['item/started', 'item/completed']) observe(notice(method, { type: 'imageView', id: 'v1', path: join(dir, 'shot.png') }));
    await vi.waitFor(() => { expect(events.at(-1)).toMatchObject({ type: 'turn.picture', callId: 'v1', png: data }); });
    expect(events.flatMap((e) => (e.type === 'tool.called' ? [e.input] : e.type === 'tool.result' ? [e.output] : []))).toEqual([{ path: 'shot.png' }, '[image · 6×4]']);
    observe(notice('item/completed', { type: 'imageView', id: 'v2', path: join(dir, 'gone.png') }));
    await vi.waitFor(() => { expect(events.at(-1)).toMatchObject({ type: 'tool.result', callId: 'v2', output: 'a picture Briefy could not read' }); });
  });

  it('draws the picture Codex made, says where its file is, and says why there is none', async () => {
    const { dir, door, events } = checkoutDoor(), { observe } = codexHarness(door, dir);
    const data = pngOf(6, 4, () => [0, 128, 255]).toString('base64'), file = join(dir, 'made.png');
    writeFileSync(file, Buffer.from(data, 'base64'));
    const picture = (id: string, extra: Record<string, unknown>): Record<string, unknown> => ({ type: 'imageGeneration', id, revisedPrompt: null, result: '', ...extra });
    const ends = async (id: string, extra: Record<string, unknown>): Promise<unknown> => {
      observe(notice('item/started', picture(id, { status: 'in_progress' })));
      expect(events.at(-1)).toMatchObject({ type: 'tool.called', callId: id, name: 'picture' });
      observe(notice('item/completed', picture(id, extra)));
      return vi.waitFor(() => {
        const row = events.find((e) => e.type === 'tool.result' && e.callId === id);
        if (row?.type !== 'tool.result') throw new Error('no row yet');
        return row.output;
      });
    };
    expect(await ends('p1', { status: 'completed', savedPath: file })).toBe(`saved to ${file}\n[image · 6×4]`);
    await vi.waitFor(() => { expect(events.at(-1)).toMatchObject({ type: 'turn.picture', callId: 'p1', png: data }); });
    // With no file, the picture is the one its item carries.
    expect(await ends('p2', { status: 'completed', result: data })).toBe('Codex saved no file of it\n[image · 6×4]');
    expect(await ends('p3', { status: 'failed', failure: { type: 'usageLimitExceeded', limitId: 'images', resetsAt: null } })).toEqual({ error: 'no picture was made: the ChatGPT plan has none left for now' });
  });

  it('runs a command made only of reads silently, and puts any other to the dial', async () => {
    const { h, door } = heardDoor();
    const { answer, observe } = codexHarness(door, '/r'), ask = 'item/commandExecution/requestApproval';
    expect(await answer(ask, command([{ type: 'read', command: 'cat README.md', name: 'README.md', path: '/r/README.md' }, { type: 'listFiles', command: 'ls', path: null }]))).toEqual({ decision: 'accept' });
    const call = vi.fn<AppServer['call']>(() => Promise.resolve(ok({}))), server = scriptedNativeServer({ call });
    expect(await answer(ask, command([{ type: 'unknown', command: 'touch made.txt' }]), server)).toEqual({ decision: 'decline' });
    expect(call).toHaveBeenCalledOnce();
    expect(JSON.stringify(call.mock.calls)).toMatch(/^\[\["thread\/inject_items",\{"threadId":"t".+touch made\.txt.+ did not run: ./u);
    // Its row says why: the CLI's own notice of a refused command carries no words.
    observe(notice('item/completed', { type: 'commandExecution', id: 'c', command: 'touch made.txt', aggregatedOutput: null, exitCode: null, status: 'declined' }));
    expect(h.said).toEqual([expect.stringMatching(/^c ".+" true refused$/u)]);
    expect(h.permitted).toEqual([{ kind: 'read', path: '/r/README.md' }, { kind: 'read', path: '.' }, { kind: 'shell', command: 'touch made.txt' }]);
    // A request it does not know is refused by the process's own answer, never guessed at.
    expect(await answer('item/permissions/requestApproval', { threadId: 't' })).toBeNull();
  });

  it('puts a command to the dial, and shows it, with the folder it runs in where that is not the chat’s', async () => {
    const { h, answer, observe } = harnessed(), ask = 'item/commandExecution/requestApproval', made = [{ type: 'unknown', command: 'touch made.txt' }];
    for (const cwd of ['/r', '/other/my app']) {
      observe(notice('item/started', { type: 'commandExecution', id: 'c', command: '/bin/zsh -c …', commandActions: made, cwd, status: 'inProgress' }));
      await answer(ask, command(made, { cwd }));
    }
    const lines = ['touch made.txt', "cd '/other/my app' && touch made.txt"];
    expect(h.permitted).toEqual(lines.map((line) => ({ kind: 'shell', command: line })));
    expect(h.seen).toEqual(lines.map((line) => `c shell shell ${JSON.stringify({ command: line })}`));
  });

  it('names a folder reached by a link as the disk has it', async () => {
    const { h, door } = heardDoor(), at = realpathSync(await tempDir()), chat = join(at, 'chat'), away = join(at, 'away');
    for (const folder of [join(chat, 'src'), away]) mkdirSync(folder, { recursive: true });
    symlinkSync(away, join(chat, 'out'));
    symlinkSync(join(chat, 'src'), join(at, 'in'));
    symlinkSync(chat, join(at, 'opened'));
    const { answer } = codexHarness(door, join(at, 'opened'));
    for (const cwd of [join(chat, 'out'), join(at, 'in'), chat]) await answer('item/commandExecution/requestApproval', command([{ type: 'unknown', command: 'touch x' }], { cwd }));
    expect(h.permitted.map((call) => (call.kind === 'shell' ? call.command : call))).toEqual([`cd '${away}' && touch x`, `cd '${join(at, 'opened', 'src')}' && touch x`, 'touch x']);
  });

  it('puts what a command lists and searches to the dial by the folder it works in', async () => {
    const { h, answer } = harnessed(), look = [{ type: 'listFiles', command: 'ls', path: null }, { type: 'search', command: 'rg x sub', query: 'x', path: 'sub' }];
    const read = async (line: string, cwd: string): Promise<readonly unknown[]> => {
      await answer('item/commandExecution/requestApproval', command(look, { command: `/bin/zsh -c '${line}'`, cwd }));
      return h.permitted.splice(0).map((call) => (call.kind === 'read' ? call.path : call));
    };
    expect(await read('ls && rg x sub', '/r')).toEqual(['.', 'sub']);
    expect(await read('ls && rg x sub', '/other')).toEqual(['/other', '/other/sub']);
    expect(await read('cd in && ls && rg x sub', '/r')).toEqual(['.', 'sub', '/r/in', '/r/in/sub']);
  });

  it('reads the folders a listing or a search names from the command itself', async () => {
    const { h, answer } = harnessed(), listed = { type: 'listFiles', command: 'rg --files /other/keys/src', path: 'keys' };
    const searched = { type: 'search', command: "rg -g '!x/y' a/b ../notes/src '~/it/src'", query: 'a/b', path: 'notes' };
    await answer('item/commandExecution/requestApproval', command([listed, searched], { command: "/bin/zsh -c …", cwd: '/r' }));
    expect(h.permitted.map((call) => (call.kind === 'read' ? call.path : call))).toEqual(['keys', 'notes', '/other/keys/src', '/notes/src', join(homedir(), 'it', 'src')]);
  });

  it('takes a search’s text for a path only where the CLI names no path and the disk has it', async () => {
    const { h, answer } = harnessed(), dir = realpathSync(await tempDir());
    mkdirSync(join(dir, 'conf'));
    const search = (line: string, query: string, path: string | null) => ({ type: 'search', command: line, query, path });
    const looks = [search('rg conf/x', 'conf/x', null), search('rg a/b a/b', 'a/b', 'b'), search('rg --regexp=foo ./conf', './conf', null)];
    await answer('item/commandExecution/requestApproval', command(looks, { command: '/bin/zsh -c …', cwd: dir }));
    expect(h.permitted.map((call) => (call.kind === 'read' ? call.path : call))).toEqual([dir, join(dir, 'b'), join(dir, 'a', 'b'), join(dir, 'conf')]);
  });

  it('shows a file change from its start, puts each of its files to the dial, and says how it ended', async () => {
    const { h, answer, observe } = harnessed();
    const change = { type: 'fileChange', id: 'f1', changes: [{ path: '/r/README.md', kind: { type: 'update', move_path: null }, diff: '+hello' }], status: 'inProgress' };
    observe(notice('item/started', change));
    expect(await answer('item/fileChange/requestApproval', { threadId: 't', itemId: 'f1' })).toEqual({ decision: 'accept' });
    observe(notice('item/completed', { ...change, status: 'completed' }));
    expect(h.permitted).toEqual([{ kind: 'edit', path: '/r/README.md' }]);
    expect(h.seen).toEqual(['f1:0 edit edit {"path":"README.md"}']);
    // Its row says what the change put in and took out (task row 100), where it said the item's `completed`.
    expect(h.said).toEqual(['f1:0 {"added":1,"removed":0} false']);
    // An ask for a change whose start was never heard has no files to show the dial: it is declined, not guessed.
    expect(await answer('item/fileChange/requestApproval', { threadId: 't', itemId: 'f9' })).toEqual({ decision: 'decline' });
  });

  it('says which file a change deletes and where it moves one, and whether the moved one changes too', async () => {
    const { h, answer, observe } = harnessed();
    const moves = (from: string, to: string, diff: string): Record<string, unknown> => ({ path: from, kind: { type: 'update', move_path: to }, diff });
    observe(notice('item/started', { type: 'fileChange', id: 'f1', status: 'inProgress', changes: [
      { path: '/r/gone.ts', kind: { type: 'delete' }, diff: 'one' }, moves('/r/a.ts', '/r/b.ts', '\n\nMoved to: /r/b.ts'), moves('/r/c.ts', '/r/d.ts', '@@ -1 +1 @@\n-one\n+two'),
    ] }));
    expect(await answer('item/fileChange/requestApproval', { threadId: 't', itemId: 'f1' })).toEqual({ decision: 'accept' });
    const kept = { move: '/r/a.ts', to: '/r/b.ts' }, changed = { move: '/r/c.ts', to: '/r/d.ts', changed: true };
    expect(h.permitted).toEqual([
      { kind: 'edit', path: '/r/gone.ts', does: 'delete' }, { kind: 'edit', path: '/r/a.ts', does: kept }, { kind: 'edit', path: '/r/c.ts', does: changed },
      { kind: 'edit', path: '/r/b.ts', does: kept }, { kind: 'edit', path: '/r/d.ts', does: changed },
    ]);
  });

  it('puts a server’s call to the dial by its tool’s name, and draws only a call that asks', async () => {
    const { h, door } = heardDoor();
    const { answer, observe } = codexHarness({ ...door, permit: (call, signal, id) => (call.kind === 'other' && call.name === 'mcp__mine__read_note' ? Promise.resolve('denied by user: read_note') : door.permit(call, signal, id)) }, '/r');
    const note = serverCall('m1', 'make_note', { text: 'hi' }), secret = serverCall('m2', 'read_note', { path: '.env' }), ours = { ...serverCall('b1', 'board', {}), server: 'briefy_1' };
    for (const call of [note, secret, ours]) observe(notice('item/started', call));
    expect(await answer(SERVER_ASK, serverAsk({ text: 'hi' }))).toEqual({ action: 'accept', content: null, _meta: null });
    expect(await answer(SERVER_ASK, serverAsk({ path: '.env' }))).toEqual({ action: 'decline', content: null, _meta: null });
    observe(notice('item/completed', { ...note, status: 'completed', result: { content: [{ type: 'text', text: 'noted' }] } }));
    observe(notice('item/completed', { ...secret, status: 'failed', error: { message: 'user rejected MCP tool call' } }));
    observe(notice('item/completed', { ...ours, status: 'completed', result: { content: [] } }));
    expect(h.permitted).toEqual([{ kind: 'other', name: 'mcp__mine__make_note', input: { text: 'hi' } }]);
    expect(h.seen).toEqual(['m1 other mcp__mine__make_note {"text":"hi"}', 'm2 other mcp__mine__read_note {"path":".env"}']);
    expect(h.said).toEqual(['m1 [{"type":"text","text":"noted"}] false', 'm2 "denied by user: read_note" true']);
  });

  it('declines an approval no one started call answers to, and answers no other request of a server', async () => {
    const { h, answer, observe } = harnessed();
    for (const call of [serverCall('m1', 'make_note', {}), serverCall('m2', 'drop_note', {})]) observe(notice('item/started', call));
    const declined = { action: 'decline', content: null, _meta: null };
    expect(await answer(SERVER_ASK, serverAsk({}))).toEqual(declined);
    expect(await answer(SERVER_ASK, serverAsk({ text: 'never started' }))).toEqual(declined);
    expect(await answer(SERVER_ASK, { ...serverAsk({}), _meta: null })).toBeNull();
    expect([h.permitted, h.seen]).toEqual([[], []]);
  });

  it('puts Codex’s own questions on cards one at a time, and hands back the answers by their ids', async () => {
    const asked: unknown[] = [], replies = ['sqlite', 'a file of ours'];
    const { door } = heardDoor(), { answer } = codexHarness({ ...door, question: (words, options) => { asked.push([words, options]); return Promise.resolve(ok(replies[asked.length - 1] ?? '')); }, secret: (words) => { asked.push(words); return Promise.resolve(ok('hunter2')); } }, '/r');
    const options = [{ label: 'sqlite', description: 'one file' }, { label: 'postgres', description: '' }];
    const questions = [{ id: 'store', header: 'Store', question: 'Which store?', isOther: true, isSecret: false, options }, { id: 'where', header: '', question: 'Where?', isOther: true, isSecret: false, options }, { id: 'key', header: '', question: 'The password?', isOther: false, isSecret: true, options: null }];
    expect(await answer(QUESTION_ASK, { threadId: 't', turnId: 'u', itemId: 'q', questions })).toEqual({ answers: { store: { answers: ['sqlite'] }, where: { answers: ['a file of ours'] }, key: { answers: ['hunter2'] } } });
    expect(asked).toEqual([['Store: Which store?\nsqlite: one file', ['sqlite', 'postgres']], ['Where?\nsqlite: one file', ['sqlite', 'postgres']], 'The password?']);
  });

  it('gives no answer for the user where there is none or Codex takes only its choices, tells the thread why, and asks no more', async () => {
    const options = [{ label: 'yes', description: '' }], call = vi.fn<AppServer['call']>(() => Promise.resolve(ok({}))), server = scriptedNativeServer({ call });
    const questions = [{ id: 'a', header: '', question: 'Go?', isOther: false, isSecret: false, options }, { id: 'b', header: '', question: 'And then?', isOther: true, isSecret: false, options }];
    for (const [said, why] of [[ok('maybe'), 'maybe'], [err('the user has not answered'), 'the user has not answered']] as const) {
      const question = vi.fn(() => Promise.resolve(said)), { answer } = codexHarness({ ...heardDoor().door, question }, '/r');
      call.mockClear();
      expect(await answer(QUESTION_ASK, { threadId: 't', questions }, server)).toEqual({ answers: {} });
      expect(question).toHaveBeenCalledOnce();
      expect(JSON.stringify(call.mock.calls)).toContain(why);
    }
  });

  it('tells the thread that ran a failed command of the card that held it, and says nothing of any other', async () => {
    const { door } = heardDoor(), call = vi.fn<AppServer['call']>(() => Promise.resolve(ok({}))), server = scriptedNativeServer({ call });
    const { observe } = codexHarness({ ...door, waited: (id) => (id === 'free' ? null : 'Briefy asked the user about x.invalid:443.') }, '/r');
    const ended = (id: string, extra: Record<string, unknown>): void => { observe(notice('item/completed', { type: 'commandExecution', id, command: 'curl https://x.invalid', aggregatedOutput: '', status: 'completed', exitCode: 0, ...extra }), server); };
    ended('held', { status: 'failed', exitCode: 28 });
    ended('free', { status: 'failed', exitCode: 1 });
    ended('fine', {});
    observe(notice('item/started', { type: 'commandExecution', id: 'held', command: 'curl https://x.invalid', status: 'inProgress' }), server);
    await vi.waitFor(() => { expect(call).toHaveBeenCalled(); });
    expect(call.mock.calls).toEqual([['thread/inject_items', { threadId: 't', items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: '"curl https://x.invalid": Briefy asked the user about x.invalid:443.' }] }] }]]);
  });

  it('marks a command it shows as run in the sandbox only where its process is in one', () => {
    const { door } = heardDoor(), marks: unknown[] = [];
    const seen: typeof door.seen = (_id, call) => { marks.push(call.kind === 'shell' && call.jailed === true); };
    for (const jailed of [true, false]) codexHarness({ ...door, seen }, '/r', () => jailed).observe(notice('item/started', { type: 'commandExecution', id: 'c1', command: 'npm test', status: 'inProgress' }));
    expect(marks).toEqual([true, false]);
  });

  it('shows a command as the person typed it and a failed one as failed, a wait from its start, and a web search once it is done', () => {
    const { h, door } = heardDoor();
    const { observe } = codexHarness(door, '/r');
    const run = { type: 'commandExecution', id: 'c1', command: "/bin/zsh -lc 'npm test'", commandActions: [{ type: 'unknown', command: 'npm test' }], status: 'inProgress' };
    observe(notice('item/started', run));
    observe(notice('item/completed', { ...run, status: 'completed', exitCode: 1, aggregatedOutput: '1 failed' }));
    observe(notice('item/started', { type: 'sleep', id: 's1', durationMs: 2000 }));
    observe(notice('item/completed', { type: 'sleep', id: 's1', durationMs: 2000 }));
    observe(notice('item/started', { type: 'webSearch', id: 'w1', query: '' }));
    observe(notice('item/completed', { type: 'webSearch', id: 'w1', query: 'bun test runner' }));
    expect(h.seen).toEqual(['c1 shell shell {"command":"npm test"}', 's1 other wait {"seconds":2}', 'w1 other web {"query":"bun test runner"}']);
    expect(h.said).toEqual(['c1 "1 failed" true', 's1 "" false', 'w1 "bun test runner" false']);
  });
});
