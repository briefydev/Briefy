// The repo the line asked for, made when it matters (`goal-publish.ts`): proof run 8's chat promised to publish after
// the scaffold and never did, and its rewrite of the goal no longer said "GitHub" — so the owner's own line decides.
import { describe, expect, it, vi } from 'vitest';
import { githubAsked, publishWords, repoOffers } from './goal-publish.js';
import { asStamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { NO_CLIENT } from './ask.js';
import { bootHarness, filedTask } from './fixture.js';

const REPO = '/r/admin-dashboard-8';
const OWNER = 'Build an admin dashboard. Create a new private GitHub repo named admin-dashboard-8 on my account and push to it. One pull request per feature.';
const REWRITE = 'Build a polished admin dashboard web app from scratch in this empty repo folder, mock data only.';

/** A goal filed with the owner's own words `said`, and — where given — a chat line typed before it that is not them.
 *  Each card is answered with the next of `answers`, else "create it". */
const setUp = (said: string, before?: string, o: { readonly published?: boolean; readonly refusal?: string; readonly line?: string; readonly taskName?: string; readonly answers?: readonly string[]; /** The owner's words become these while the card is up. */ readonly grows?: string } = {}): { readonly perTask: (goalId: string) => Promise<boolean>; readonly asked: (readonly string[])[]; readonly said: readonly string[]; readonly cards: readonly (readonly string[])[]; readonly goalId: string } => {
  const h = bootHarness();
  if (before !== undefined) h.store.appendEvent(asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: before }, { seq: 1, at: 1, repo: REPO }));
  const goal = h.store.addGoal(o.line ?? REWRITE, said);
  if (!goal.ok) throw goal.error;
  if (o.taskName !== undefined) filedTask(h, 'Build the dashboard', { goalId: goal.value, name: o.taskName });
  const asked: (readonly string[])[] = [];
  const lines: string[] = [];
  const cards: (readonly string[])[] = [];
  const answers = [...(o.answers ?? [])];
  let made = o.published ?? false;
  const { perTask } = repoOffers({
    store: h.store,
    bus: h.bus,
    cwd: REPO,
    repo: REPO,
    asker: { ask: (_text, options) => { cards.push(options); if (o.grows !== undefined) h.store.updateGoal(goal.value, { owner: o.grows }); return Promise.resolve(answers.shift() ?? 'create it'); } },
    origin: () => Promise.resolve(made ? 'other' : 'none'),
    quiet: () => false,
    refused: () => null,
    publish: (words): Promise<Result<string, string>> => {
      asked.push(words);
      if (o.refusal !== undefined) return Promise.resolve(err(o.refusal));
      made = true;
      return Promise.resolve(ok('published'));
    },
    say: (line) => { lines.push(line); },
  });
  return { perTask, asked, said: lines, cards, goalId: goal.value };
};

describe('a goal whose owner asked for GitHub', () => {
  it('reads the ask, the name and the visibility from the owner’s words', () => {
    expect(githubAsked(OWNER)).toBe(true);
    expect(githubAsked(REWRITE)).toBe(false);
    expect(publishWords(OWNER, '/x/folder')).toEqual(['admin-dashboard-8', 'private']);
    expect(publishWords('put it in a public GitHub repo', '/x/folder')).toEqual(['folder', 'public']);
    expect(publishWords('make a GitHub repo named foo.', '/x/folder')).toEqual(['foo', 'private']);
    expect(publishWords('make a GitHub repo called site.io. Then push', '/x/folder')).toEqual(['site.io', 'private']);
  });

  describe.each([
    // The ask's first sentence as its label, cut where a phrase ends within 72 cells and marked so (`ui/work-title.ts`), as
    // the chat says it.
    { line: REWRITE, taskName: undefined, title: '“Build a polished admin dashboard web app from scratch…”' },
    { line: '', taskName: 'Ship the dashboard', title: '“Ship the dashboard”' },
    // No words to show: the work goes by its id.
    { line: '', taskName: undefined, title: '“g1”' },
  ])('publication notices for $title', ({ line, taskName, title }) => {
    const card = `${title} asked for GitHub — a card asks before a private repo admin-dashboard-8 is made; its tasks wait`;
    it.each([
      { state: 'missing', published: false, refusal: undefined, answers: [], offers: 1, made: true, notice: `published — ${title} asked for GitHub; its tasks wait for its pull request` },
      { state: 'missing, asked again with nobody there,', published: false, refusal: undefined, answers: [NO_CLIENT], offers: 2, made: true, notice: `published — ${title} asked for GitHub; its tasks wait for its pull request` },
      { state: 'declined', published: false, refusal: undefined, answers: ['not now'], offers: 1, made: false, notice: `${title} asked for GitHub and no repo was made — /publish admin-dashboard-8 private makes it, or /merge g1 lands the finished work here; its tasks wait` },
      { state: 'existing', published: true, refusal: undefined, answers: [], offers: 0, made: false, notice: '' },
      { state: 'refused', published: false, refusal: 'not allowed — never push', answers: [], offers: 1, made: true, notice: `${title} asked for GitHub and the repo was not made: not allowed — never push` },
    ])('keeps members held with a $state repository, asks on a card and reports provisioning once', async ({ published, refusal, answers, offers, made, notice }) => {
      const { perTask, asked, said, cards, goalId } = setUp(OWNER, undefined, { published, line, answers, ...(taskName === undefined ? {} : { taskName }), ...(refusal === undefined ? {} : { refusal }) });
      expect(await perTask(goalId)).toBe(false);
      expect(await perTask(goalId)).toBe(false);
      await vi.waitFor(() => { expect(said).toEqual(notice === '' ? [] : [card, notice]); });
      expect(cards).toEqual(Array.from({ length: offers }, () => ['create it', 'not now']));
      expect(asked).toEqual(made ? [['admin-dashboard-8', 'private']] : []);
    });
  });

  it('makes exactly the repository the card named, whatever the owner’s words became while it was up', async () => {
    const { perTask, asked, goalId } = setUp(OWNER, undefined, { grows: `${OWNER} And link a public GitHub repo named other.` });
    await perTask(goalId);
    await vi.waitFor(() => { expect(asked).toEqual([['admin-dashboard-8', 'private']]); });
  });

  it('holds an unknown goal without creating a repository', async () => {
    const { perTask, asked, said } = setUp(OWNER);
    expect(await perTask('g999')).toBe(false);
    expect(asked).toEqual([]);
    expect(said).toEqual([]);
  });

  it('is left to merge as one where nobody asked for GitHub', async () => {
    const { perTask, asked, goalId } = setUp('build me a dashboard');
    expect(await perTask(goalId)).toBe(false);
    expect(asked).toEqual([]);
  });

  // Task row 102: the words were looked up as the last chat line by time, and a `/plan` typed after a question was not one.
  it('reads the words the goal was filed with, never a chat line typed before it', async () => {
    const quiet = setUp('build me a dashboard', OWNER);
    expect([await quiet.perTask(quiet.goalId), quiet.asked]).toEqual([false, []]);
    const asking = setUp(OWNER, 'how does the build work?');
    expect(await asking.perTask(asking.goalId)).toBe(false);
    await vi.waitFor(() => { expect(asking.asked).toEqual([['admin-dashboard-8', 'private']]); });
  });
});
