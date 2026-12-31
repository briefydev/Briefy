// The door the model's own harness reaches Briefy through (task row 99): the dial decides each call, the chat pane
// shows it as one of Briefy's rows, and a file the chat changes is kept as it was, so `^Z` puts it back.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { lastUndo } from '../core/undo.js';
import { AS_YOU } from '../tools/as-you.js';
import { CHECKED } from '../providers/two-sessions.js';
import { watchedCtx } from '../tools/fixture.js';
import type { ToolContext } from '../tools/types.js';
import { askingPermits, type Permits } from './dispatch.js';
import { createOwnDoor, putBack } from './own-door.js';
import { factOf } from '../ui/fact.js';
import { CLI_OWN_WORK } from '../core/words.js';

/** A door on a fresh folder, every event it says kept, and a dial that says no to commands. */
const opened = (): ReturnType<typeof watchedCtx> & { readonly bus: EventBus; readonly door: ReturnType<typeof createOwnDoor>; readonly decided: string[] } => {
  const watched = watchedCtx('own-door');
  const decided: string[] = [];
  const permits: Permits = (tool, input) => {
    decided.push(`${tool.name}:${tool.permission}:${JSON.stringify(input)}`);
    return Promise.resolve(tool.name === 'shell' ? { refused: 'denied by user: shell' } : 'allow');
  };
  return { ...watched, bus: watched.ctx.bus, door: createOwnDoor({ permits, context: () => watched.ctx }), decided };
};

const of = <T extends Stamped['type']>(events: readonly Stamped[], type: T): Extract<Stamped, { type: T }>[] => events.filter((e): e is Extract<Stamped, { type: T }> => e.type === type);

describe('createOwnDoor', () => {
  it('takes a call of the session whose turn it is not as nobody’s', async () => {
    const { ctx } = watchedCtx('own-door'), whose: unknown[] = [];
    let mine = true;
    const turn = { ...ctx, turnLine: 'go on' };
    const door = createOwnDoor({ permits: (_tool, _input, on) => { whose.push([on.turnKind, on.turnLine, on.turnFrom]); return Promise.resolve('allow'); }, context: () => turn }).apart?.(() => mine, 'sandbox');
    const call = { kind: 'edit', path: 'a.ts' } as const;
    await door?.permit(call);
    mine = false;
    await door?.permit(call);
    expect(whose).toEqual([['chat', 'go on', undefined], ['event', '', 'work an earlier line left running']]);
  });

  it('says a turn is typed for a line of the person’s at this machine, while that line stands', () => {
    const { ctx } = watchedCtx('own-door');
    const typed = (turn: Partial<ToolContext>) => createOwnDoor({ permits: askingPermits, context: () => ({ ...ctx, turnLine: 'go on', ...turn }) }).typed?.();
    expect([typed({}), typed({ turnDoor: 'remote' }), typed({ turnFrom: 'a script' }), typed({ turnKind: 'event' }), typed({ turnLine: '' })]).toEqual([true, false, false, false, false]);
  });

  it('raises a card of the person’s own session as one for this machine, while its turn runs and after it, and no other’s', async () => {
    const { ctx } = watchedCtx('own-door'), here: unknown[] = [];
    const turn: ToolContext = { ...ctx, ask: (_text, _options, extra) => { here.push(extra?.here); return Promise.resolve('n'); } };
    for (const [launch, mine] of [['yours', true], ['yours', false], ['sandbox', true]] as const)
      await createOwnDoor({ permits: askingPermits, context: () => turn }).apart?.(() => mine, launch).permit({ kind: 'other', name: 'new', input: {} }, undefined, 'u1', { reason: 'why', person: true });
    expect(here).toEqual([true, true, undefined]);
  });

  it('puts each call to the dial as the tool it is, and hands back a refusal in its own words', async () => {
    const { door, decided } = opened();
    expect(await door.permit({ kind: 'shell', command: 'touch made.txt' })).toBe('denied by user: shell');
    expect(await door.permit({ kind: 'edit', path: 'README.md' })).toBeNull();
    expect(decided).toEqual(['shell:read:{"command":"touch made.txt"}', 'edit:write:{"path":"README.md"}']);
  });

  it('keeps an “always” for a tool server’s call to that tool in either session, and asks for a call made after the turn', async () => {
    const { ctx } = watchedCtx('own-door'), cards: string[] = [];
    let mine = true, answer = 'always';
    const turn: ToolContext = { ...ctx, tasks: { ...ctx.tasks, profile: () => 'full-auto' }, turnLine: 'go on', ask: (text) => { cards.push(text); return Promise.resolve(answer); } };
    const whole = createOwnDoor({ permits: askingPermits, context: () => turn });
    const [yours, others] = (['yours', 'sandbox'] as const).map((launch) => whole.apart?.(() => mine, launch));
    const asks = async (door: typeof yours, name: string): Promise<number> => { cards.length = 0; await door?.permit({ kind: 'other', name, input: {} }); return cards.length; };
    mine = false;
    expect([await asks(yours, 'mcp__db__late'), await asks(others, 'mcp__db__late_too')]).toEqual([1, 1]);
    [mine, answer] = [true, 'n'];
    expect([await asks(yours, 'mcp__db__query'), await asks(others, 'mcp__db__query'), await asks(others, 'mcp__db__drop')]).toEqual([1, 1, 1]);
    answer = 'always';
    // The same tool of the user's own servers and of a folder's go by one name: what holds for one holds for the other.
    expect([await asks(yours, 'mcp__db__query'), await asks(others, 'mcp__db__query'), await asks(others, 'mcp__db__drop')]).toEqual([1, 0, 1]);
  });

  it('asks the person again for a call the harness’s own check hands them, past an “always” and the dial', async () => {
    const { ctx, door, decided } = opened();
    const call = { kind: 'other', name: 'mcp__docs__create', input: {} } as const;
    const now = Date.now(), cards: (readonly string[])[] = [];
    ctx.store.grant({ repo: ctx.repo, tool: 'other', target: call.name, createdAt: now, expiresAt: now + 60_000, source: 'chat' });
    Object.assign(ctx, { ask: (_text: string, options: readonly string[]) => { cards.push(options); return Promise.resolve('n'); } });
    expect(await door.permit(call, undefined, 'u1', { reason: 'why', person: true })).toBe('denied by user: other');
    expect([cards, decided]).toEqual([[['y', 'n']], []]);
  });

  // The Cursor and Copilot chats, and a Codex chat on your own login, run no command in the sandbox and said nothing.
  it('says once that the chat’s commands run as the person, before the first one’s row, and again after a chat in the sandbox', () => {
    const { events, door } = opened();
    const run = (id: string, jailed = false): void => { door.seen(id, { kind: 'shell', command: 'npm test', ...(jailed ? { jailed: true } : {}) }, { name: 'shell', input: { command: 'npm test' } }); };
    door.seen('r1', { kind: 'read', path: 'README.md' }, { name: 'read_file', input: { path: 'README.md' } });
    for (const id of ['a', 'b']) run(id);
    run('c', true);
    run('d');
    const rows = events.flatMap((e) => (e.type === 'tool.called' ? [e.callId] : e.type === 'turn.unmodeled' ? [e.kind] : []));
    expect(rows).toEqual(['r1', AS_YOU.kind, 'a', 'b', 'c', AS_YOU.kind, 'd']);
  });

  it('says once that what the person types runs as them, with the CLI’s own check deciding it', () => {
    const { door, events } = opened();
    for (const id of ['a', 'b']) door.seen(id, { kind: 'shell', command: 'npm test', asYou: true }, { name: 'shell', input: { command: 'npm test' } });
    expect(of(events, 'turn.unmodeled').map((e) => e.text)).toEqual([CHECKED.text]);
  });

  /** A door whose calls are the line's, or a command's of the CLI's own while `own` names one. */
  const owning = (): ReturnType<typeof opened> & { readonly own: (id?: string) => void; readonly edit: (id: string, path: string, text: string) => void; readonly undo: () => readonly [string, unknown] } => {
    const watched = watchedCtx('own-door');
    const line: ToolContext = { ...watched.ctx, run: 'r1' };
    let now = line;
    const door = createOwnDoor({ permits: () => Promise.resolve('allow'), context: () => now });
    const edit = (id: string, path: string, text: string): void => {
      door.seen(id, { kind: 'edit', path }, { name: 'edit', input: { path } });
      writeFileSync(path, text);
      door.said(id, 'done', false);
    };
    const undo = (): readonly [string, unknown] => {
      const back = lastUndo(watched.events);
      return back.kind === 'call' ? [back.says, putBack(back.params, watched.ctx.bus)] : [back.says, null];
    };
    return { ...watched, bus: watched.ctx.bus, door, decided: [], own: (id) => { now = { ...line, ownCommand: id }; }, edit, undo };
  };

  it('keeps what a command of the CLI’s own changes after a line apart from it: one ^Z each, newest first', () => {
    const { dir, own, edit, undo } = owning(), a = join(dir, 'a.md'), b = join(dir, 'b.md');
    writeFileSync(a, 'one\n');
    edit('l1', a, 'two\n');
    own('cmd-1');
    edit('o1', a, 'three\n');
    edit('o2', b, 'made\n');
    const [says] = undo();
    expect([says.includes(CLI_OWN_WORK), readFileSync(a, 'utf8'), existsSync(b)]).toEqual([true, 'two\n', false]);
    expect(undo()[0]).toBe('put a.md back as it was before the chat changed it');
    expect(readFileSync(a, 'utf8')).toBe('one\n');
  });

  it('takes back a file both changed newest first, when the command’s work comes before the waiting line’s', () => {
    const { dir, own, edit, undo } = owning(), c = join(dir, 'c.md');
    writeFileSync(c, 'x\n');
    own('cmd-2');
    edit('o1', c, 'y\n');
    own();
    edit('l1', c, 'z\n');
    expect([undo()[0], readFileSync(c, 'utf8')]).toEqual(['put c.md back as it was before the chat changed it', 'y\n']);
    expect([undo()[0], readFileSync(c, 'utf8')]).toEqual([`put c.md back as it was before ${CLI_OWN_WORK} changed it`, 'x\n']);
  });

  it('keeps an open call of the command’s while a call of the line comes and goes between', () => {
    const { dir, events, door, own, edit } = owning(), d = join(dir, 'd.md'), e = join(dir, 'e.md');
    writeFileSync(d, 'd\n');
    own('cmd-3');
    door.seen('o1', { kind: 'edit', path: d }, { name: 'edit', input: { path: d } });
    own();
    edit('l1', e, 'e\n');
    own('cmd-3');
    door.said('o1', 'done', false);
    expect(of(events, 'chat.edited').map((x) => [x.path, x.cliOwn])).toEqual([[e, undefined], [d, true]]);
  });

  it('shows a call and its answer as Briefy rows, keeps an edited file as the turn found it, and ^Z puts it back', () => {
    const { dir, events, bus, door } = opened();
    const file = join(dir, 'README.md');
    writeFileSync(file, 'one\n');
    door.seen('u1', { kind: 'edit', path: file }, { name: 'edit', input: { path: file } });
    writeFileSync(file, 'two\n');
    door.said('u1', 'done', false);
    // A second change in the same turn keeps nothing more: ^Z goes back to before the turn's first.
    door.seen('u2', { kind: 'edit', path: file }, { name: 'edit', input: { path: file } });
    writeFileSync(file, 'three\n');
    door.said('u2', 'done', false);
    expect(of(events, 'tool.called').map((e) => [e.callId, e.name])).toEqual([['u1', 'edit'], ['u2', 'edit']]);
    expect(of(events, 'tool.result').map((e) => [e.callId, e.output])).toEqual([['u1', 'done'], ['u2', 'done']]);
    const [edited, ...more] = of(events, 'chat.edited');
    expect(more).toEqual([]);
    expect(edited?.path).toBe(file);
    expect(readFileSync(edited?.kept ?? '', 'utf8')).toBe('one\n');
    const undo = lastUndo(events);
    expect(undo).toMatchObject({ kind: 'call', method: 'chat.unedit', says: 'put README.md back as it was before the chat changed it' });
    expect(undo.kind === 'call' ? undo.confirm : '').toBe('Put README.md back as it was before the chat changed it? Anything changed in it since is lost too.');
    expect(putBack(undo.kind === 'call' ? undo.params : {}, bus)).toEqual({ ok: true, value: file });
    expect(readFileSync(file, 'utf8')).toBe('one\n');
    expect(existsSync(edited?.kept ?? '')).toBe(false);
    // Spent: the next ^Z reaches the change before it, here none.
    expect(lastUndo(events)).toEqual({ kind: 'none', says: 'nothing to undo' });
  });

  // The 17-job matrix, 2026-11-30: a notes file the chat wrote was measured to the model alone; its row said `+54`.
  it('carries an edit’s measured line on its answer, its row and its record: one made line a file', async () => {
    const { dir, events, door } = opened();
    const notes = join(dir, 'notes.md');
    door.seen('u1', { kind: 'edit', path: notes }, { name: 'edit', input: { path: notes } });
    writeFileSync(notes, '# Notes\n\nthree more words\n');
    expect(await door.measured?.('u1')).toBe('made notes.md · 5 words');
    door.said('u1', { added: 3, removed: 0 }, false);
    const [result] = of(events, 'tool.result');
    expect(result?.output).toEqual({ added: 3, removed: 0, made: 'made notes.md · 5 words' });
    expect(factOf(result?.output).split(' · ').filter((w) => w.startsWith('made '))).toHaveLength(1);
    expect(factOf(result?.output)).toBe('+3 · made notes.md · 5 words');
  });

  it('removes a file the chat made, and keeps nothing for an edit that failed', () => {
    const { dir, events, bus, door } = opened();
    const made = join(dir, 'notes.md');
    door.seen('u1', { kind: 'edit', path: made }, { name: 'edit', input: { path: made } });
    writeFileSync(made, 'new\n');
    door.said('u1', 'done', false);
    const failed = join(dir, 'kept.md');
    writeFileSync(failed, 'as it was\n');
    door.seen('u2', { kind: 'edit', path: failed }, { name: 'edit', input: { path: failed } });
    door.said('u2', 'old_string not found', true);
    expect(of(events, 'chat.edited').map((e) => [e.path, e.kept])).toEqual([[made, null]]);
    expect(of(events, 'tool.result').at(-1)?.output).toEqual({ error: 'old_string not found' });
    // …and one that never ran is marked, as the dispatcher marks its own.
    door.seen('u3', { kind: 'shell', command: 'npm test; git push' }, { name: 'shell', input: { command: 'npm test; git push' } });
    door.said('u3', 'denied by user: shell', true, true);
    expect(of(events, 'tool.result').at(-1)?.output).toEqual({ error: 'denied by user: shell', refused: true });
    const undo = lastUndo(events);
    expect(undo).toMatchObject({ method: 'chat.unedit', says: 'remove notes.md, which the chat made' });
    putBack(undo.kind === 'call' ? undo.params : {}, bus);
    expect(existsSync(made)).toBe(false);
  });

  // Walk 8, 2026-12-08: one line changed eight files, and taking it back took eight ^Z and eight cards.
  it('puts a turn’s files back in one ^Z, removes the one it made, and leaves only what could not go for the next', () => {
    const watched = watchedCtx('own-door-turn');
    const door = createOwnDoor({ permits: () => Promise.resolve('allow'), context: () => ({ ...watched.ctx, run: 'r1' }) });
    const { dir, events } = watched;
    const [a, b, made] = [join(dir, 'a.md'), join(dir, 'b.md'), join(dir, 'new.md')];
    writeFileSync(a, 'a one\n');
    writeFileSync(b, 'b one\n');
    for (const [id, file] of [['u1', a], ['u2', b], ['u3', made]] as const) {
      door.seen(id, { kind: 'edit', path: file }, { name: 'edit', input: { path: file } });
      writeFileSync(file, 'changed\n');
      door.said(id, 'done', false);
    }
    expect(of(events, 'chat.edited').map((e) => [e.run, e.turnId])).toEqual([['r1', 't1'], ['r1', 't1'], ['r1', 't1']]);
    const undo = lastUndo(events);
    expect(undo.kind === 'call' ? undo.confirm : '').toBe("Take back the chat's changes to 3 files: 2 go back as they were and 1 it made is removed (a.md, b.md, new.md)? Anything changed in them since is lost too.");
    // The copy of b.md is lost: the other two still go, and it is named with why.
    rmSync(of(events, 'chat.edited').find((e) => e.path === b)?.kept ?? '');
    expect(putBack(undo.kind === 'call' ? undo.params : {}, watched.ctx.bus)).toEqual({ ok: false, error: `2 of 3 files went back; not put back: the copy of ${b} is gone, so it cannot be put back` });
    expect([readFileSync(a, 'utf8'), readFileSync(b, 'utf8'), existsSync(made)]).toEqual(['a one\n', 'changed\n', false]);
    expect(lastUndo(events)).toMatchObject({ params: { path: b }, says: 'put b.md back as it was before the chat changed it' });
  });

  it('forgets a call of an earlier turn that never heard its answer', () => {
    const watched = watchedCtx('own-door-turns');
    let turnId = 't1';
    const door = createOwnDoor({ permits: () => Promise.resolve('allow'), context: () => ({ ...watched.ctx, turnId }) });
    door.seen('u1', { kind: 'shell', command: 'sleep 9' }, { name: 'shell', input: { command: 'sleep 9' } });
    turnId = 't2';
    door.seen('u2', { kind: 'read', path: 'a.md' }, { name: 'read_file', input: { path: 'a.md' } });
    door.said('u1', 'late', false);
    door.said('u2', 'read', false);
    expect(watched.events.flatMap((e) => (e.type === 'tool.result' ? [e.callId] : []))).toEqual(['u2']);
  });

  it('never copies from anywhere but its own store', () => {
    const r = putBack({ path: '/tmp/x', id: 'a', kept: '/etc/passwd' }, createBus());
    expect(r).toEqual({ ok: false, error: 'that copy is not one Briefy kept' });
  });
});
