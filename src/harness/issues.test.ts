// Issues in, merged PRs out (`issues.ts`): an issue labelled `briefy` is filed as work once, answered on the issue, and
// its PR closes it.
import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import type { Gh } from './gh.js';
import { issueRef, takeIssues } from './issues.js';
import { proofBody } from './pr-body.js';
import { bootHarness } from './fixture.js';

describe('an issue labelled briefy', () => {
  it('is filed once through the front’s door and answered on the issue — never taken twice', async () => {
    const comments: string[] = [];
    const gh: Gh = (_cwd, args): Promise<Result<string, string>> => {
      if (args[0] === 'issue' && args[1] === 'list') return Promise.resolve(ok(JSON.stringify([{ number: 12, title: 'Add a dark mode toggle', body: 'On the settings page.' }])));
      // As gh writes it: `<` escaped, which a text search for the mark never matched.
      if (args[0] === 'api') return Promise.resolve(ok(JSON.stringify(comments).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')));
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
