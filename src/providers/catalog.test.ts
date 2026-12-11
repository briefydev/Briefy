// The discovered catalog (2026-09-16): how a sign-in's own list folds onto the dated one, and how it survives a
// restart — the picker opens from the file, so the file has to say what the last refresh said, and no more.
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { EMPTY_CATALOG, keepCatalog, loadCatalog, mergeModels, newestOf } from './catalog.js';

describe('mergeModels — the dated list first, then what the sign-in offers beyond it', () => {
  it('keeps the dated order, appends the new ones in the order the sign-in gave, and never repeats a model', () => {
    expect(mergeModels(['a-5', 'b-5'], ['c-6', 'a-5', 'd-5', 'c-6'])).toEqual(['a-5', 'b-5', 'c-6', 'd-5']);
  });

  it('reads a dated or windowed id as the model it names, and lists a new one bare', () => {
    // A login answers `…-5-20251001` for `…-5` and `…-5[1m]` for the same model with a wider window: one row.
    expect(mergeModels(['x-4-5', 'y-5'], ['x-4-5-20251001', 'y-5[1m]', 'z-6[1m]'])).toEqual(['x-4-5', 'y-5', 'z-6']);
    // `x-5` and `x-5-1` are two models: only a date or a window is dropped (R20 review).
    expect(mergeModels(['x-5'], ['x-5-1'])).toEqual(['x-5', 'x-5-1']);
  });
});

// Task row 63: the dated lists named models, and a vendor's next one sat behind them until someone typed it in.
describe('newestOf — each typed slot is the newest of its line the sign-in offers', () => {
  /** The plan's own list on CLI 2.1.289, 2026-10-04. */
  const PLAN = ['claude-opus-5-5', 'claude-fable-5-1', 'claude-sonnet-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-5', 'claude-opus-5', 'claude-fable-5', 'claude-opus-4-8'];
  const TYPED = ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-fable-5', 'claude-haiku-4-5'];

  it('the newest of each line, the next newest where an earlier slot of the line took it, bare', () => {
    expect(newestOf(TYPED, PLAN)).toEqual(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-haiku-4-5']);
  });

  it('a vendor’s next model is its line’s slot with no edit; a line no longer offered leaves its slot out', () => {
    expect(newestOf(TYPED, ['claude-opus-6', ...PLAN.filter((m) => !m.includes('fable'))])).toEqual(['claude-opus-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5']);
  });

  it('the other vendor’s lines are named after the version: a luna slot is the newest luna', () => {
    expect(newestOf(['gpt-5.6-luna'], ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna', 'gpt-5.6-luna', 'gpt-5.5'])).toEqual(['gpt-6-luna']);
  });

  it('a sign-in that has never answered keeps the typed names', () => {
    expect(newestOf(TYPED, [])).toEqual(TYPED);
  });
});

describe('the catalog file under the daemon home', () => {
  let home = '';
  beforeAll(async () => {
    home = await tempDir();
  });
  afterAll(() => rm(home, { recursive: true, force: true }));

  it('what was kept is what is loaded, with the day it was asked', async () => {
    const file = join(home, 'kept.json');
    await keepCatalog(file, { at: '2026-09-16T01:00:00.000Z', families: { 'codex-thread': ['gpt-6-astra'], 'claude-session': [] } });
    expect(await loadCatalog(file)).toEqual({ at: '2026-09-16T01:00:00.000Z', families: { 'codex-thread': ['gpt-6-astra'], 'claude-session': [] } });
  });

  it('keeps the binary each CLI’s list came from, the file it was, a model’s retirement (row 63), and who refused a key', async () => {
    const file = join(home, 'bins.json');
    const facts = { 'gpt-5.5': { efforts: ['low'], fast: false, retires: { at: '2026-10-14T19:00:00Z', to: 'gpt-6.1-sol', by: 'codex-thread' } } };
    const kept = { at: '2026-10-04T04:26:44.349Z', families: { 'codex-thread': ['gpt-6.1-sol', 'gpt-5.5'] }, facts, bins: { codex: '/home/dev/bin/codex' }, stamps: { codex: '7:9154:1.5:2.5' }, refused: ['openai'] };
    await keepCatalog(file, kept);
    expect(await loadCatalog(file)).toEqual(kept);
  });

  it('no file, a broken file, or a family this build does not know: an empty catalog, never a failed boot', async () => {
    const file = join(home, 'absent.json');
    expect(await loadCatalog(file)).toEqual(EMPTY_CATALOG);
    await writeFile(file, '{not json');
    expect(await loadCatalog(file)).toEqual(EMPTY_CATALOG);
    await writeFile(file, JSON.stringify({ at: 'x', families: { 'some-future-family': ['m'], 'codex-thread': ['gpt-6-astra'] } }));
    expect(await loadCatalog(file)).toEqual({ at: 'x', families: { 'codex-thread': ['gpt-6-astra'] } });
    // A retirement in a shape this build does not read is no retirement — never a catalog that does not load.
    await writeFile(file, JSON.stringify({ at: 'x', families: { 'codex-thread': ['gpt-5.5'] }, facts: { 'gpt-5.5': { efforts: [], fast: false, retires: { at: null } } } }));
    expect(await loadCatalog(file)).toEqual({ at: 'x', families: { 'codex-thread': ['gpt-5.5'] }, facts: { 'gpt-5.5': { efforts: [], fast: false } } });
  });
});
