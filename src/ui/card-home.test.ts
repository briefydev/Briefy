// Cards follow their work (2026-10-05): a card is drawn with the task it belongs to, not on whatever tab is open. The
// bug: #141's CLI asked a browser permission, the bar said `ctrl+q to answer`, and ctrl+q took you to the Briefy tab.
// Here `✳ #57` is that CLI (`evals/tabs-fixture.ts`).
import { describe, expect, it } from 'vitest';
import { NO_KEYS } from '../evals/kit.js';
import { frameInput } from '../evals/frame-fixture.js';
import { BRIEFY, COCKPIT, holding, ON_CLI, ON_TASK, pressed } from '../evals/tabs-fixture.js';
import type { Cockpit } from './cockpit-tree.js';
import { cardAsks, cardHere, homeOf, keysBack, summon, tabsAsked } from './card-home.js';
import { cockpitFrom } from './screens/cockpit-live.js';
import type { Question } from './state.js';

const card = (questionId: string, taskId?: string): Question => ({ questionId, text: 'run code on linkedin.com?', options: ['allow', 'deny'], kind: 'permission', ...(taskId === undefined ? {} : { taskId }) });
const OF_57 = card('q57', '57');
const OF_59 = card('q59', '59');
const UNHOMED = card('q7', '7');
const away = { attached: null, focus: 'input' } as const;
const at = { breakpoint: true };
const typing = { breakpoint: false };

describe('a card’s home', () => {
  it('is the tab whose pane shows its task, else the Briefy tab', () => {
    expect(homeOf(COCKPIT, OF_57)).toBe(0);
    expect(homeOf(COCKPIT, OF_59)).toBe(1);
    expect(homeOf(COCKPIT, UNHOMED)).toBeNull();
    expect(homeOf(COCKPIT, card('q0'))).toBeNull();
  });
});

describe('the card drawn where you are', () => {
  const cards = [OF_59, OF_57, UNHOMED];
  it('is the oldest on the Briefy tab — the inbox, as before', () => {
    expect(cardHere(cards, { cockpit: BRIEFY })).toBe(OF_59);
  });

  it('is the oldest of this tab’s own on a worker tab, and none of another tab’s', () => {
    expect(cardHere(cards, { cockpit: ON_CLI })).toBe(OF_57);
    expect(cardHere(cards, { cockpit: ON_TASK })).toBe(OF_59);
    expect(cardHere([UNHOMED], { cockpit: ON_TASK })).toBeNull();
  });

  it('is Briefy’s own card — a plan, the git card — wherever you typed the line it answers', () => {
    const plan = card('q-plan');
    expect(cardHere([OF_57, plan], { cockpit: ON_TASK })).toBe(plan);
    expect(cardAsks([plan], { cockpit: ON_TASK, ...away }, typing)).toBeNull();
  });

  it('is the one ctrl+q summoned, wherever it lives — and once answered, this tab’s own again', () => {
    expect(cardHere(cards, { cockpit: ON_TASK, summoned: 'q7' })).toBe(UNHOMED);
    expect(cardHere([OF_59], { cockpit: ON_TASK, summoned: 'q7' })).toBe(OF_59);
  });
});

describe('the card that asks and is not drawn', () => {
  it('over the CLI whose keys you hold: its own card first, only at a breakpoint', () => {
    expect(cardAsks([OF_57], holding, typing)).toBeNull();
    expect(cardAsks([OF_57], holding, at)).toBe(OF_57);
    expect(cardAsks([OF_59, OF_57], holding, at)).toBe(OF_57);
    expect(cardAsks([OF_59], holding, at)).toBe(OF_59);
  });

  it('on any other tab: the oldest elsewhere, while nothing of this tab’s is up', () => {
    expect(cardAsks([OF_57], { cockpit: ON_TASK, ...away }, typing)).toBe(OF_57);
    expect(cardAsks([OF_57, OF_59], { cockpit: ON_TASK, ...away }, typing)).toBeNull();
    expect(cardAsks([UNHOMED], { cockpit: ON_TASK, ...away }, typing)).toBe(UNHOMED);
  });

  it('on the Briefy tab: none — every card opens there', () => {
    expect(cardAsks([OF_57], { cockpit: BRIEFY, ...away }, at)).toBeNull();
  });

  it('waits and is named while you type in the + box, on the Briefy tab as on a worker’s — and opens when the words are gone', () => {
    for (const cockpit of [BRIEFY, ON_CLI]) {
      expect(cardHere([OF_57], { cockpit, newTask: 'add a test' })).toBeNull();
      expect(cardAsks([OF_57], { cockpit, ...away, newTask: 'add a test' }, typing)).toBe(OF_57);
      for (const newTask of ['', null]) {
        expect(cardHere([OF_57], { cockpit, newTask })).toBe(OF_57);
        expect(cardAsks([OF_57], { cockpit, ...away, newTask }, typing)).toBeNull();
      }
    }
  });
});

describe('ctrl+q with a card waiting', () => {
  const opened = { summoned: 'q57', cardHidden: null, choice: 0, answering: null, modalScroll: 0 };
  it('in #57’s CLI: opens #57’s card here — no tab jump — and the keys go back to the CLI after', () => {
    expect(pressed(holding, { focus: 'pty', attachedScreen: true, asks: OF_57 })).toEqual([{ type: 'patch', patch: { ...opened, focus: 'input', keysBack: '57' } }]);
  });

  // With none waiting the key is row 64's toggle, as before (`leave-toggle.test.ts`).
  it('on another tab: opens it in place, and Enter on an empty composer does too', () => {
    expect(pressed({ cockpit: ON_TASK }, { asks: OF_57 })).toEqual([{ type: 'patch', patch: opened }]);
    expect(pressed({ cockpit: ON_TASK }, { input: '', key: { ...NO_KEYS, return: true }, asks: OF_57 })).toEqual([{ type: 'patch', patch: opened }]);
  });

  it('summoned over a held CLI, the card is the one drawn and the keys are off the terminal', () => {
    const [cmd] = summon(holding, OF_57);
    const ui = cmd?.type === 'patch' ? { ...holding, ...cmd.patch } : holding;
    expect(cardHere([OF_59, OF_57], ui)).toBe(OF_57);
    expect(ui.focus).toBe('input');
  });
});

describe('the keys go back', () => {
  const answering = { keysBack: '57', summoned: 'q57', attached: '57', focus: 'input', cardHidden: null } as const;
  it('once the card is answered or put away — not while it is up', () => {
    expect(keysBack(answering, [OF_57])).toBeNull();
    expect(keysBack(answering, [])).toEqual({ keysBack: null, summoned: null, focus: 'pty' });
    expect(keysBack({ ...answering, cardHidden: 'q57' }, [OF_57])).toEqual({ keysBack: null, summoned: null, focus: 'pty' });
  });

  it('and the way back is forgotten when you went elsewhere meanwhile', () => {
    expect(keysBack({ ...answering, attached: null }, [])).toEqual({ keysBack: null, summoned: null });
    expect(keysBack({ ...answering, keysBack: null }, [])).toBeNull();
  });
});

describe('the asking tab’s chip', () => {
  const chips = (cockpit: Cockpit, questions: readonly Question[]): readonly (readonly [string, boolean])[] => {
    const f = frameInput();
    const on = { ...f, ui: { ...f.ui, cockpit }, conversation: { ...f.conversation, screen: { ...f.conversation.screen, questions } } };
    return cockpitFrom(on).tabs.tabs.map((t) => [t.label, t.asks === true] as const);
  };

  it('wears the mark while another tab is in front, and not on its own tab', () => {
    expect(tabsAsked([OF_57, UNHOMED], COCKPIT)).toEqual(new Set([0]));
    // The Briefy chip counts the open card, as the board does.
    expect(chips(ON_TASK, [OF_57])).toEqual([['briefy · 1', false], ['✳ #57 ●', true], ['#59', false]]);
    expect(chips(ON_CLI, [OF_57])).toEqual([['briefy · 1', false], ['✳ #57', false], ['#59', false]]);
  });
});
