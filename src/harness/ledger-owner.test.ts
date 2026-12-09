// Part D of the owner's 2026-10-17 goal ("I want briefy to manage its chat smarter than you"): the owner sees the
// conversation's ledger with `/ledger` (and `/ledger all` the closed items), strikes an item or corrects it in words,
// and the next turn reads the corrected ledger (`front-session.test.ts`).
import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { observe, quietWorker } from '../evals/kit.js';
import { forRepo } from '../memory/store-repo.js';
import type { Once } from './answerer.js';
import { recordedHarness, type TestHarness } from './fixture.js';
import { handlersFor } from './handlers.js';
import { createLedger, ledgerOf } from './ledger.js';
import { ledgerSaid } from './ledger-owner.js';
import { answeredTurn, notedDecision as noted } from './turn-fixture.js';

/** A recorded harness with the ledger kept on it, as the daemon keeps it. */
const world = (): TestHarness => {
  const h = recordedHarness();
  createLedger({ bus: h.bus, store: h.store, folder: '', door: vi.fn<Once>(() => Promise.resolve(ok('{}'))) });
  return h;
};

const said = (h: TestHarness, ...words: string[]): ReturnType<typeof ledgerSaid> => ledgerSaid({ store: h.store, bus: h.bus, folder: '' }, words);
const text = (r: ReturnType<typeof ledgerSaid>): string => (r.ok ? r.value : `refused: ${r.error}`);

describe('/ledger', () => {
  it('says the ledger holds nothing yet, open or closed, never a blank answer', () => {
    const h = world();
    expect(said(h)).toEqual(ok(expect.stringContaining('the ledger holds nothing open yet')));
    expect(text(said(h))).toContain('/ledger all shows the closed ones');
    expect(text(said(h, 'all'))).toMatch(/nothing open yet[\s\S]*\nnothing in it is closed yet$/u);
  });

  it('lists the open items by number, oldest first, and the closed ones only on /ledger all', () => {
    const h = world();
    const db = noted(h, 'use sqlite', 'Which database?');
    const tabs = noted(h, 'use tabs');
    h.bus.emit({ type: 'ledger.marked', item: tabs, status: 'done', by: null });
    const fact = h.bus.emit({ type: 'ledger.noted', kind: 'fact', words: 'the CI runs on Linux only', about: '', turn: 1, from: 'chat', ref: '' })?.seq;
    const open = text(said(h));
    expect(open).toContain(`- #${String(db)} decision: use sqlite (on: Which database?)\n- #${String(fact)} fact: the CI runs on Linux only\n`);
    expect(open).not.toContain('use tabs');
    expect(text(said(h, 'all'))).toMatch(new RegExp(`fact: the CI runs on Linux only\nclosed:\n- #${String(tabs)} decision: use tabs — done$`, 'u'));
  });

  it('strikes an item out of the open ledger and keeps it among the closed ones', () => {
    const h = world();
    const db = noted(h, 'use sqlite');
    const kept = noted(h, 'ship on Friday');
    expect(said(h, 'strike', `#${String(db)}`)).toEqual(ok(expect.stringContaining(`struck #${String(db)}`)));
    expect(ledgerOf(h.store, '').filter((i) => i.status === 'open').map((i) => i.id)).toEqual([kept]);
    expect(text(said(h))).not.toContain('use sqlite');
    expect(text(said(h, 'all'))).toContain(`closed:\n- #${String(db)} decision: use sqlite — struck`);
    expect(said(h, 'strike', String(db))).toEqual(err(expect.stringContaining(`#${String(db)} is not open`)));
  });

  it('keeps a correction in the owner’s own words, in the old item’s place', () => {
    const h = world();
    const db = noted(h, 'use sqlite', 'Which database?');
    const r = said(h, 'correct', String(db), 'use', 'postgres,', 'not', 'sqlite');
    const [old, now] = ledgerOf(h.store, '');
    expect(now).toEqual(expect.objectContaining({ kind: 'decision', words: 'use postgres, not sqlite', about: 'Which database?', from: 'owner', status: 'open' }));
    expect(old).toEqual(expect.objectContaining({ id: db, status: 'superseded', by: now?.id }));
    expect(r).toEqual(ok(`#${String(db)} now reads, as #${String(now?.id)}: use postgres, not sqlite — the next turn reads it so`));
    expect(text(said(h, 'all'))).toContain(`- #${String(db)} decision: use sqlite (on: Which database?) — superseded by #${String(now?.id)}`);
  });

  it('refuses what it cannot use, and changes nothing', () => {
    const h = world();
    const db = noted(h, 'use sqlite');
    const before = ledgerOf(h.store, '');
    const refused = [['strike'], ['strike', 'x'], ['strike', String(db), String(db)], ['strike', '999'], ['correct', String(db)], ['correct', String(db), ' '], ['correct', '999', 'use postgres'], ['all', 'now'], ['forget', String(db)]];
    for (const words of refused) expect(said(h, ...words).ok, words.join(' ')).toBe(false);
    expect(text(said(h, 'correct', String(db)))).toContain(`usage: /ledger correct ${String(db)} <words>`);
    expect(text(said(h, 'forget'))).toContain('no /ledger forget');
    expect(ledgerOf(h.store, '')).toEqual(before);
  });

  it('refuses an item of another folder, and leaves both folders’ ledgers as they were', () => {
    const { bus, store } = recordedHarness();
    const [a, b] = [{ bus: bus.forRepo('/a'), store: forRepo(store, '/a'), folder: '/a' }, { bus: bus.forRepo('/b'), store: forRepo(store, '/b'), folder: '/b' }];
    noted(a, 'use sqlite');
    const theirs = noted(b, 'use tabs');
    const before = [ledgerOf(a.store, '/a'), ledgerOf(b.store, '/b')];
    expect(before.map((l) => l.length)).toEqual([1, 1]);
    expect(ledgerSaid(a, ['strike', String(theirs)])).toEqual(err(expect.stringContaining(`#${String(theirs)} is not open`)));
    expect(ledgerSaid(a, ['correct', String(theirs), 'use spaces']).ok).toBe(false);
    expect([ledgerOf(a.store, '/a'), ledgerOf(b.store, '/b')]).toEqual(before);
  });

  it('is never kept as a decision of the conversation, as a command that acts is', () => {
    const h = world();
    const db = noted(h, 'use sqlite');
    answeredTurn(h.bus, { turnId: 'c1', kind: 'command', input: `/ledger strike ${String(db)}`, said: 'struck' });
    answeredTurn(h.bus, { turnId: 'c2', kind: 'command', input: '/merge 12', said: 'merged' });
    expect(ledgerOf(h.store, '').map((i) => i.words)).toEqual(['use sqlite', '/merge 12']);
  });

  it('ends its turn either way, typed at the door: done when it answered, an error when it refused', async () => {
    const { b, seen } = await observe(quietWorker());
    const run = handlersFor(b).handlers.get('turn.run');
    const listed = await run?.({ input: '/ledger' });
    const refused = await run?.({ input: '/ledger strike 999' });
    const empty: unknown = expect.stringContaining('the ledger holds nothing open yet');
    expect(listed).toEqual(ok(expect.objectContaining({ text: empty })));
    expect(refused).toEqual(err(expect.stringContaining('#999 is not open')));
    expect(seen.filter((e) => e.type === 'turn.done' || e.type === 'turn.error').map((e) => e.type)).toEqual(['turn.done', 'turn.error']);
    await b.stop();
  });
});
