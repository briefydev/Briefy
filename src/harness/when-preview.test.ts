// A when-rule's card (task row 87): a rule you typed is tried on your past on your word — once, or always — and acts as
// you choose: drafted, sent by briefy, or dropped. The counts are said, never a gate; a rule you did not type gets none.
import { describe, expect, it, vi } from 'vitest';
import { keep } from '../memory/keep.js';
import { remember } from '../tools/remember.js';
import { toolCtx } from '../tools/fixture.js';
import type { PastTurn } from '../workers/past-turns.js';
import { bootHarness, offlineFront } from './fixture.js';
import { sendsGrant } from './room-when.js';
import { createWhenPreview, firesIn, pastLines, tried, type Past } from './when-preview.js';

const RULE = 'when any agent stops on an API error, say continue';

const turn = (how: PastTurn['how'], next: string, cli: PastTurn['cli'] = 'codex'): PastTurn => ({ cli, how, next, at: 0 });
const PAST: Past = { turns: [turn('failed', 'Continue.'), turn('failed', 'what broke?'), turn('done', 'continue'), turn('failed', 'continue', 'gemini')], read: ['codex', 'gemini'] };

type Card = { readonly text: string; readonly options: readonly string[] };

/** A repo whose cards are answered, in order, with `answers` — and the cards it raised. */
const world = (answers: readonly string[], past: Past = PAST) => {
  const h = bootHarness();
  const cards: Card[] = [];
  const left = [...answers];
  const asker = { ask: (text: string, options: readonly string[]) => { cards.push({ text, options }); return Promise.resolve(left.shift() ?? ''); } };
  const preview = createWhenPreview({ bus: h.bus, asker, store: h.store, curator: h.curator, past: () => Promise.resolve(past) });
  return { ...h, cards, preview };
};

const ruleIds = (w: ReturnType<typeof world>): readonly number[] => {
  const rows = w.store.byKind('rule', '');
  return rows.ok ? rows.value.map((m) => m.id) : [];
};

/** RULE typed in a repo whose cards are answered with `answers`, once its two cards are up. */
const typedRule = async (answers: readonly string[]): Promise<ReturnType<typeof world>> => {
  const w = world(answers);
  keep(w.curator, { text: RULE, source: 'turn:1' });
  await vi.waitFor(() => {
    expect(w.cards).toHaveLength(2);
  });
  return w;
};

const sends = (w: ReturnType<typeof world>, id: number): boolean => {
  const g = w.store.matchGrant({ ...sendsGrant(id), repo: '', now: Date.now() });
  return g.ok && g.value !== null;
};

describe('what the past says', () => {
  it('counts the turns the rule would have fired at, and those you answered with its words', () => {
    expect(tried({ who: '', moment: 'failed', words: 'continue' }, PAST.turns)).toEqual({ fired: 3, same: 2 });
    expect(tried({ who: 'codex', moment: 'failed', words: 'continue' }, PAST.turns)).toEqual({ fired: 2, same: 1 });
    expect(tried({ who: '', moment: 'done', words: 'go ahead' }, PAST.turns)).toEqual({ fired: 1, same: 0 });
  });

  it('says it in the card’s words — or that there was nothing to try it on, or that it would not have fired', () => {
    const span = { since: Date.parse('2026-07-09T12:00:00'), now: Date.parse('2026-10-07T12:00:00') };
    expect(pastLines(4, { who: '', moment: 'failed', words: 'continue' }, PAST, span)).toBe('m4 tried on your past · codex, gemini · 2026-07-09 – 2026-10-07\nit would have fired 3× · you typed “continue” 2× of them (67%)');
    expect(pastLines(4, { who: 'gemini', moment: 'done', words: 'go ahead' }, PAST, span)).toBe('m4 would not have fired once in your past · gemini · 2026-07-09 – 2026-10-07');
    expect(pastLines(4, { who: 'pi', moment: 'failed', words: 'continue' }, PAST, span)).toBe('m4: none of pi’s sessions on this machine to try it on');
    expect(pastLines(4, { who: '', moment: 'failed', words: 'continue' }, { turns: [], read: [] }, span)).toBe('m4: none of your agents’ sessions on this machine to try it on');
  });
});

describe('where it fires', () => {
  it('says the shorter way, and nothing where every agent can', () => {
    expect(firesIn({ can: ['codex', 'gemini'], cannot: ['amp'] })).toBe('it fires in every agent but amp');
    expect(firesIn({ can: ['grok'], cannot: ['codex', 'gemini'] })).toBe('it can fire only in grok');
    expect(firesIn({ can: ['codex'], cannot: [] })).toBe('');
  });

  it('says a rule that can never fire would not: no agent of its name, or one whose hooks never tell its moment', async () => {
    const never = [
      ['when codex stops on an API error, say continue', 'codex’s own hooks never say its turn failed on an API error'],
      ['when nobody-here finishes, say hi', 'no agent here is called “nobody-here”'],
    ] as const;
    for (const [line, why] of never) {
      const w = world(['drop it']);
      keep(w.curator, { text: line, source: 'turn:1' });
      await vi.waitFor(() => {
        expect(w.cards).toHaveLength(1);
      });
      expect(w.cards[0]?.text.replace(/^m\d+ /u, '')).toBe(`would never fire: ${why}`);
      expect(w.cards[0]?.options).toEqual(['drop it', 'keep it']);
      await vi.waitFor(() => {
        expect(ruleIds(w)).toEqual([]);
      });
    }
  });
});

describe('the card', () => {
  it('asks before it reads, then lets the rule send on your word', async () => {
    const w = await typedRule(['try it', 'send it for me']);
    expect(w.cards[0]?.options).toEqual(['try it', 'always try', 'not now']);
    expect(w.cards[1]?.text).toContain('it would have fired 3× · you typed “continue” 2× of them (67%)');
    expect(w.cards[1]?.text).toMatch(/\nit can fire only in [\w ,-]*grok[\w ,-]*\nhow should m\d+ act\?$/u);
    expect(w.cards[1]?.options).toEqual(['draft it, I send', 'send it for me', 'drop it']);
    await vi.waitFor(() => { expect(sends(w, ruleIds(w)[0] ?? 0)).toBe(true); });
  });

  it('asks once for always, and never again; a draft leaves the rule as kept', async () => {
    const w = await typedRule(['always try', 'draft it, I send', 'draft it, I send']);
    keep(w.curator, { text: 'when codex finishes a turn, say run the tests', source: 'turn:2' });
    await vi.waitFor(() => { expect(w.cards).toHaveLength(3); });
    expect(w.cards[2]?.options).toEqual(['draft it, I send', 'send it for me', 'drop it']);
    expect(ruleIds(w).some((id) => sends(w, id))).toBe(false);
  });

  it('reads nothing when you say not now, and forgets the rule when you drop it', async () => {
    const w = await typedRule(['not now', 'drop it']);
    expect(w.cards[1]?.text).toMatch(/^m\d+ is kept, not tried on your past\n/u);
    await vi.waitFor(() => { expect(ruleIds(w)).toEqual([]); });
  });

  it('gets no card for a line you did not type', async () => {
    const w = world([]);
    keep(w.curator, { text: RULE, source: 'import:AGENTS.md' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(w.cards).toEqual([]);
    w.preview.stop();
  });
});

describe('in a booted daemon', () => {
  it('keeps a when-rule the chat model remembers in a turn, says what it does, and its cards set how it acts', async () => {
    const booted = await offlineFront();
    const said = await remember.invoke({ text: RULE, kind: 'rule' }, toolCtx(booted.repo, booted));
    // Said with no place, it stays in its project (task row 97).
    expect(said.ok && said.value).toMatch(/^kept m\d+ for \S+: when any agent stops on an API error, say continue — when an agent’s turn fails on an API error, briefy puts “continue” in its prompt for you to send/u);
    const card = async (text: RegExp): Promise<string> => {
      let id = '';
      await vi.waitFor(() => {
        id = booted.asker.pending().find((q) => text.test(q.text))?.questionId ?? '';
        expect(id).not.toBe('');
      });
      return id;
    };
    booted.asker.answer(await card(/on your past first\?/u), 'not now');
    booted.asker.answer(await card(/is kept, not tried on your past/u), 'send it for me');
    const rows = booted.store.byKind('rule');
    const rule = (rows.ok ? rows.value : []).find((m) => m.text === RULE);
    await vi.waitFor(() => {
      const g = booted.store.matchGrant({ ...sendsGrant(rule?.id ?? 0), repo: booted.repo, now: Date.now() });
      expect(g.ok && g.value !== null).toBe(true);
    });
    await booted.stop();
  });
});
