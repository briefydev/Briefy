// Scale step 6d (design §4.6): the cards a daemon before this one left up are closed at boot for real — every screen and
// the phone hear it, and an answer sent to one after is told why and never acts; a paired phone keeps cards open a day.
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import { createBus, type Stamped } from '../core/events.js';
import { closedLine, createAsker, RESTARTED } from './ask.js';
import { cardsGrace, cardsLeft, closeLeftCards, decisionsLeft, leftWhy } from './cards-left.js';
import { freshStore } from './fixture.js';

describe('the cards a daemon before this one left up', () => {
  it('are closed with RESTARTED where nothing answered them, and an answer after is told why', () => {
    const store = freshStore();
    const before = createBus((e) => store.nextSeq(e));
    before.forRepo('/r').emit({ type: 'question.asked', questionId: 'left', text: 'merge?', options: ['yes', 'no'], taskId: '7' });
    before.emit({ type: 'question.asked', questionId: 'answered', text: 'push?', options: ['yes', 'no'] });
    before.emit({ type: 'question.answered', questionId: 'answered', answer: 'yes' });
    // The next daemon, booting on the same store.
    const bus = createBus((e) => store.nextSeq(e));
    const heard: Stamped[] = [];
    bus.subscribe((e) => heard.push(e));
    const asker = createAsker(bus);
    expect(closeLeftCards(store, bus, asker)).toBe(1);
    expect(heard.map((e) => [e.type, 'questionId' in e ? e.questionId : '', 'answer' in e ? e.answer : '', e.repo])).toEqual([['question.answered', 'left', RESTARTED, '/r']]);
    expect(asker.answer('left', 'yes')).toBe(false);
    expect(closedLine(asker.closed('left'))).toBe("#7's card is closed — Briefy restarted while it was up — its task asks again when it goes on");
    // Booted again: nothing is left up now.
    expect(closeLeftCards(store, bus, createAsker(bus))).toBe(0);
    expect([...cardsLeft(store, { restarted: true })?.keys() ?? []]).toEqual(['left']);
    bus.emit({ type: 'task.resumed', taskId: '7' });
    expect([...cardsLeft(store, { restarted: true })?.keys() ?? []]).toEqual([]);
    store.close();
  });
});

// Front-door E4: on 2026-10-27 a restart closed 23 of #2085's cards — its sites to allow, some asked three times — and
// nothing on its row said a decision had ever waited. Each task keeps one per decision until it is resumed.
describe('the decisions a restart left each task', () => {
  it('are one per decision, by task, until the task is resumed; a card of no task is not one', () => {
    const store = freshStore();
    const before = createBus((e) => store.nextSeq(e));
    const ask = (questionId: string, text: string, taskId?: string): void => { before.emit({ type: 'question.asked', questionId, text, options: ['yes', 'no'], ...(taskId === undefined ? {} : { taskId }) }); };
    ask('a', '#2085 wants to reach devin.ai (docs.devin.ai)', '2085');
    ask('b', '#2085 wants to reach buildkite.com', '2085');
    ask('c', '#2085 wants to reach devin.ai (docs.devin.ai)', '2085');
    ask('d', 'resume #g166 from its checkpoint?');
    ask('e', '#9 may run rm -rf dist?', '9');
    before.emit({ type: 'question.answered', questionId: 'e', answer: 'yes' });
    const bus = createBus((e) => store.nextSeq(e));
    closeLeftCards(store, bus, createAsker(bus));
    const left = decisionsLeft(store);
    expect([...left]).toEqual([['2085', ['#2085 wants to reach devin.ai (docs.devin.ai)', '#2085 wants to reach buildkite.com']]]);
    expect(leftWhy('by a restart', '2085', left.get('2085') ?? [])).toBe('by a restart with 2 decisions open (wants to reach devin.ai (docs.devin.ai); wants to reach buildkite.com), asked again when it resumes');
    expect(leftWhy('by a restart', '9', [])).toBe('by a restart');
    bus.emit({ type: 'task.resumed', taskId: '2085' });
    expect([...decisionsLeft(store)]).toEqual([]);
    store.close();
  });
});

describe('how long cards stay up with no client here', () => {
  const paired = { ...DEFAULT_CONFIG.relay, url: 'https://relay.example', pushTickets: ['t'] };
  it('is a day where a phone is paired to be woken, else what it was', () => {
    expect(cardsGrace({ relay: paired, scale: DEFAULT_CONFIG.scale }, 30_000)).toBe(86_400_000);
    expect(cardsGrace({ relay: { ...paired, pushTickets: [] }, scale: DEFAULT_CONFIG.scale }, 30_000)).toBe(30_000);
    expect(cardsGrace({ relay: paired, scale: { ...DEFAULT_CONFIG.scale, keptCards: false } }, 30_000)).toBe(30_000);
  });
});
