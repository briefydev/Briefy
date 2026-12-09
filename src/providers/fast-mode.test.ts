// The fast-mode card's prices (task row 63): read off the fetched list for the models the plan says serve fast mode,
// newest two first — on 2026-10-04 the very words typed by hand — and those typed words until anything has answered.
import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_CATALOG, setCatalog } from './catalog.js';
import { fastQuestion } from './fast-mode.js';
import { NO_PRICES, setPrices, type Price } from './prices.js';

/** What the card said when its prices were typed from the vendor's page (2026-09-25). */
const TYPED = 'Fast mode at low effort? Opus writes up to 2.5× faster, billed to your usage credits — not your plan — at $8/$40 per million tokens on Opus 5.5 ($10/$50 on Opus 5). It needs usage credits turned on (claude.ai → Settings → Usage). Asked once; `/effort` says what you chose.';

const priced = (input: number, output: number): Price => ({ provider: 'anthropic', usdPerMTok: { input: 4, cachedInput: 0.2, output: 20 }, maxOutput: 128_000, context: 1_000_000, fast: { input, output } });
const FAST = { efforts: ['low'], fast: true } as const;

afterEach(() => {
  setCatalog(EMPTY_CATALOG);
  setPrices(NO_PRICES);
});

describe('the fast-mode card', () => {
  it('says the typed prices until the plan and the price list have answered', () => {
    expect(fastQuestion()).toBe(TYPED);
  });

  it('reads them off the list for the models that serve fast mode, newest two first — the words typed by hand', () => {
    // `supportedModels()` on CLI 2.1.289 and models.dev, 2026-10-04: three serve fast mode, Sonnet does not.
    setCatalog({ ...EMPTY_CATALOG, facts: { 'claude-opus-4-8': FAST, 'claude-opus-5-5': FAST, 'claude-opus-5': FAST, 'claude-sonnet-5-5': { efforts: ['low'], fast: false } } });
    setPrices({ at: 'today', from: 'models.dev', models: { 'claude-opus-5-5': priced(8, 40), 'claude-opus-5': priced(10, 50), 'claude-opus-4-8': priced(10, 50), 'claude-sonnet-5-5': priced(4, 20) } });
    expect(fastQuestion()).toBe(TYPED);
  });

  it('a vendor’s next model and its price are the card’s with no edit here', () => {
    setCatalog({ ...EMPTY_CATALOG, facts: { 'claude-opus-6': FAST, 'claude-opus-5-5': FAST } });
    setPrices({ at: 'today', from: 'models.dev', models: { 'claude-opus-6': priced(6, 30), 'claude-opus-5-5': priced(8, 40) } });
    expect(fastQuestion()).toContain('at $6/$30 per million tokens on Opus 6 ($8/$40 on Opus 5.5).');
  });
});
