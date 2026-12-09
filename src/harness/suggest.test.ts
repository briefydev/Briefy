// Your next line, guessed (task row 96): after an answer on your screen one call guesses what you will type, and the
// composer is told only what the mode lets through — a sure guess, every guess, or none — never under a card, never
// for a turn that has moved on, and less often while you keep typing something else.
import { describe, expect, it, vi } from 'vitest';
import { ok, type Result } from '../core/result.js';
import type { Stamped } from '../core/events.js';
import { bootHarness, recordedHarness, type TestHarness } from './fixture.js';
import { answeredTurn } from './turn-fixture.js';
import { createSuggester } from './suggest.js';
import type { SuggestMode } from './suggest-mode.js';
import { tools } from '../tools/index.js';
import { recordingChat } from '../tools/turn-records-fixture.js';

/** One turn on the bus: your line (or, with `news:`, the daemon's), then the answer, then its end. */
const turn = (h: TestHarness, n: number, input: string, said: string): string => {
  const turnId = `t${String(n)}`;
  answeredTurn(h.bus, { turnId, kind: input.startsWith('news:') ? 'event' : 'chat', input, said });
  return turnId;
};

type World = TestHarness & { readonly asked: string[]; readonly mode: { now: SuggestMode } };

/** A harness with the guesser on it, answering every guess with `reply` (or what `answer` says). */
const world = (reply: string | ((prompt: string) => Promise<Result<string, string>>), h: TestHarness = bootHarness()): World => {
  const asked: string[] = [];
  const mode: { now: SuggestMode } = { now: 'sure' };
  const door = (prompt: string): Promise<Result<string, string>> => {
    asked.push(prompt);
    return typeof reply === 'string' ? Promise.resolve(ok(reply)) : reply(prompt);
  };
  createSuggester({ bus: h.bus, store: h.store, door, asker: h.asker, folder: '', mode: () => mode.now });
  return { ...h, asked, mode };
};

const guesses = (w: TestHarness): readonly Extract<Stamped, { type: 'front.suggested' }>[] => w.seen.filter((e): e is Extract<Stamped, { type: 'front.suggested' }> => e.type === 'front.suggested');

const SURE = '{"line": "go ahead", "sure": 80}';

/** A world after one turn of yours, once its guess has been asked for. */
const askedOnce = async (w: World): Promise<World> => {
  turn(w, 1, 'add a retry', 'Done. Run the tests?');
  await vi.waitFor(() => {
    expect(w.asked).toHaveLength(1);
  });
  return w;
};

describe('the guess at your next line', () => {
  it('uses the model’s tool instead of a door, applying sure/every, fit, cards and cancellation', async () => {
    const w = world(SURE, recordedHarness());
    const reg = tools();
    const recorded = async (n: number, line: string, sure: number, failed = false): Promise<void> => {
      const t = recordingChat(w, 'add a retry', 'Done. Run the tests?', `t${String(n)}`);
      expect(guesses(w)).toHaveLength(n === 1 ? 0 : 1);
      const reply = await reg.call('suggest_next', { line, sure }, t.ctx);
      expect(reply.ok).toBe(!line.startsWith('Let me'));
      t.finish(failed);
    };
    await recorded(1, 'go ahead', 80);
    expect(guesses(w)).toEqual([expect.objectContaining({ turnId: 't1', line: 'go ahead', sure: true })]);
    await recorded(2, 'go ahead', 40);
    await recorded(3, 'Let me run the tests', 99);
    const pending = w.asker.ask('Allow installation?', ['yes', 'no'], { id: 'card' });
    await recorded(4, 'go ahead', 99);
    expect(guesses(w)).toHaveLength(1);
    w.asker.answer('card', 'no');
    await pending;
    await recorded(5, 'go ahead', 99, true);
    w.mode.now = 'every';
    await recorded(6, 'go ahead', 40);
    expect(guesses(w).map((g) => [g.turnId, g.line, g.sure])).toEqual([['t1', 'go ahead', true], ['t6', 'go ahead', false]]);
    w.mode.now = 'off';
    const off = recordingChat(w, 'next', 'Done. Next?', 't7');
    expect((await reg.call('suggest_next', { line: 'go ahead', sure: 99 }, off.ctx)).ok).toBe(true);
    off.finish();
    expect(guesses(w)).toHaveLength(2);
    expect(w.asked).toHaveLength(0);
  });

  it('applies the same back-off to tool suggestions, including turns with no submission', async () => {
    const w = world(SURE, recordedHarness());
    const reg = tools();
    for (let n = 1; n <= 30; n += 1) {
      const t = recordingChat(w, 'something else entirely', 'Done. Next?', `t${String(n)}`);
      if (n !== 21) expect((await reg.call('suggest_next', { line: 'go ahead', sure: 80 }, t.ctx)).ok).toBe(true);
      t.finish();
    }
    expect(guesses(w).map((g) => g.turnId)).toEqual([...Array.from({ length: 20 }, (_, n) => `t${String(n + 1)}`), 't30']);
    const taken = recordingChat(w, 'go ahead', 'Done. Next?', 't31');
    expect((await reg.call('suggest_next', { line: 'go ahead', sure: 80 }, taken.ctx)).ok).toBe(true);
    taken.finish();
    expect(guesses(w).at(-1)?.turnId).toBe('t31');
    expect(w.asked).toHaveLength(0);
  });

  it('after an answer that asked one plain question, a sure guess is told for that turn', async () => {
    const w = world(SURE);
    turn(w, 1, 'add a retry to the upload', 'Added it. Want me to run the tests?');
    await vi.waitFor(() => {
      expect(guesses(w)).toEqual([expect.objectContaining({ turnId: 't1', line: 'go ahead', sure: true })]);
    });
    expect(w.asked[0]).toContain('Want me to run the tests?');
    expect(w.asked[0]).toContain('add a retry to the upload');
  });

  // Task row 104: a conversation started again is guessed from again — nothing from before the clear reaches the prompt.
  it('guesses from the new conversation alone once it starts again', async () => {
    const w = await askedOnce(world(SURE));
    w.bus.emit({ type: 'chat.cleared' });
    turn(w, 2, 'list the files', 'Three files. Open one?');
    await vi.waitFor(() => {
      expect(w.asked).toHaveLength(2);
    });
    expect(w.asked[1]).toContain('list the files');
    expect(w.asked[1]).not.toContain('add a retry');
  });

  it('an unsure guess is shown only on `every`, marked not sure', async () => {
    const w = await askedOnce(world('{"line": "go ahead", "sure": 40}'));
    expect(guesses(w)).toEqual([]);
    w.mode.now = 'every';
    turn(w, 2, 'run them', 'All 40 pass. Push it?');
    await vi.waitFor(() => {
      expect(guesses(w)).toEqual([expect.objectContaining({ turnId: 't2', sure: false })]);
    });
  });

  it('off asks nothing; a card up asks nothing; nothing of yours yet asks nothing', async () => {
    const off = world(SURE);
    off.mode.now = 'off';
    turn(off, 1, 'hello', 'Hi. Shall I start?');
    const carded = world(SURE);
    void carded.asker.ask('Allow npm install?', ['yes', 'no']);
    turn(carded, 1, 'install it', 'Waiting on your yes.');
    const news = world(SURE);
    turn(news, 1, 'news: #3 done', 'Task #3 is done. Merge it?');
    await new Promise((r) => setTimeout(r, 20));
    expect([off.asked, carded.asked, news.asked]).toEqual([[], [], []]);
  });

  it('a guess that comes back after you started another line is dropped', async () => {
    let answer: (r: Result<string, string>) => void = () => undefined;
    const w = await askedOnce(world(() => new Promise((r) => (answer = r))));
    w.bus.emit({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'no, first explain it' });
    answer(ok(SURE));
    await new Promise((r) => setTimeout(r, 20));
    expect(guesses(w)).toEqual([]);
  });

  it('no line a person would not type: the assistant’s voice, praise, a question, two sentences', async () => {
    for (const line of ['Let me check the logs', 'looks good', 'what about the tests?', 'Push it. Then merge.']) {
      const w = await askedOnce(world(JSON.stringify({ line, sure: 90 })));
      await new Promise((r) => setTimeout(r, 5));
      expect(guesses(w)).toEqual([]);
    }
  });

  it('on `every`, a path that guesses by itself is shown instead, until another path is chosen', async () => {
    const w = world(SURE);
    w.mode.now = 'every';
    w.bus.emit({ type: 'front.suggested', turnId: 't0', line: 'push it', sure: false });
    turn(w, 1, 'add a retry', 'Done. Run the tests?');
    await new Promise((r) => setTimeout(r, 20));
    expect(w.asked).toEqual([]);
    w.bus.emit({ type: 'front.selected', candidate: 'other', reason: 'switched' });
    turn(w, 2, 'run them', 'All pass. Push?');
    await vi.waitFor(() => {
      expect(w.asked).toHaveLength(1);
    });
  });

  it('after 20 guesses in a row you did not take, one turn in ten is guessed; taking one ends it', async () => {
    const w = world(SURE);
    for (let n = 1; n <= 20; n += 1) {
      turn(w, n, n === 1 ? 'start' : 'something else entirely', 'Done. Next?');
      await vi.waitFor(() => {
        expect(guesses(w)).toHaveLength(n);
      });
    }
    for (let n = 21; n <= 30; n += 1) turn(w, n, 'something else entirely', 'Done. Next?');
    await new Promise((r) => setTimeout(r, 20));
    expect(w.asked).toHaveLength(21);
    turn(w, 31, 'go ahead', 'Done. Next?');
    turn(w, 32, 'go ahead', 'Done. Next?');
    await vi.waitFor(() => {
      expect(w.asked).toHaveLength(23);
    });
  });

  it('what you typed before this boot is read back: your lines, and what you typed after answers like this one', async () => {
    const h = recordedHarness();
    turn(h, 1, 'add a retry', 'Done. Want me to push it?');
    const w = world(SURE, h);
    turn(w, 2, 'go ahead', 'All 40 pass. Want me to push it?');
    await vi.waitFor(() => {
      expect(w.asked).toHaveLength(1);
    });
    expect(w.asked[0]).toContain('add a retry');
    expect(w.asked[0]).toContain('they typed: go ahead');
  });
});
