// The effort dial: a word you chose here, or none — and with none, Briefy passes no effort to any CLI.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { offlineFront, turnText } from './fixture.js';
import { adapterOf, bootScripted, reportEvent } from '../evals/kit.js';
import { fixtureRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { commandNamed } from '../core/commands.js';
import { asEffort, EFFORTS, EFFORT_SAID, effortLine, legEffort, levelFor, OWN_SAID, wantsFast } from './effort.js';

describe('the dial', () => {
  it('fast mode only at low, and only once the owner said yes', () => {
    expect(wantsFast('low', 'yes')).toBe(true);
    expect(wantsFast('low', '')).toBe(false);
    expect(wantsFast('medium', 'yes')).toBe(false);
    expect(wantsFast(null, 'yes')).toBe(false);
  });

  it('reads a word it knows, and nothing else', () => {
    expect(asEffort(' Low ')).toBe('low');
    expect(asEffort('xhigh')).toBe('xhigh');
    expect(asEffort('MAX')).toBe('max');
    expect(asEffort('ultra')).toBeNull();
  });

  it('promises only how hard a model thinks: no review depth and no task size', () => {
    for (const said of [...Object.values(EFFORT_SAID), OWN_SAID]) expect(said).not.toMatch(/review|big task|small/u);
  });
});

describe('`/effort`', () => {
  // `medium` stood here unchosen and was passed to every worker, over the level set in the person's own CLI.
  it('starts with none chosen, takes a word, and `own` puts it back to none', async () => {
    const b = await offlineFront();
    expect(b.tasks.effort()).toBeNull();
    expect(turnText(await b.front.run('/effort'))).toBe(effortLine(null));
    expect(effortLine(null)).toContain(`effort own · ${OWN_SAID} · low = `);
    expect(turnText(await b.front.run('/effort xhigh'))).toBe(effortLine('xhigh'));
    expect(b.tasks.effort()).toBe('xhigh');
    expect(turnText(await b.front.run('/effort'))).toContain('effort xhigh · ');
    expect(effortLine('max')).toContain(`xhigh = ${EFFORT_SAID.xhigh} · max = ${EFFORT_SAID.max}`);
    expect(turnText(await b.front.run('/effort max'))).toBe(effortLine('max'));
    // A word that is no effort is a sentence to the router; the handler refuses it for a door that runs the line as it is.
    expect(await b.front.settings.line('/effort ultra')).toEqual({ ok: true, value: `usage: /effort low|medium|high|xhigh|max|own — ${effortLine('max')}` });
    expect(turnText(await b.front.run('/effort own'))).toBe(effortLine(null));
    expect(b.tasks.effort()).toBeNull();
  });

  it('the command list and help advertise every word', () => {
    const row = commandNamed('/effort');
    expect(row?.args).toBe(`[${[...EFFORTS, 'own'].join('|')}]`);
    // The one line stays short; every word is in what `/help /effort` shows under it.
    expect(row?.more).toContain('xhigh and max');
    expect(row?.more).toContain('own chooses none');
  });
});

describe('a level meets what the model takes', () => {
  it('the wanted level where it is offered, the nearest under it where not, and nothing where it takes none', () => {
    expect(levelFor('medium', ['low', 'medium', 'high'])).toBe('medium');
    expect(levelFor('high', ['low', 'medium'])).toBe('medium');
    expect(levelFor('low', ['medium', 'high'])).toBe('medium');
    expect(levelFor('medium', [])).toBeNull();
  });

  it('a model no provider has described is asked at the wanted level, never past high', () => {
    expect(levelFor('low', null)).toBe('low');
    expect(levelFor('xhigh', null)).toBe('high');
    expect(levelFor('max', null)).toBe('high');
  });

  it('xhigh and max where the model lists them; high where it offers neither; the nearest under it otherwise', () => {
    expect(levelFor('xhigh', ['low', 'medium', 'high', 'xhigh', 'max'])).toBe('xhigh');
    expect(levelFor('max', ['low', 'medium', 'high', 'xhigh', 'max'])).toBe('max');
    expect(levelFor('xhigh', ['low', 'medium', 'high'])).toBe('high');
    expect(levelFor('max', ['low', 'medium', 'high'])).toBe('high');
    expect(levelFor('max', ['low', 'medium', 'high', 'xhigh'])).toBe('xhigh');
  });
});

describe('one leg, as the runner tunes it (`legs.ts tuned`)', () => {
  afterEach(() => {
    setCatalog(EMPTY_CATALOG);
    vi.unstubAllEnvs();
  });

  it('the chosen word on every leg, whatever its role or its task’s size', () => {
    for (const chosen of ['low', 'medium', 'high'] as const) expect(legEffort(chosen, null)).toBe(chosen);
  });

  it('held to what the model’s provider said it takes: none for a small model that takes no effort', () => {
    setCatalog({ at: '2026-09-25', families: {}, facts: { 'vendor-small-4-5': { efforts: [], fast: false }, 'vendor-big-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], fast: true }, 'vendor-mid-5': { efforts: ['low', 'medium', 'high'], fast: false } } });
    // Read by its bare name: the dated id a login serves is the same row.
    expect(legEffort('high', 'vendor-small-4-5-20251001')).toBeNull();
    expect(legEffort('low', 'vendor-big-5-5')).toBe('low');
    expect(legEffort('max', 'vendor-big-5-5')).toBe('max');
    expect(legEffort('xhigh', 'vendor-mid-5')).toBe('high');
    expect(legEffort('max', null)).toBe('high');
  });

  // Counted at the worker: with none chosen the CLI is told no effort at all, so its own configured level stands.
  onHost('tells a worker no effort while none is chosen here, the chosen one once it is, and none again after `own`', async () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
    const tuned: (string | null)[] = [];
    const scripted = adapterOf(() => async function* () { yield await Promise.resolve(reportEvent('done')); });
    const b = await bootScripted({ ...scripted, spawn: (o) => ({ ...scripted.spawn(o), tune: ({ effort }) => { tuned.push(effort); return Promise.resolve(); } }) }, cwd);
    try {
      await b.runner?.run('1', 'add a route', 'implement');
      expect(tuned).toEqual([]);
      await b.tasks.setEffort('high', { askFast: false });
      await b.runner?.run('2', 'add a second route', 'implement');
      expect(tuned).toEqual(['high']);
      await b.tasks.setEffort(null);
      await b.runner?.run('3', 'add a third route', 'implement');
      expect(tuned).toEqual(['high']);
    } finally {
      await b.stop();
    }
  });
});
