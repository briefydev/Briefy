import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Gh } from '../harness/gh.js';
import { toolCtx } from './fixture.js';
import { githubWith, wordsOf } from './github.js';
import { z } from 'zod';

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
    expect(f.lines[0]).toEqual(['search', 'issues', 'northwind', 'dev', 'fund', 'proposal', '--author', '@me', '--include-prs', '--sort', 'updated', '--limit', '11', '--json', 'number,title,url,state,repository,isPullRequest,updatedAt,commentsCount']);
    expect(f.timeouts[0]).toBe(20_000);
  });

  it('falls back to any of the words, then to the user\'s most recent — GitHub\'s search wants every word', async () => {
    const any = fakeGh((args) => ok(JSON.stringify(args.includes('OR') ? [PR] : [])));
    const byAny = await call(any.gh, { mine: 'northwind grants 2026' });
    expect(byAny.ok && JSON.stringify(byAny.value)).toContain('any of the words');
    expect(any.lines[1]?.slice(2, 7)).toEqual(['northwind', 'OR', 'grants', 'OR', '2026']);
    const recent = fakeGh((args) => ok(JSON.stringify(args.includes('--limit') && args[args.indexOf('--limit') + 1] === '21' ? [PR] : [])));
    const byRecent = await call(recent.gh, { mine: 'nothing matches this' });
    expect(byRecent.ok && JSON.stringify(byRecent.value)).toContain('the most recently updated');
    expect(recent.lines.at(-1)?.slice(0, 4)).toEqual(['search', 'issues', '--author', '@me']);
  });

  it('reads one PR or issue by its URL — its comments, its reviews and the comments on its lines, as one timeline, the latest last', async () => {
    const view = '{"number":142,"state":"OPEN","review":"REVIEW_REQUIRED","said":[{"author":"github-actions","at":"2026-09-22T11:49:16Z","kind":"comment","body":"Dev Fund 2.0"},{"author":"sam-dev","at":"2026-09-24T12:34:46Z","kind":"comment","body":"could one of you review it?"}]}';
    const lines = '[[{"user":{"login":"hrischuk-da"},"created_at":"2026-09-24T12:49:21Z","path":"ccre.md","body":"3-4 months early"}]]';
    const f = fakeGh((args) => ok(args[0] === 'api' ? lines : view));
    const got = await call(f.gh, { read: PR.url });
    expect(got).toEqual({ ok: true, value: { number: 142, state: 'OPEN', review: 'REVIEW_REQUIRED', said: 3, latest: [
      { author: 'github-actions', at: '2026-09-22T11:49:16Z', kind: 'comment', body: 'Dev Fund 2.0' },
      { author: 'sam-dev', at: '2026-09-24T12:34:46Z', kind: 'comment', body: 'could one of you review it?' },
      { author: 'hrischuk-da', at: '2026-09-24T12:49:21Z', kind: 'review comment', file: 'ccre.md', body: '3-4 months early' },
    ] } });
    expect(f.lines[0]?.slice(0, 3)).toEqual(['pr', 'view', PR.url]);
    expect(f.lines[1]).toEqual(['api', 'repos/northwind-labs/northwind-dev-fund/pulls/142/comments', '--paginate', '--slurp']);
    // An issue has no lines to comment on: one read.
    await call(f.gh, { read: 'https://github.com/o/r/issues/7' });
    expect(f.lines[2]?.slice(0, 3)).toEqual(['issue', 'view', 'https://github.com/o/r/issues/7']);
    expect(f.lines).toHaveLength(3);
    expect((await call(f.gh, { read: 'https://www.northwind.example/' })).ok).toBe(false);
    expect(f.lines).toHaveLength(3);
  });

  it('gives what the author wrote with the first page, and where the rest of it is', async () => {
    const body = `why ${'x'.repeat(2000)}`;
    const said = [{ author: 'a', at: '2026-09-01T00:00:00Z', kind: 'description', body }, { author: 'b', at: '2026-09-02T00:00:00Z', kind: 'comment', body: 'ok' }];
    const f = fakeGh((args) => ok(args[0] === 'api' ? '[[]]' : JSON.stringify({ number: 142, said })));
    const first = await call(f.gh, { read: PR.url });
    expect(first).toMatchObject({ ok: true, value: { description: body.slice(0, 1500), more_description: { from: 1, from_char: 1500 }, said: 2 } });
    const rest = await call(f.gh, { read: PR.url, from: 1, from_char: 1500 });
    expect(rest).toMatchObject({ ok: true, value: { latest: [{ kind: 'description', body: body.slice(1500) }] } });
    // Asked of GitHub for a PR and an issue alike.
    await call(f.gh, { read: 'https://github.com/o/r/issues/7' });
    expect(f.lines.filter((l) => l[1] === 'view').map((l) => l[l.indexOf('--json') + 1]?.split(',').includes('body'))).toEqual([true, true, true]);
  });

  // Only the newest five were ever shown, each cut at 1,500 characters, and comments on lines past the first page of 30
  // were never asked for: the status a person asked about was as often in what was left out.
  const LONG = `${'x'.repeat(1499)}😀${'y'.repeat(2000)}`;
  const SAID = Array.from({ length: 11 }, (_, i) => ({ author: 'a', at: `2026-09-${String(i + 10)}T00:00:00Z`, kind: 'comment', body: i === 10 ? LONG : `c${String(i)}` }));
  const ON_LINES = [Array.from({ length: 30 }, (_, i) => ({ user: { login: 'r' }, created_at: `2026-08-01T00:00:${String(i).padStart(2, '0')}Z`, path: 'a.ts', body: `l${String(i)}` })), [{ user: null, created_at: '2026-08-02T00:00:00Z', path: 'b.ts', body: 'on the second page' }]];
  const page = z.object({ said: z.number(), latest: z.array(z.object({ body: z.string(), more: z.object({ from: z.number(), from_char: z.number() }).optional() })), next: z.number().optional() });
  const reader = (): ((input: Record<string, unknown>) => Promise<z.infer<typeof page>>) => {
    const f = fakeGh((args) => ok(args[0] === 'api' ? JSON.stringify(ON_LINES) : JSON.stringify({ number: 142, said: SAID })));
    return async (input) => {
      const got = await call(f.gh, { read: PR.url, ...input });
      return page.parse(got.ok ? got.value : null);
    };
  };

  it('pages through everything said, the newest first, and reads every page of the comments on lines', async () => {
    const read = reader();
    const first = await read({});
    expect([first.said, first.latest.map((c) => c.body.length), first.next]).toEqual([42, [2, 2, 2, 2, 1499], 5]);
    const all: string[] = [];
    for (let shown = first; ; shown = await read({ from: shown.next })) {
      all.unshift(...shown.latest.map((c) => c.body));
      if (shown.next === undefined) break;
    }
    expect([all.length, all[0], all.includes('on the second page')]).toEqual([42, 'l0', true]);
  });

  it('goes on inside a comment longer than a page shows, from a cut that never falls inside an emoji', async () => {
    const read = reader();
    const parts: string[] = [];
    for (let more: Record<string, unknown> | undefined = {}; more !== undefined; ) {
      const newest = (await read(more)).latest.at(-1);
      parts.push(newest?.body ?? '');
      more = newest?.more;
    }
    expect([parts.map((p) => p.length), parts.join('') === LONG, parts.every((p) => p.isWellFormed())]).toEqual([[1499, 1500, 502], true, true]);
  });

  it('says when the comments on lines could not be read, and when a search matched more than it shows', async () => {
    const down = fakeGh((args) => (args[0] === 'api' ? err('HTTP 502') : ok(JSON.stringify({ number: 142, said: SAID }))));
    expect(await call(down.gh, { read: PR.url })).toMatchObject({ ok: true, value: { said: 11, unread: 'the comments on its lines could not be read — HTTP 502' } });
    const many = fakeGh(() => ok(JSON.stringify(Array.from({ length: 11 }, () => PR))));
    const got = await call(many.gh, { mine: 'northwind' });
    expect(got).toMatchObject({ ok: true, value: { more: 'only the 10 most recently updated are shown and more match — more words narrow it' } });
    expect(z.object({ items: z.array(z.unknown()) }).parse(got.ok ? got.value : null).items).toHaveLength(10);
  });

  it('takes one of mine or read, and says gh\'s own reason when it fails', async () => {
    const f = fakeGh(() => err('gh: not logged in — run gh auth login'));
    expect(await call(f.gh, {})).toEqual({ ok: false, error: 'github takes one of mine or read' });
    expect(await call(f.gh, { mine: 'x', read: PR.url })).toEqual({ ok: false, error: 'github takes one of mine or read' });
    expect(await call(f.gh, { mine: 'northwind' })).toEqual({ ok: false, error: 'gh: not logged in — run gh auth login' });
  });
});
