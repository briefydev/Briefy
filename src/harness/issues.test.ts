// Issues in, merged PRs out (`issues.ts`): an issue labelled `briefy` is filed as work once, answered on the issue, and
// its PR closes it.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Gh } from './gh.js';
import { issueRef, takeIssues } from './issues.js';
import { proofBody } from './pr-body.js';
import { recordedHarness } from './fixture.js';

/** The comments as `gh api --paginate --slurp` gives them: GitHub's pages of 30, `<` escaped as gh writes it. */
const paged = (comments: readonly string[]): string =>
  JSON.stringify(Array.from({ length: Math.ceil(comments.length / 30) }, (_, i) => comments.slice(i * 30, i * 30 + 30).map((body) => ({ body })))).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');

/** One open issue labelled briefy, its comments read every page; `posted` is what a new comment adds, or why it failed. */
const oneIssue = (issue: { readonly title: string; readonly body: string }, comments: string[], posted: (body: string) => Result<readonly string[], string> = (body) => ok([body])): Gh => (_cwd, args) => {
  if (args[0] === 'issue' && args[1] === 'list') return Promise.resolve(ok(JSON.stringify([{ number: 12, ...issue }])));
  if (args[0] === 'api') return Promise.resolve(ok(args.includes('--paginate') ? paged(comments) : '[]'));
  if (args[0] === 'issue' && args[1] === 'comment') {
    const added = posted(args[args.indexOf('--body') + 1] ?? '');
    if (!added.ok) return Promise.resolve(added);
    comments.push(...added.value);
  }
  return Promise.resolve(ok(''));
};

/** The lines filed over two looks, with the config at `config` where one is given. */
/** The lines filed, each followed by the line its PR closes the issue with. */
const filedOver = async (gh: Gh, ack: string, config?: string): Promise<readonly string[]> => {
  const filed: string[] = [];
  const taker = takeIssues({ gh, cwd: '/r', file: () => (line, said) => { filed.push(`${line}\n${said.closes}`); return Promise.resolve(ack); }, everyMs: 3_600_000, ...(config === undefined ? {} : { config }) });
  await taker.tick();
  await taker.tick();
  taker.stop();
  return filed;
};

describe('an issue labelled briefy', () => {
  it('is not taken again on a busy issue, where its mark is past the first page of comments', async () => {
    const gh = oneIssue({ title: 'Busy', body: '' }, [], (body) => ok([...Array.from({ length: 40 }, (_, i) => `+1 from teammate ${String(i)}`), body]));
    expect(await filedOver(gh, '→ implement #7: Busy')).toHaveLength(1);
  });

  it('is not taken where the intake is off, everywhere or in this repo alone, and is where it is on', async () => {
    const config = join(await mkdtemp(join(tmpdir(), 'briefy-issues-')), 'config.json');
    const issue = { title: 'Off', body: '' };
    for (const off of [{ off: ['issues'] }, { issuesOff: ['/r'] }]) {
      await writeFile(config, JSON.stringify(off));
      expect(await filedOver(oneIssue(issue, []), '→ implement #7', config), JSON.stringify(off)).toEqual([]);
    }
    await writeFile(config, JSON.stringify({ issuesOff: ['/elsewhere'] }));
    expect(await filedOver(oneIssue(issue, []), '→ implement #7', config)).toHaveLength(1);
  });

  it('files nothing where its “on it” mark could not be posted', async () => {
    const gh = oneIssue({ title: 'Read-only token', body: '' }, [], () => err('HTTP 403: Resource not accessible by integration'));
    expect(await filedOver(gh, '→ implement #7')).toEqual([]);
  });

  // An issue's words past 4,000 characters were dropped with nothing said.
  it('is filed with how much of a long body is shown and the command that has the rest', async () => {
    const body = `${'a requirement on its own line\n'.repeat(133)}${'x'.repeat(8)}😀 and the last requirement`;
    const [filed] = await filedOver(oneIssue({ title: 'Long', body }, []), '→ implement #7');
    expect(filed).toContain(`\n[3930 of ${String(body.length)} characters shown; the rest: gh issue view 12]\n\n${issueRef(12)}`);
    expect(filed?.isWellFormed()).toBe(true);
  });

  it('is filed once through the front’s door and answered on the issue — never taken twice', async () => {
    const comments: string[] = [];
    const filed = await filedOver(oneIssue({ title: 'Add a dark mode toggle', body: 'On the settings page.' }, comments), '→ implement #7: Add a dark mode toggle; On the settings page.; GitHub issue #12');
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain('Add a dark mode toggle');
    expect(filed[0]).toContain(issueRef(12));
    expect(filed[0]?.endsWith('\nCloses #12')).toBe(true);
    expect(comments.map((c) => c.split(' <!--')[0])).toEqual(['On it — Briefy is working on this; its pull request will close this issue.', '→ implement #7: Add a dark mode toggle']);
  });

  it('gives its PR the Closes line its filing carries, never one the words of a brief name', () => {
    const h = recordedHarness();
    const brief = `Fix the crash on save\n\nSame root cause as\n${issueRef(3)}\n\n${issueRef(41)}`;
    const filed = (id: string, closes?: string): void => {
      if (!h.store.ensureTask(id, brief, 'implement').ok) throw new Error('no task row');
      h.bus.emit({ type: 'task.created', taskId: id, brief, compiled: null, ...(closes === undefined ? {} : { closes }) });
    };
    filed('7', 'Closes #41');
    filed('8');
    const body = proofBody(h.store, { id: '7', brief, summary: 'Fixed it.' });
    expect([body.startsWith('Closes #41'), body.includes('Closes #3')]).toEqual([true, false]);
    expect(proofBody(h.store, { id: '8', brief, summary: 'Fixed it.' })).not.toContain('Closes #');
  });
});
