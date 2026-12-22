// Issues in, merged PRs out (`issues.ts`): an issue labelled `briefy` is filed as work once, by what the store keeps of
// it, said on the issue, and its PR closes it.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Gh } from './gh.js';
import { issueRef, takeIssues, type FileIssue } from './issues.js';
import { fileTask } from './identity.js';
import { proofBody } from './pr-body.js';
import { bootHarness, recordedHarness, type TestHarness } from './fixture.js';

const MARK = '<!-- briefy -->';
/** A list as `gh api --paginate --slurp` gives it: pages of `per`, `<` escaped as gh writes it. */
const paged = (rows: readonly unknown[], per = 30): string =>
  JSON.stringify(Array.from({ length: Math.ceil(rows.length / per) }, (_, i) => rows.slice(i * per, i * per + per))).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');

type Listed = { readonly number: number; readonly title: string; readonly body?: string | null; readonly pull_request?: object };
type Hub = { readonly gh: Gh; readonly comments: Map<number, string[]>; readonly down: { list: string; comments: string; post: string } };
/** GitHub by script: the open labelled issues, each one's comments, a comment posted — and each read or post failing while `down` names why. */
const hubOf = (issues: readonly Listed[]): Hub => {
  const comments = new Map<number, string[]>(), down = { list: '', comments: '', post: '' };
  const said = (text: string, why: string): Promise<Result<string, string>> => Promise.resolve(why === '' ? ok(text) : err(why));
  const read = (path: string): Promise<Result<string, string>> => {
    const n = /issues\/(\d+)\/comments/u.exec(path)?.[1];
    return n === undefined ? said(paged(issues.map((i) => ({ node_id: `I_${String(i.number)}`, ...i }))), down.list) : said(paged((comments.get(Number(n)) ?? []).map((body) => ({ body }))), down.comments);
  };
  const gh: Gh = (_cwd, args) => {
    if (args[0] === 'api') return read(args[1] ?? '');
    const n = Number(args[2]);
    if (down.post === '') comments.set(n, [...(comments.get(n) ?? []), args[args.indexOf('--body') + 1] ?? '']);
    return said('', down.post);
  };
  return { gh, comments, down };
};

/** The front's door as the intake needs it: a task row filed with its issue in one write, and the ack. */
const door = (h: TestHarness, filed: string[]): FileIssue => (line, said) => {
  const made = fileTask(h.store, { repoRoot: '/r', base: 'b', brief: line, rulesHash: '', cardHash: '', issue: said.issue }, 'implement');
  if (made.ok) filed.push(`${line}\n${said.issue.closes}`);
  return Promise.resolve(made.ok ? `→ implement #${made.value.id}` : `could not file the task: ${made.error.message}`);
};

type Taken = { readonly h: TestHarness; readonly filed: string[]; readonly look: () => Promise<void>; readonly alerts: () => readonly string[] };
const intake = (hub: Hub, o: { readonly config?: string; readonly file?: FileIssue; readonly h?: TestHarness } = {}): Taken => {
  const h = o.h ?? bootHarness(), filed: string[] = [];
  const taker = takeIssues({ gh: hub.gh, cwd: '/r', store: h.store, bus: h.bus, file: () => o.file ?? door(h, filed), everyMs: 3_600_000, ...(o.config === undefined ? {} : { config: o.config }) });
  const alerts = (): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []));
  return { h, filed, look: taker.tick, alerts };
};

describe('an issue labelled briefy', () => {
  it('is filed once through the front’s door, kept with its task, and said on the issue in one comment', async () => {
    const hub = hubOf([{ number: 12, title: 'Add a dark mode toggle', body: 'On the settings page.' }]);
    const t = intake(hub);
    await t.look();
    await t.look();
    expect(t.filed).toEqual([`Add a dark mode toggle\n\nOn the settings page.\n\n${issueRef(12)}\nCloses #12`]);
    expect(t.h.store.taskIssue('1')).toEqual(ok({ tracker: 'github', id: 'I_12', closes: 'Closes #12' }));
    expect(hub.comments.get(12)).toEqual([`On it — Briefy is working on this, as its task 1; its pull request will close this issue. ${MARK}`]);
    expect(t.alerts()).toEqual([]);
  });

  it('is not taken again once its comment is deleted or edited: taken is what the store keeps', async () => {
    const hub = hubOf([{ number: 12, title: 'Busy', body: '' }]);
    const t = intake(hub);
    await t.look();
    hub.comments.set(12, ['On it, edited by a teammate']);
    await t.look();
    hub.comments.delete(12);
    await t.look();
    expect(t.filed).toHaveLength(1);
    // A restart reads the same store, and nothing is said on the issue again.
    await intake(hub, { h: t.h }).look();
    expect([t.filed.length, hub.comments.get(12)]).toEqual([1, undefined]);
  });

  it('is read past the first page: the thirty-first open issue is taken, and a pull request under the label is not', async () => {
    const issues = [...Array.from({ length: 30 }, (_, i) => ({ number: i + 1, title: `Taken ${String(i + 1)}` })), { number: 40, title: 'A PR', pull_request: {} }, { number: 31, title: 'The thirty-first', body: null }];
    const hub = hubOf(issues);
    for (let n = 1; n <= 30; n += 1) hub.comments.set(n, [...Array.from({ length: 40 }, (_, i) => `+1 from teammate ${String(i)}`), `On it ${MARK}`]);
    const t = intake(hub);
    await t.look();
    expect(t.filed).toEqual([`The thirty-first\n\n\n\n${issueRef(31)}\nCloses #31`]);
  });

  it('is left to the Briefy on another machine whose comment is on it, which this store knows nothing of', async () => {
    const hub = hubOf([{ number: 12, title: 'Theirs' }]);
    hub.comments.set(12, [`On it — Briefy is working on this ${MARK}`]);
    const t = intake(hub);
    await t.look();
    expect([t.filed, t.alerts()]).toEqual([[], []]);
  });

  it('says a read that failed as a failure, once, and takes nothing — never as an issue already taken', async () => {
    const hub = hubOf([{ number: 12, title: 'Unread' }]);
    const t = intake(hub);
    hub.down.list = 'HTTP 502: Bad Gateway';
    await t.look();
    await t.look();
    expect([t.filed, t.alerts()]).toEqual([[], ['GitHub issues of /r: the open issues could not be read, so none is taken — HTTP 502: Bad Gateway']]);
    [hub.down.list, hub.down.comments] = ['', 'HTTP 403: rate limit exceeded'];
    await t.look();
    await t.look();
    expect([t.filed, t.alerts().slice(1)]).toEqual([[], ['issue #12 is not taken: whether it is taken already could not be read — HTTP 403: rate limit exceeded']]);
    // The list read again in between, so the same outage coming back is news again; the issue is taken once it reads.
    [hub.down.list, hub.down.comments] = ['HTTP 502: Bad Gateway', ''];
    await t.look();
    expect(t.alerts()).toHaveLength(3);
    hub.down.list = '';
    await t.look();
    expect(t.filed).toHaveLength(1);
  });

  it('says nothing on the issue where no task was filed, says why here once, and tries again at the next look', async () => {
    const hub = hubOf([{ number: 12, title: 'Refused' }]);
    const state = { refuse: true }, filed: string[] = [], h = bootHarness();
    const t = intake(hub, { h, file: (line, said) => (state.refuse ? Promise.resolve('cancelled — nothing was filed') : door(h, filed)(line, said)) });
    await t.look();
    await t.look();
    expect([hub.comments.get(12), t.alerts()]).toEqual([undefined, ['issue #12 was not filed: cancelled — nothing was filed']]);
    state.refuse = false;
    await t.look();
    expect([filed.length, hub.comments.get(12)?.length]).toEqual([1, 1]);
  });

  it('keeps its task where the comment could not be posted, files it once, and says so here', async () => {
    const hub = hubOf([{ number: 12, title: 'Read-only token' }]);
    hub.down.post = 'HTTP 403: Resource not accessible by integration';
    const t = intake(hub);
    await t.look();
    await t.look();
    expect([t.filed.length, t.alerts()]).toEqual([1, ['issue #12 is task #1 here, and Briefy could not say so on the issue: HTTP 403: Resource not accessible by integration']]);
  });

  it('is not taken where the intake is off, everywhere or in this repo alone, and is where it is on', async () => {
    const config = join(await mkdtemp(join(tmpdir(), 'briefy-issues-')), 'config.json');
    const taken = async (): Promise<number> => { const t = intake(hubOf([{ number: 12, title: 'Off' }]), { config }); await t.look(); return t.filed.length; };
    for (const off of [{ off: ['issues'] }, { issuesOff: ['/r'] }]) {
      await writeFile(config, JSON.stringify(off));
      expect(await taken(), JSON.stringify(off)).toBe(0);
    }
    await writeFile(config, JSON.stringify({ issuesOff: ['/elsewhere'] }));
    expect(await taken()).toBe(1);
  });

  it('gives its PR the Closes line of the issue kept for it, or an older filing’s own, never one the words of a brief name', () => {
    const h = recordedHarness();
    const brief = `Fix the crash on save\n\nSame root cause as\n${issueRef(3)}\n\n${issueRef(41)}`;
    for (const id of ['7', '8', '9']) if (!h.store.ensureTask(id, brief, 'implement').ok) throw new Error('no task row');
    expect(h.store.fileIssue('7', { tracker: 'github', id: 'I_41', closes: 'Closes #41' }).ok).toBe(true);
    // Filed before the store kept issues: the line rode its filing event.
    h.bus.emit({ type: 'task.created', taskId: '8', brief, compiled: null, closes: 'Closes #41' });
    h.bus.emit({ type: 'task.created', taskId: '9', brief, compiled: null });
    const body = (id: string): string => proofBody(h.store, { id, brief, summary: 'Fixed it.' });
    expect([body('7').startsWith('Closes #41\n'), body('8').startsWith('Closes #41\n'), body('7').includes('Closes #3')]).toEqual([true, true, false]);
    expect(body('9')).not.toContain('Closes #');
    // One issue is one task's: a second filing for it is refused, and the first keeps it.
    expect(h.store.fileIssue('9', { tracker: 'github', id: 'I_41', closes: 'Closes #41' })).toMatchObject({ ok: false, error: { message: 'that issue is already task #7\'s' } });
  });
});
