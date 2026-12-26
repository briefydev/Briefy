// What stands in front of a line where the chat has two sessions: each is told what the other was asked and answered.
import { describe, expect, it } from 'vitest';
import { FRONT } from '../core/budgets.js';
import { asStamped } from '../core/events.js';
import { EMPTY_USAGE } from './types.js';
import { answeredIn, carriedTo, type Carried } from './thread-carry.js';

const turn = (asked: string, launch?: Carried['launch'], over: Partial<Carried> = {}): Carried => ({ asked, said: `answer to ${asked}`, launch, ...over });
const to = (turns: readonly Carried[], launch: 'sandbox' | 'yours', over: { readonly holds?: boolean; readonly kind?: 'chat' | 'event' } = {}): string => carriedTo({ carry: null, recent: turns }, { kind: 'chat', launch, ...over }) ?? '';
const answered = (turnId: string, input: string) => [{ type: 'turn.started', turnId, kind: 'chat', input, launch: 'yours' }, { type: 'turn.delta', turnId, text: 'ok' }, { type: 'turn.done', turnId, usage: EMPTY_USAGE, ttftMs: 1, totalMs: 2 }];

describe('what one session of the chat is told of the other', () => {
  it('is the lines the other answered since this one’s last, with who sent each, and nothing where there are none', () => {
    const turns = [turn('one', 'sandbox'), turn('two', 'yours'), turn('three', 'sandbox', { from: 'a script' })];
    const told = to(turns, 'yours');
    expect(told).toContain('- asked (from a script): three\n  you said: answer to three');
    expect([told.includes('one'), told.includes('two')]).toEqual([false, false]);
    expect(to(turns, 'sandbox')).toBe('');
    expect(to([...turns, turn('four', 'yours')], 'sandbox')).toContain('- asked: four');
  });

  it('is the whole chat where its conversation holds none of it', () => {
    const turns = [turn('before there were two'), turn('mine', 'yours')];
    expect(['before there were two', 'mine'].map((asked) => to(turns, 'yours', { holds: false }).includes(asked))).toEqual([true, true]);
  });

  it('says in a session that holds nothing which lines the other one answered, and names a picture without sending it', () => {
    const turns = [turn('theirs', 'sandbox', { from: 'a script' }), turn('from a window', 'sandbox'), turn('look', 'yours', { pictures: 1 })];
    const told = to(turns, 'yours', { holds: false });
    for (const asked of ['- asked (from a script): theirs', '- asked (from the chat’s other session): from a window', '- asked (with 1 picture, not sent again): look']) expect(told).toContain(asked);
    expect(told).toContain('holds none of its earlier lines');
    expect(to(turns, 'sandbox', { holds: false })).toContain('- asked (from the chat’s other session) (with 1 picture, not sent again): look');
  });

  it('leaves out, for the sandbox’s session, what it answered before there were two', () => {
    expect(to([turn('before there were two')], 'sandbox')).toBe('');
  });

  it('is nothing on a turn the chat takes by itself as the person, and such a turn hides nothing from their next line', () => {
    const turns = [turn('mine', 'yours'), turn('theirs', 'sandbox'), turn('went on', 'yours', { unasked: true })];
    expect(carriedTo({ carry: 'a recap', recent: turns }, { kind: 'event', launch: 'yours' })).toBeNull();
    expect(to(turns, 'yours')).toContain('- asked: theirs');
  });

  it('is still told after a line of its own that failed, as the chat keeps it and as it is read back at boot', () => {
    const theirs = turn('theirs', 'sandbox'), rows = [{ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'mine', launch: 'yours' }, { type: 'turn.error', turnId: 't2', message: 'the CLI did not start' }];
    for (const failed of [[turn('mine', 'yours', { failed: true })], answeredIn(rows.map((e, i) => asStamped(e, { seq: i + 1 })))]) {
      expect(failed.map((t) => [t.asked, t.launch])).toEqual([['mine', 'yours']]);
      expect(to([turn('first', 'yours'), theirs, ...failed], 'yours')).toContain('- asked: theirs');
    }
  });

  it('is the lines another CLI answered since this one’s last, with its name, on any model of this one', () => {
    const chosen = { id: 'acp:cursor:deep', saves: 'cursor' }, rows = [
      { type: 'front.selected', candidate: 'acp:cursor', reason: 'picked' }, ...answered('t1', 'one'), { type: 'front.saved', by: 'cursor', id: 'c1' },
      { type: 'front.selected', candidate: 'raw:small', reason: 'picked' }, ...answered('t2', 'two'),
      { type: 'front.selected', candidate: 'acp:cursor', reason: 'picked' }, ...answered('t3', 'three'),
      { type: 'front.selected', candidate: 'claude-session:big', reason: 'picked' }, ...answered('t4', 'four'),
    ].map((e, i) => asStamped(e, { seq: i + 1 }));
    const told = carriedTo({ carry: null, recent: answeredIn(rows, chosen), candidate: chosen }, { kind: 'chat', launch: 'yours' });
    expect(told).toMatch(/on another CLI or model[^\n]*\n- asked: four\n {2}claude-session:big said: ok$/u);
  });

  it('is the newest lines, marked as perhaps known, where the rows do not say who answered', () => {
    const recent = [turn('one', 'yours'), turn('two', 'yours')];
    const told = carriedTo({ carry: null, recent, candidate: { id: 'acp:cursor', saves: 'cursor' } }, { kind: 'chat', launch: 'yours' });
    expect(['you may have them already', '- asked: one', '- asked: two'].filter((words) => told?.includes(words) !== true)).toEqual([]);
    expect(carriedTo({ carry: null, recent: [...recent, turn('three', 'yours', { by: 'cursor' })], candidate: { id: 'acp:cursor', saves: 'cursor' } }, { kind: 'chat', launch: 'yours' })).toBeNull();
  });

  it('says how many it left out', () => {
    const turns = Array.from({ length: FRONT.recapTurns + 3 }, (_, i) => turn(`line ${String(i)}`, 'sandbox'));
    expect(to(turns, 'yours')).toContain('(3 older left out: the user has them on screen)');
  });
});
