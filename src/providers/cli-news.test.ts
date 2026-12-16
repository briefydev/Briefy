// What is new for the agents you run (`cli-news.ts`; the owner, 2026-12-13): each update and each new model said once.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import * as bins from './cli-bins.js';
import { cliNews, packageIn, ranApart, type CliRelease } from './cli-news.js';
import { onHost } from '../workers/jail-fixture.js';
import { OWNER, ownChildren } from '../workers/owned.js';

const ROWS: readonly CliRelease[] = [
  { name: 'Alpha', file: () => '/cli/alpha', update: 'alpha update', pkg: 'alpha' },
  { name: 'Beta', file: () => '/cli/beta', update: 'npm i -g beta', pkg: 'beta' },
  { name: 'Not here', file: () => null, update: 'gone update', pkg: 'gone' },
  { name: 'No releases page', file: () => '/cli/quiet', update: 'quiet update' },
];

/** The CLIs installed at 1.0.0 but Beta at 2.0.0, each release at 2.0.0, and one sign-in that lists `one`. */
const world = () => {
  const versions = new Map([['/cli/alpha', '1.0.0'], ['/cli/beta', '2.0.0'], ['/cli/quiet', '1.0.0']]);
  vi.spyOn(bins, 'cliVersion').mockImplementation((file) => Promise.resolve(ok(versions.get(file) ?? '')));
  const listed: { models: Record<string, readonly string[]> } = { models: { family: ['one'] } };
  const file = join(mkdtempSync(join(tmpdir(), 'briefy-news-')), 'agent-news.json'), updated: string[] = [];
  const open = (release = '2.0.0') => cliNews({
    rows: () => ROWS, models: () => listed.models, changed: () => undefined, file, latest: () => Promise.resolve(release),
    update: (b) => { updated.push(b.row.name); versions.set(b.file, b.to); return Promise.resolve(ok(undefined)); },
  });
  return { open, listed, updated };
};

afterEach(() => { vi.restoreAllMocks(); });

describe('what is new for the agents you run', () => {
  it('counts an installed CLI behind its release, says it once with its command, and again only at the next release', async () => {
    const w = world(), news = w.open();
    await news.look();
    expect(news.words()).toBe('1 agent update');
    expect((await news.told()).split('\n')[0]).toBe('Alpha 2.0.0 is out · you have 1.0.0 · alpha update');
    expect(news.words()).toBeNull();
    // A daemon started after reads what was said off the home.
    const later = w.open(), next = w.open('3.0.0');
    await later.look();
    expect(later.words()).toBeNull();
    await next.look();
    expect(next.words()).toBe('2 agent updates');
  });

  it('takes a sign-in’s first list as it is, and says a model it lists later once', async () => {
    const w = world(), news = w.open();
    await news.listed();
    expect(news.words()).toBeNull();
    w.listed.models = { family: ['one', 'two'], other: ['three'] };
    await news.listed();
    expect(news.words()).toBe('1 new model');
    expect(await news.told()).toBe('New models: two · /model picks one');
    // Gone from the list and back: not news again.
    w.listed.models = { family: ['one'] };
    await news.listed();
    w.listed.models = { family: ['one', 'two'] };
    await news.listed();
    expect(news.words()).toBeNull();
  });

  it('updates only the CLIs behind, and says what each runs now', async () => {
    const w = world(), news = w.open();
    expect(await news.updateAll()).toBe('Alpha updated: 1.0.0 → 2.0.0');
    expect([w.updated, news.words(), await news.updateAll()]).toEqual([['Alpha'], null, 'every agent installed here is on its latest release']);
  });

  // 2026-12-16: a restart half way through `npm i -g` stopped it with the old CLI moved aside and no new one in its place.
  onHost('runs an update no restart of the daemon stops: unmarked, in a group of its own, and says why one failed', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'briefy-update-')), 'update.log'), env = { PATH: process.env['PATH'] };
    ownChildren(env);
    expect(env).toHaveProperty(OWNER);
    expect(await ranApart(`echo "[$${OWNER}] $$ $(ps -o pgid= -p $$ | tr -d ' ')"`, env, log)).toEqual(ok(undefined));
    const [mark, pid, group] = readFileSync(log, 'utf8').trim().split(' ');
    expect([mark, group]).toEqual(['[]', pid]);
    expect(await ranApart('echo one; echo no room left >&2; exit 3', env, log)).toMatchObject({ ok: false, error: 'no room left' });
  });

  it('reads the package an npm command installs', () => {
    expect([packageIn('npm i -g @some/cli'), packageIn('some update')]).toEqual(['@some/cli', undefined]);
  });
});
