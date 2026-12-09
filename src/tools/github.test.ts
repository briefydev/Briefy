import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Gh } from '../harness/gh.js';
import { toolCtx } from './fixture.js';
import { githubWith, wordsOf } from './github.js';

const PR = { number: 142, title: 'Proposal: NCRE — Northwind Composition Reasoning Engine', url: 'https://github.com/northwind-labs/northwind-dev-fund/pull/142', state: 'open', repository: { nameWithOwner: 'northwind-labs/northwind-dev-fund' }, isPullRequest: true, updatedAt: '2026-09-24T12:56:44Z', commentsCount: 3 };

/** A `gh` that answers searches by the words it is handed, and records every line and its options. */
const fakeGh = (answer: (args: readonly string[]) => Result<string, string>): { readonly gh: Gh; readonly lines: string[][]; readonly timeouts: (number | undefined)[] } => {
  const lines: string[][] = [];
  const timeouts: (number | undefined)[] = [];
  return { lines, timeouts, gh: (_cwd, args, o) => { lines.push([...args]); timeouts.push(o?.timeoutMs); return Promise.resolve(answer(args)); } };
};
const call = async (g: Gh, input: Record<string, unknown>): Promise<Result<unknown, string>> => githubWith(g).invoke(input, toolCtx());

describe('github, as the user (2026-09-24: the Northwind proposal was their own PR)', () => {
  it('searches the meaningful words of the line, the user\'s own, and finds the PR — every gh line on a timeout', async () => {
    expect(wordsOf('i have submitted a proposal for northwind dev fund 2.0, check the status')).toEqual(['proposal', 'northwind', 'dev', 'fund']);
    const f = fakeGh(() => ok(JSON.stringify([PR])));
    const got = await call(f.gh, { mine: 'northwind dev fund 2.0 proposal' });
    expect(got).toEqual({ ok: true, value: { matched: 'all the words', items: [{ repo: 'northwind-labs/northwind-dev-fund', number: 142, title: PR.title, url: PR.url, state: 'open', pr: true, updated: PR.updatedAt, comments: 3 }] } });
    expect(f.lines[0]).toEqual(['search', 'issues', 'northwind', 'dev', 'fund', 'proposal', '--author', '@me', '--include-prs', '--sort', 'updated', '--limit', '10', '--json', 'number,title,url,state,repository,isPullRequest,updatedAt,commentsCount']);
    expect(f.timeouts[0]).toBe(20_000);
  });

  it('falls back to any of the words, then to the user\'s most recent — GitHub\'s search wants every word', async () => {
    const any = fakeGh((args) => ok(JSON.stringify(args.includes('OR') ? [PR] : [])));
    const byAny = await call(any.gh, { mine: 'northwind grants 2026' });
    expect(byAny.ok && JSON.stringify(byAny.value)).toContain('any of the words');
    expect(any.lines[1]?.slice(2, 7)).toEqual(['northwind', 'OR', 'grants', 'OR', '2026']);
    const recent = fakeGh((args) => ok(JSON.stringify(args.includes('--limit') && args[args.indexOf('--limit') + 1] === '20' ? [PR] : [])));
    const byRecent = await call(recent.gh, { mine: 'nothing matches this' });
    expect(byRecent.ok && JSON.stringify(byRecent.value)).toContain('the most recently updated');
    expect(recent.lines.at(-1)?.slice(0, 4)).toEqual(['search', 'issues', '--author', '@me']);
  });

  it('reads one PR or issue by its URL — its comments, its reviews and the comments on its lines, as one timeline, the latest last', async () => {
    const view = '{"number":142,"state":"OPEN","review":"REVIEW_REQUIRED","said":[{"author":"github-actions","at":"2026-09-22T11:49:16Z","kind":"comment","body":"Dev Fund 2.0"},{"author":"sam-dev","at":"2026-09-24T12:34:46Z","kind":"comment","body":"could one of you review it?"}]}';
    const lines = '[{"author":"hrischuk-da","at":"2026-09-24T12:49:21Z","kind":"review comment","file":"ccre.md","body":"3-4 months early"}]';
    const f = fakeGh((args) => ok(args[0] === 'api' ? lines : view));
    const got = await call(f.gh, { read: PR.url });
    expect(got).toEqual({ ok: true, value: { number: 142, state: 'OPEN', review: 'REVIEW_REQUIRED', said: 3, latest: [
      { author: 'github-actions', at: '2026-09-22T11:49:16Z', kind: 'comment', body: 'Dev Fund 2.0' },
      { author: 'sam-dev', at: '2026-09-24T12:34:46Z', kind: 'comment', body: 'could one of you review it?' },
      { author: 'hrischuk-da', at: '2026-09-24T12:49:21Z', kind: 'review comment', file: 'ccre.md', body: '3-4 months early' },
    ] } });
    expect(f.lines[0]?.slice(0, 3)).toEqual(['pr', 'view', PR.url]);
    expect(f.lines[1]?.slice(0, 2)).toEqual(['api', 'repos/northwind-labs/northwind-dev-fund/pulls/142/comments']);
    // An issue has no lines to comment on: one read.
    await call(f.gh, { read: 'https://github.com/o/r/issues/7' });
    expect(f.lines[2]?.slice(0, 3)).toEqual(['issue', 'view', 'https://github.com/o/r/issues/7']);
    expect(f.lines).toHaveLength(3);
    expect((await call(f.gh, { read: 'https://www.northwind.example/' })).ok).toBe(false);
    expect(f.lines).toHaveLength(3);
  });

  it('takes one of mine or read, and says gh\'s own reason when it fails', async () => {
    const f = fakeGh(() => err('gh: not logged in — run gh auth login'));
    expect(await call(f.gh, {})).toEqual({ ok: false, error: 'github takes one of mine or read' });
    expect(await call(f.gh, { mine: 'x', read: PR.url })).toEqual({ ok: false, error: 'github takes one of mine or read' });
    expect(await call(f.gh, { mine: 'northwind' })).toEqual({ ok: false, error: 'gh: not logged in — run gh auth login' });
  });
});
