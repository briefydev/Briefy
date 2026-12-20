// Issues in, merged PRs out (`issues.ts`): an issue labelled `briefy` is filed as work once, answered on the issue, and
// its PR closes it.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Gh } from './gh.js';
import { issueRef, takeIssues } from './issues.js';
import { proofBody } from './pr-body.js';
import { bootHarness } from './fixture.js';

/** The comments as `gh api --paginate --slurp` gives them: GitHub's pages of 30. */
const paged = (comments: readonly string[]): readonly (readonly { body: string }[])[] =>
  Array.from({ length: Math.ceil(comments.length / 30) }, (_, i) => comments.slice(i * 30, i * 30 + 30).map((body) => ({ body })));

describe('an issue labelled briefy', () => {
  it('is not taken again on a busy issue, where its mark is past the first page of comments', async () => {
    const comments: string[] = [];
    const gh: Gh = (_cwd, args): Promise<Result<string, string>> => {
      if (args[0] === 'issue' && args[1] === 'list') return Promise.resolve(ok(JSON.stringify([{ number: 12, title: 'Busy', body: '' }])));
      if (args[0] === 'api') return Promise.resolve(ok(JSON.stringify(args.includes('--paginate') ? paged(comments) : paged(comments).slice(0, 1))));
      if (args[0] === 'issue' && args[1] === 'comment') comments.push(...Array.from({ length: 40 }, (_, i) => `+1 from teammate ${String(i)}`), args[args.indexOf('--body') + 1] ?? '');
      return Promise.resolve(ok(''));
    };
    const filed: string[] = [];
    const taker = takeIssues({ gh, cwd: '/r', file: () => (line) => { filed.push(line); return Promise.resolve('→ implement #7: Busy'); }, everyMs: 3_600_000 });
    await taker.tick();
    await taker.tick();
    taker.stop();
    expect(filed).toHaveLength(1);
  });

  it('files nothing where its “on it” mark could not be posted', async () => {
    const gh: Gh = (_cwd, args): Promise<Result<string, string>> => {
      if (args[0] === 'issue' && args[1] === 'list') return Promise.resolve(ok(JSON.stringify([{ number: 12, title: 'Read-only token', body: '' }])));
      if (args[0] === 'api') return Promise.resolve(ok('[]'));
      if (args[0] === 'issue' && args[1] === 'comment') return Promise.resolve(err('HTTP 403: Resource not accessible by integration'));
      return Promise.resolve(ok(''));
    };
    const filed: string[] = [];
    const taker = takeIssues({ gh, cwd: '/r', file: () => (line) => { filed.push(line); return Promise.resolve('→ implement #7'); }, everyMs: 3_600_000 });
    await taker.tick();
    taker.stop();
    expect(filed).toEqual([]);
  });

  it('is filed once through the front’s door and answered on the issue — never taken twice', async () => {
    const comments: string[] = [];
    const gh: Gh = (_cwd, args): Promise<Result<string, string>> => {
      if (args[0] === 'issue' && args[1] === 'list') return Promise.resolve(ok(JSON.stringify([{ number: 12, title: 'Add a dark mode toggle', body: 'On the settings page.' }])));
      // As gh writes it: `<` escaped, which a text search for the mark never matched.
      if (args[0] === 'api') return Promise.resolve(ok(JSON.stringify(paged(comments)).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')));
      if (args[0] === 'issue' && args[1] === 'comment') comments.push(args[args.indexOf('--body') + 1] ?? '');
      return Promise.resolve(ok(''));
    };
    const filed: string[] = [];
    const taker = takeIssues({ gh, cwd: '/r', file: () => (line) => { filed.push(line); return Promise.resolve('→ implement #7: Add a dark mode toggle; On the settings page.; GitHub issue #12'); }, everyMs: 3_600_000 });
    await taker.tick();
    await taker.tick();
    taker.stop();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain('Add a dark mode toggle');
    expect(filed[0]).toContain(issueRef(12));
    expect(comments.map((c) => c.split(' <!--')[0])).toEqual(['On it — Briefy is working on this; its pull request will close this issue.', '→ implement #7: Add a dark mode toggle']);
  });

  it('gives its PR a Closes line, so the merge closes the issue', () => {
    const h = bootHarness();
    const body = proofBody(h.store, { id: '7', brief: `Add a dark mode toggle\n\n${issueRef(12)}`, summary: 'Added it.' });
    expect(body.startsWith('Closes #12')).toBe(true);
  });
});
