// Front-door E1: an action waits only for earlier actions on what it holds — its task, and the owner's checkout — never
// for the chat's turn (`turn-queue.test.ts`) and never for an action on something else.
import { describe, expect, it } from 'vitest';
import { createActions, holds, isAction, lineFrom, byMachine } from './front-actions.js';
import { GONE } from './front-lane.js';
import { createBus } from '../core/events.js';
import { ok, type Result } from '../core/result.js';

/** An action's turn held until its case lets it go, saying when it started. */
const gate = (log: string[], name: string): { readonly turn: () => Promise<Result<{ readonly text: string }, string>>; readonly go: () => void } => {
  let go = (): void => undefined;
  const open = new Promise<void>((resolve) => { go = resolve; });
  return {
    turn: async () => {
      log.push(`${name} started`);
      await open;
      log.push(`${name} ended`);
      return ok({ text: name });
    },
    go: () => { go(); },
  };
};

describe('what an action holds', () => {
  it('holds its task, and the checkout unless the command never writes there', () => {
    expect(holds('command', '/merge 5')).toEqual(['checkout', 'task:5']);
    expect(holds('command', '/resume #5 with the log')).toEqual(['task:5']);
    expect(holds('command', '/tell 7 look at the red line')).toEqual(['task:7']);
    expect(holds('command', '/recheck g12')).toEqual(['task:g12']);
    expect(holds('command', '/status')).toEqual([]);
    // A command missing from the list waits behind a merge; it never races one.
    expect(holds('command', '/publish')).toEqual(['checkout']);
    // A filing never waits behind a merge: its one checkout write takes the checkout's own turn (`checks.ts`) — nor behind
    // another filing's setup (E171): its row keeps its place where it is written (`delegated.ts`).
    expect(holds('task', 'add a readme')).toEqual([]);
    expect(holds('memory', 'remember that tables beat prose')).toEqual([]);
  });

  it('takes every line no model answers, but a shell line and a command that changes the chat', () => {
    expect(isAction('command', '/merge 5', null)).toBe(true);
    expect(isAction('task', 'add a readme', null)).toBe(true);
    expect(isAction('chat', 'yes', 'a card waits')).toBe(true);
    expect(isAction('chat', 'why is the build red', null)).toBe(false);
    // Answered at once, even while a chat turn waits on a card.
    expect(isAction('command', '/model', null)).toBe(true);
    expect(isAction('command', '/role worker gpt-x', null)).toBe(true);
    expect(isAction('command', '/role front', null)).toBe(true);
    expect(holds('command', '/role worker gpt-x')).toEqual([]);
    expect(isAction('command', '/use gpt-x', null)).toBe(false);
    expect(isAction('command', '/role front gpt-x', null)).toBe(false);
    expect(isAction('command', '!ls', null)).toBe(false);
  });
});

describe('who sent a line (E2)', () => {
  it('names every door but the person\'s own composer', () => {
    expect(lineFrom({ via: 'say' }, undefined)).toEqual({ from: 'briefy say' });
    expect(lineFrom({ via: 'mcp' }, 'here')).toEqual({ from: 'an agent' });
    expect(lineFrom({ door: 'remote', via: 'say' }, 'here')).toEqual({ from: 'your phone' });
    expect(lineFrom({ door: 'here' }, 'window')).toEqual({});
    expect(lineFrom({}, 'here')).toEqual({ here: true });
  });

  it('takes a line from no window of Briefy’s for a program’s, whatever the line says of its door', () => {
    for (const who of ['program', 'child', undefined] as const) expect(lineFrom({ door: 'here' }, who)).toEqual({ from: 'a program' });
    expect([byMachine('a program'), byMachine('your phone'), byMachine(undefined)]).toEqual([true, false, false]);
  });
});

describe('actions', () => {
  it('keeps one task\'s order and lets another task\'s action past a held one', async () => {
    const actions = createActions(createBus());
    const log: string[] = [];
    const merge = gate(log, 'merge 5');
    const resume = gate(log, 'resume 5');
    const merged = actions.line(holds('command', '/merge 5'), undefined, merge.turn);
    const resumed = actions.line(holds('command', '/resume 5'), undefined, resume.turn);
    const told = await actions.line(holds('command', '/tell 7 go on'), undefined, () => Promise.resolve(ok({ text: 'told 7' })));
    expect(told).toEqual(ok({ text: 'told 7', filed: [] }));
    expect(log).toEqual(['merge 5 started']);
    merge.go();
    resume.go();
    await Promise.all([merged, resumed]);
    expect(log).toEqual(['merge 5 started', 'merge 5 ended', 'resume 5 started', 'resume 5 ended']);
  });

  it('never runs an action whose caller left while it waited, and names only its own filings', async () => {
    const bus = createBus();
    const actions = createActions(bus);
    const log: string[] = [], alerts: string[] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert') alerts.push(e.detail); });
    const ahead = gate(log, 'merge 5');
    const merging = actions.line(['checkout'], undefined, ahead.turn);
    const caller = new AbortController();
    const dropped = actions.line(['checkout'], caller.signal, () => Promise.resolve(ok({ text: 'ran' })), '/tidy\n  the docs');
    caller.abort();
    const filed = await actions.line([], undefined, (own) => {
      own(() => { bus.emit({ type: 'task.created', taskId: '9', brief: 'add a readme', compiled: null }); });
      return Promise.resolve(ok({ text: 'filed #9' }));
    });
    bus.emit({ type: 'task.created', taskId: '10', brief: 'the daemon\'s own', compiled: null });
    expect(filed.ok ? filed.value.filed : null).toEqual(['9']);
    ahead.go();
    await merging;
    expect(await dropped).toEqual({ ok: false, error: GONE });
    // The answer went to a closed socket: the chat says it, in one row.
    expect(alerts).toEqual([`/tidy the docs: ${GONE}`]);
  });
});
