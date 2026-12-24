// The cards of the chat's own commands for a site off the list: how long each stands, and what its answer lets through.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { createAsker } from '../harness/ask.js';
import { toolCtx } from './fixture.js';
import { harnessCards } from './site-cards.js';

const TURN = 'turn:t1';
/** The cards of a chat whose harness runs its own commands, on a real asker: the sites it reaches, by name, and the cards up. */
const chat = () => {
  const asker = createAsker(createBus()), ctx = toolCtx();
  const cards = harnessCards(() => ({ ...ctx, ask: (text, options, extra) => asker.ask(text, options, { ...extra, stopsWithTurn: TURN }) }));
  return {
    asker, cards,
    runs: (id: string, background = false): void => { cards.started(id, { kind: 'shell', command: `run ${id}`, ...(background ? { background: true } : {}) }); },
    reach: (host: string): Promise<boolean> => cards.reach({ host, port: 443 }),
    up: (): readonly string[] => asker.pending().map((q) => /reach (\S+):443/u.exec(q.text)?.[1] ?? q.text),
    answer: (said: string): boolean => asker.answer(asker.pending()[0]?.questionId ?? '', said, 'owner'),
  };
};

describe('a site’s card and the command it is for', () => {
  it('comes down when the command ends, lets nothing through, and is asked again for the next one', async () => {
    const c = chat();
    c.runs('a');
    const first = c.reach('one.example'), id = c.asker.pending()[0]?.questionId ?? '';
    expect(c.up()).toEqual(['one.example']);
    c.cards.ended('a', false);
    expect([c.up(), await first, c.asker.answer(id, 'y', 'owner')]).toEqual([[], false, false]);
    c.runs('b');
    const second = c.reach('one.example');
    expect(c.up()).toEqual(['one.example']);
    c.answer('y');
    expect(await second).toBe(true);
  });

  it('stands while another command it may be for still runs, and then goes with that one', async () => {
    const c = chat();
    c.runs('a');
    c.runs('b');
    const asked = c.reach('one.example');
    c.cards.ended('a', true);
    expect(c.up()).toEqual(['one.example']);
    // A command that reaches the site while its card is up waits on it too.
    c.runs('c');
    const joined = c.reach('one.example');
    c.cards.ended('b', false);
    expect(c.up()).toEqual(['one.example']);
    c.cards.ended('c', false);
    expect([c.up(), await asked, await joined]).toEqual([[], false, false]);
  });

  it('stands past the answer of a command left running, until that command is over', async () => {
    const c = chat();
    c.runs('server', true);
    const asked = c.reach('one.example');
    c.cards.ended('server', false);
    expect(c.up()).toEqual(['one.example']);
    c.cards.over('server');
    expect([c.up(), await asked]).toEqual([[], false]);
  });

  it('stands past the answer of a command its CLI moved to the background, whose site a yes still lets through', async () => {
    const c = chat();
    c.runs('build');
    const asked = c.reach('one.example');
    c.cards.left('build');
    c.cards.ended('build', false);
    expect(c.up()).toEqual(['one.example']);
    c.answer('y');
    expect(await asked).toBe(true);
    const next = c.reach('two.example');
    c.cards.over('build');
    expect([c.up(), await next]).toEqual([[], false]);
  });

  it('keeps an answer for the turn after its command ends, and a card no running command raised until the turn’s end', async () => {
    const c = chat();
    c.runs('a');
    const [yes, no] = [c.reach('yes.example'), c.reach('no.example')];
    c.answer('y');
    c.answer('n');
    expect([await yes, await no]).toEqual([true, false]);
    c.cards.ended('a', false);
    expect([await c.reach('yes.example'), await c.reach('no.example'), c.up()]).toEqual([true, false, []]);
    const stray = c.reach('stray.example');
    c.runs('b');
    c.cards.ended('b', false);
    expect(c.up()).toEqual(['stray.example']);
    c.asker.withdraw(TURN);
    expect(await stray).toBe(false);
  });

  it('is asked again where it closed with nobody’s answer, as the model is told', async () => {
    const c = chat();
    c.runs('a');
    const first = c.reach('one.example');
    c.asker.denyAll();
    expect([await first, c.up()]).toEqual([false, []]);
    const again = c.reach('one.example');
    expect(c.up()).toEqual(['one.example']);
    c.answer('n');
    expect([await again, await c.reach('one.example'), c.up()]).toEqual([false, false, []]);
  });
});
