import { describe, expect, it } from 'vitest';
import { onlyOne } from '../core/card-words.js';
import { createBus, type Stamped } from '../core/events.js';
import { createAsker, WITHDRAWN } from './ask.js';
import { recording } from './fixture.js';

describe('a front turn\'s cards (2026-09-24)', () => {
  it('withdraws only the cancelled call and keeps the turn-wide withdrawal', async () => {
    const bus = createBus(), asker = createAsker(bus), stop = new AbortController();
    const mine = asker.ask('first call', ['y', 'n'], { id: 'first', stopsWithTurn: 'turn:one', signal: stop.signal });
    const other = asker.ask('second call', ['y', 'n'], { id: 'second', stopsWithTurn: 'turn:one' });
    stop.abort();
    expect(await mine).toBe(WITHDRAWN);
    expect(asker.pending().map((q) => q.questionId)).toEqual(['second']);
    expect(asker.closed('first')?.why).toBe('nothing waits on its answer any more');
    expect(asker.answer('first', 'y')).toBe(false);
    expect(asker.withdraw('turn:one')).toBe(1);
    expect(await other).toBe(WITHDRAWN);
    expect(asker.pending()).toEqual([]);
  });

  it('raises no card for an already stopped call and preserves a completed answer on later abort', async () => {
    const bus = createBus(), asker = createAsker(bus), stop = new AbortController();
    const events: Stamped[] = [];
    bus.subscribe((event) => events.push(event));
    const answered = asker.ask('complete', ['y', 'n'], { id: 'complete', signal: stop.signal });
    expect(asker.answer('complete', 'y')).toBe(true);
    expect(await answered).toBe('y');
    stop.abort();
    expect(await asker.ask('too late', ['y', 'n'], { signal: stop.signal })).toBe(WITHDRAWN);
    expect(events.filter((event) => event.type === 'question.asked')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'question.answered')).toHaveLength(1);
    expect(asker.closed('complete')?.why).toBe('it was already answered: y');
  });

  it('come down with the turn, and nobody else\'s do', async () => {
    // The owner's LinkedIn card of 2026-09-23 23:29 outlived its stopped turn by two hours, and the goal behind it
    // held the front's browser lane: every later read queued behind a card nobody could answer.
    const { bus, seen: events } = recording();
    const asker = createAsker(bus);
    const mine = asker.ask('LinkedIn credentials — sign in manually', ['skip'], { kind: 'question', stopsWithTurn: 'turn:t10' });
    const other = asker.ask('merge #4?', ['yes', 'no'], { stopsWithTurn: 'turn:t11' });
    const task = asker.ask('push?', ['yes', 'no'], { taskId: '4', stopsWithTask: true });
    expect(asker.withdraw('turn:t10')).toBe(1);
    expect(await mine).toBe(WITHDRAWN);
    expect(asker.pending().map((q) => q.text)).toEqual(['merge #4?', 'push?']);
    expect(events.filter((e) => e.type === 'question.answered')).toHaveLength(1);
    expect(asker.withdraw('4')).toBe(1);
    expect(await task).toBe(WITHDRAWN);
    asker.answer(asker.pending()[0]?.questionId ?? '', 'no');
    expect(await other).toBe('no');
  });
});

describe('a card that takes several answers', () => {
  const put = (several?: true): { readonly asker: ReturnType<typeof createAsker>; readonly seen: readonly Stamped[]; readonly said: Promise<string> } => {
    const { bus, seen } = recording(), asker = createAsker(bus);
    return { asker, seen, said: asker.ask('which checks?', ['lint', 'types', 'unit, fast'], { id: 'c', kind: 'question', ...(several === undefined ? {} : { several }) }) };
  };

  it('says so to every client, and tells who asked each answer picked', async () => {
    const { asker, seen, said } = put(true);
    expect(asker.pending()[0]?.several).toBe(true);
    expect(asker.answer('c', 'lint, unit, fast', 'owner', { picked: ['lint', 'unit, fast'] })).toBe(true);
    expect(await said).toBe('lint, unit, fast');
    expect(seen).toMatchObject([{ type: 'question.asked', several: true }, { type: 'question.answered', answer: 'lint, unit, fast', picked: ['lint', 'unit, fast'] }]);
  });

  it('tells who asked each choice as it was given, whatever it shows', async () => {
    const { bus, seen } = recording(), asker = createAsker(bus), options = ['lint', 'un\u200bit, fast', 'types'], shown = String.raw`un\u{200b}it, fast`;
    const ask = (): Promise<string> => asker.ask('which checks?', options, { id: 'c', kind: 'question', several: true });
    const two = ask();
    expect(asker.pending()[0]?.options).toEqual(['lint', shown, 'types']);
    asker.answer('c', `${shown}, types, my own`, 'owner', { picked: [shown, 'types', 'my own'] });
    expect([await two, seen.at(-1)]).toMatchObject(['un\u200bit, fast, types, my own', { picked: [shown, 'types', 'my own'] }]);
    const one = ask();
    asker.answer('c', shown, 'phone');
    expect(await one).toBe(onlyOne('un\u200bit, fast'));
  });

  it('answered with one option by a client that sends no list, says that it could send only one', async () => {
    const { asker, seen, said } = put(true);
    asker.answer('c', 'lint', 'phone');
    expect(await said).toBe(onlyOne('lint'));
    expect(seen.at(-1)).toMatchObject({ type: 'question.answered', answer: 'lint' });
    // The same answer again, after a reconnect, is still the one it took.
    expect(asker.answer('c', 'lint', 'phone')).toBe(true);
  });

  it('leaves words of the person’s own, and a card that takes one answer, as they are', async () => {
    const words = put(true), one = put();
    words.asker.answer('c', 'only the quick ones', 'phone');
    one.asker.answer('c', 'lint', 'phone');
    expect([await words.said, await one.said]).toEqual(['only the quick ones', 'lint']);
  });
});
