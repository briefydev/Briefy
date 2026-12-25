import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { RepoSummary } from './repo-rows.js';
import { CUT_OFF } from '../core/cut-off.js';
import { phoneAttaches } from './phone-attach.js';
import type { Route } from './serve.js';

const row = (repo: string, o: { readonly attached: boolean }): RepoSummary => ({ repo, name: repo, attached: o.attached, tasks: 0, counts: { inbox: 0, running: 0, 'needs you': 0, ready: 0, done: 0, failed: 0 }, branch: 'main', parent: '~', git: 'repo' });

/** A router that answers only in the repos attached so far, as `serve.ts` does. */
const fixture = (rows: readonly RepoSummary[]): { readonly route: Route; readonly woke: string[] } => {
  const on = new Set(rows.filter((r) => r.attached).map((r) => r.repo));
  const woke: string[] = [];
  const inner: Route = (method, params) => () => {
    const repo = isObject(params) && typeof params['repo'] === 'string' ? params['repo'] : '';
    return Promise.resolve(on.has(repo) ? ok(`${method} in ${repo}`) : err(`no repo attached at ${repo}`));
  };
  const attach = (repo: string): Promise<ReturnType<typeof ok<string>>> => {
    woke.push(repo);
    on.add(repo);
    return Promise.resolve(ok(repo));
  };
  return { route: phoneAttaches(inner, { rows: () => ok(rows), attach }), woke };
};

describe('a phone reaches every project its Mac lists', () => {
  it('attaches a listed project at rest before the call runs there, and only once it is asked for', async () => {
    const { route, woke } = fixture([row('/a', { attached: true }), row('/b', { attached: false })]);
    expect(await route('board.list', { repo: '/a' })?.({ repo: '/a' })).toEqual(ok('board.list in /a'));
    expect(woke).toEqual([]);
    expect(await route('board.list', { repo: '/b' })?.({ repo: '/b' })).toEqual(ok('board.list in /b'));
    expect(woke).toEqual(['/b']);
  });

  it('runs no call of a phone cut off while its project was attached', async () => {
    const { route } = fixture([row('/b', { attached: false })]), phone = new AbortController();
    const asked = route('board.list', { repo: '/b' })?.({ repo: '/b' }, phone.signal);
    phone.abort();
    expect(await asked).toEqual(err(CUT_OFF));
  });

  it('never attaches a path the Mac does not list', async () => {
    const { route, woke } = fixture([row('/a', { attached: true })]);
    expect(await route('board.list', { repo: '/etc' })?.({ repo: '/etc' })).toEqual(err('no repo attached at /etc'));
    expect(woke).toEqual([]);
  });
});
