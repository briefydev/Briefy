// An agent's permission dialog as a card: the card every client answers, your allow or deny alone settling the dialog,
// and a card taken down settling nothing.
import { describe, expect, it } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { createAsker, NO_CLIENT } from './ask.js';
import { roomPermit } from './room-permit.js';
import { initial, reduce } from '../ui/state.js';

const READ = { tool: 'Read', input: { file_path: '/elsewhere/shot.jpg' }, what: 'Read /elsewhere/shot.jpg', blastRadius: 'outside the worktree', reversible: false };

const harness = (): { readonly asker: ReturnType<typeof createAsker>; readonly seen: Stamped[]; readonly permit: ReturnType<typeof roomPermit> } => {
  const bus = createBus();
  const asker = createAsker(bus);
  const permit = roomPermit({ asker, bus }, '4818', () => 'room-worker-4818');
  const seen: Stamped[] = [];
  bus.subscribe((event) => {
    seen.push(event);
  });
  return { asker, seen, permit };
};

describe('an agent’s permission dialog as a card', () => {
  it('raises the permission card a worker’s call raises, and your answer is the dialog’s', async () => {
    const { asker, seen, permit } = harness();
    const said = permit(READ, new AbortController().signal);
    const card = asker.pending()[0];
    expect(card).toMatchObject({ kind: 'permission', taskId: '4818', options: ['allow', 'deny'] });
    expect(seen.find((e) => e.type === 'permission.request')).toMatchObject({ taskId: '4818', workerId: 'room-worker-4818', tool: 'Read', what: READ.what });
    asker.answer(card?.questionId ?? '', 'deny', 'owner');
    expect(await said).toBe('deny');
    expect(seen.find((e) => e.type === 'permission.decision')).toMatchObject({ decision: 'deny' });
  });

  it('carries the card’s plain line and the CLI’s words once, on the request and on the card it opens', () => {
    const { asker, seen, permit } = harness();
    const words = { plain: 'Read a picture outside the project', said: { by: 'Kestrel CLI', text: 'Look at the screenshot' } };
    void permit({ ...READ, ...words }, new AbortController().signal);
    const request = seen.find((e) => e.type === 'permission.request');
    expect(request).toMatchObject({ cardWords: words });
    expect(request !== undefined && ('plain' in request || 'said' in request)).toBe(false);
    const screen = seen.reduce(reduce, initial('x'));
    expect(screen.questions.map((q) => q.cardWords)).toEqual([words]);
    expect(asker.pending()[0]?.cardWords).toMatchObject(words);
  });

  it('shows every character of a card, and answers with the choice as it was given', async () => {
    const { asker, seen, permit } = harness(), what = String.raw`Read a\u{202e}b`;
    void permit({ ...READ, what: 'Read a\u202eb' }, new AbortController().signal);
    expect(seen.find((e) => e.type === 'permission.request')).toMatchObject({ what });
    expect(seen.find((e) => e.type === 'question.asked')).toMatchObject({ text: `room-worker-4818: ${what}` });
    expect(asker.pending()).toMatchObject([{ detail: { run: what } }]);
    const choice = 'a\u200bb', shown = String.raw`a\u{200b}b`, said = asker.ask('which?', ['ab', choice], { consequences: { [choice]: 'opens \u202ea' }, outcomes: { [choice]: 'opened' } });
    for (const card of [asker.pending()[1], seen.at(-1)]) expect(card).toMatchObject({ options: ['ab', shown], consequences: { [shown]: String.raw`opens \u{202e}a` }, outcomes: { [shown]: 'opened' } });
    expect(asker.answer(asker.pending()[1]?.questionId ?? '', shown, 'owner')).toBe(true);
    expect(await said).toBe(choice);
  });

  it('is only for this machine where the session that asks runs as the user', async () => {
    const { asker, permit } = harness(), over = new AbortController();
    const said = [permit(READ, over.signal, { here: true }), permit(READ, over.signal)];
    expect(asker.pending().map((card) => card.here)).toEqual([true, undefined]);
    over.abort();
    expect(await Promise.all(said)).toEqual([null, null]);
  });

  it('put as a question offers its own two answers, for this machine alone, and takes no other words for one of them', async () => {
    const { asker, seen, permit } = harness(), answers = { allow: 'add it', deny: 'leave it' };
    for (const [answer, means] of [['add it', 'allow'], ['leave it', 'deny'], ['yes, add it', null], ['allow', null]] as const) {
      const said = permit({ ...READ, what: 'May it stay?', blastRadius: 'It does nothing elsewhere.' }, new AbortController().signal, { here: true, answers }), card = asker.pending()[0];
      expect(card).toMatchObject({ kind: 'question', taskId: '4818', here: true, text: 'May it stay?\nIt does nothing elsewhere.', options: ['add it', 'leave it'] });
      expect([card?.input, card?.detail]).toEqual([undefined, undefined]);
      asker.answer(card?.questionId ?? '', answer, 'here');
      expect(await said).toBe(means);
    }
    expect(seen.filter((e) => e.type.startsWith('permission.'))).toEqual([]);
  });

  it('answered at the Mac first, its card comes down and settles nothing', async () => {
    const { asker, seen, permit } = harness();
    const mac = new AbortController();
    const said = permit(READ, mac.signal);
    expect(asker.pending()).toHaveLength(1);
    mac.abort();
    expect(await said).toBeNull();
    expect(asker.pending()).toEqual([]);
    // Closed on every client, and on the board: its question answered first, then its decision.
    expect(seen.map((e) => e.type).filter((t) => t === 'question.answered' || t === 'permission.decision')).toEqual(['question.answered', 'permission.decision']);
  });

  it('a card nobody could answer settles nothing: the dialog stays the Mac’s', async () => {
    const { asker, permit } = harness();
    const said = permit(READ, new AbortController().signal);
    asker.denyAll();
    expect(await said).toBeNull();
    expect(NO_CLIENT).not.toBe('deny');
  });
});
