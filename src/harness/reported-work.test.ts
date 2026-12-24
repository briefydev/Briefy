import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Mode } from '../core/intent.js';
import { err } from '../core/result.js';
import { SCRIPTED } from '../evals/scripted.js';
import { BRIEFY_COAUTHOR } from '../workers/coauthor.js';
import { commitFiles, fixtureRepo, gitIn, headSha, workedCheckout } from '../workers/fixture.js';
import { advanceBranch } from '../workers/head.js';
import { unjailed } from '../workers/jail.js';
import { emptyCheckpoint, emptyReport, NO_REPORT, proseReport, type WorkerOutput } from '../workers/report.js';
import type { Capability, WorkerEvent } from '../workers/adapter.js';
import { keepReported, salvaged } from './salvage.js';
import { useKeptOut } from '../core/secrets.js';
import { leg } from './legs.js';
import { holdSettings } from '../core/setting.js';
import { bootHarness, filedTask } from './fixture.js';
import { diffOf } from './branch-diff.js';
import { mergeTask } from './results.js';
import { legProgress } from './task-fixture.js';

/** A real detached task checkout and leg, with only the worker's stream scripted. No helper commits its report. */
const reportedTask = async (o: { readonly mode?: Mode; readonly answer?: true; readonly attribution?: string; readonly subject?: string; readonly branch?: string; readonly files?: Readonly<Record<string, string>>; readonly capability?: Capability } = {}) => {
  const repo = await fixtureRepo({ ...o.files, 'a.txt': 'before\n', 'gone.txt': 'remove\n', 'from.txt': 'rename\n', 'AGENTS.md': 'Keep the public API.\n', '.briefy.json': JSON.stringify({ checks: [], attribution: o.attribution ?? 'none', identity: 'Project Helper <helper@example.test>' }) }, o.subject ?? 'Keep the base');
  gitIn(repo, ['config', 'user.name', 'Project Owner']);
  gitIn(repo, ['config', 'user.email', 'owner@example.test']);
  const { w } = await workedCheckout(o.branch ?? 'fix/report-save', { repo });
  const h = bootHarness(repo), mode = o.mode ?? 'implement';
  onTestFinished(() => { h.store.close(); });
  h.store.ensureTask('7', 'Update a.txt', mode);
  let ending: WorkerOutput | null = emptyReport({ summary: 'Keep the update' }), source: 'prose' | undefined;
  const p = { ...legProgress('7', {
    taskId: '7', worktree: w, mode, adapter: SCRIPTED.id, model: 'chosen-model', jail: unjailed(), port: 0, warm: false,
    ...(o.answer === undefined ? {} : { answer: o.answer }),
    worker: {
      id: 'report-worker', capability: o.capability ?? SCRIPTED, interrupt: () => Promise.resolve(), close: () => Promise.resolve(),
      async *send(): AsyncGenerator<WorkerEvent> { await Promise.resolve(); yield ending === null ? { type: 'error', message: NO_REPORT } : { type: 'output', output: ending, ...(source === undefined ? {} : { source }) }; },
    },
  }), briefId: 'signed-brief' };
  return { h, p, repo, w, send: (output: WorkerOutput | null = ending, from?: 'prose') => { ending = output; source = from; return leg(h, p, { input: 'Update a.txt', onAlert: () => undefined }); } };
};

it('saves before normalizing the report, keeps file notes, follows HEAD and runs no checkout hooks', async () => {
  const t = await reportedTask();
  writeFileSync(join(t.w.path, 'a.txt'), 'after\n');
  writeFileSync(join(t.w.path, 'new.txt'), 'new\n');
  rmSync(join(t.w.path, 'gone.txt'));
  gitIn(t.w.path, ['mv', 'from.txt', 'to.txt']);
  const own = join(t.w.path, 'AGENTS.md');
  writeFileSync(own, readFileSync(own, 'utf8').replace('Keep the public API.', 'Keep the public API and its types.'));
  const fired = join(t.repo, 'hook-fired');
  for (const hook of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-index-change', 'reference-transaction'])
    writeFileSync(join(t.repo, '.git', 'hooks', hook), `#!/bin/sh\ntouch '${fired}'\nexit 1\n`, { mode: 0o755 });
  const ran = await t.send(emptyReport({ summary: 'Save the edited files', changes: [{ path: 'a.txt', kind: 'modified', note: 'Preserve this explanation' }, { path: 'imaginary.txt', kind: 'added', note: 'not written' }] }));
  expect(ran.error).toBeNull();
  expect(ran.kept).toBe(headSha(t.w.path));
  expect(existsSync(fired)).toBe(false);
  expect(ran.output).toMatchObject({ kind: 'report', unheld: ['imaginary.txt'] });
  if (ran.output?.kind !== 'report') throw new Error('the saved report was lost');
  expect(ran.output.changes).toContainEqual({ path: 'a.txt', kind: 'modified', note: 'Preserve this explanation', added: 1, removed: 1 });
  const kinds = ran.output.changes.map(({ path, kind }) => [path, kind]);
  for (const changed of [['gone.txt', 'deleted'], ['new.txt', 'added']]) expect(kinds).toContainEqual(changed);
  expect(gitIn(t.w.path, ['show', 'HEAD:AGENTS.md'])).toBe('Keep the public API and its types.');
  expect(gitIn(t.w.path, ['rev-list', '--count', `${t.w.base}..HEAD`])).toBe('1');
  expect(gitIn(t.w.path, ['log', '-1', '--format=%an <%ae>%n%cn <%ce>'])).toBe('Project Owner <owner@example.test>\nProject Owner <owner@example.test>');
  expect(gitIn(t.w.path, ['log', '-1', '--format=%B'])).toBe('Save the edited files');
  expect((await advanceBranch(t.w)).ok).toBe(true);
  expect(gitIn(t.repo, ['rev-parse', t.w.branch])).toBe(headSha(t.w.path));
  expect(gitIn(t.repo, ['rev-parse', 'main'])).toBe(t.w.base);
});

it('names as unheld only a path no commit touched, never one a later commit or merge put back', async () => {
  const t = await reportedTask({ files: { 'kept/b.txt': 'before\n' } });
  const commit = (files: Readonly<Record<string, string>>, subject: string): void => {
    for (const [file, text] of Object.entries(files)) writeFileSync(join(t.w.path, file), text);
    gitIn(t.w.path, ['add', '-A']);
    gitIn(t.w.path, ['commit', '-qm', subject]);
  };
  const report = emptyReport({ summary: 'Keep the update', changes: ['a.txt', 'kept/b.txt', 'kept/', 'side.txt', 'gone.txt'].map((path) => ({ path, kind: 'modified' as const, note: '' })) });
  const unheld = async (): Promise<readonly string[] | undefined> => {
    const { output } = await t.send(report);
    return output?.kind === 'report' ? output.unheld : ['no report'];
  };
  commit({ 'kept/b.txt': 'after\n' }, 'Edit b');
  commit({ 'kept/b.txt': 'before\n' }, 'Put b back');
  // Commits that come to no change leave every named file claimed, which is what sends the report back.
  expect(await unheld()).toEqual(['a.txt', 'kept/b.txt', 'kept/', 'side.txt', 'gone.txt']);
  commit({ 'a.txt': 'after\n' }, 'Edit a');
  expect(await unheld()).toEqual(['side.txt', 'gone.txt']);
  gitIn(t.w.path, ['checkout', '-q', '-b', 'side', t.w.base]);
  commit({ 'side.txt': 'side\n' }, 'Add side');
  gitIn(t.w.path, ['checkout', '-q', '-']);
  gitIn(t.w.path, ['merge', '-q', '--no-ff', '--no-commit', 'side']);
  gitIn(t.w.path, ['rm', '-qf', 'side.txt']);
  commit({}, 'Merge side without its file');
  expect(await unheld()).toEqual(['gone.txt']);
}, 30_000);

// The third walk, 2026-11-28: the user's history read `add single HTML page and tested page-logic module for the we…` —
// a report's headline cut mid-word, the rest of it nowhere. A subject is cut between words and says so, the whole
// headline under it.
it('commits a long headline under a subject that says it was cut, the headline whole as its body', async () => {
  const t = await reportedTask();
  writeFileSync(join(t.w.path, 'a.txt'), 'after\n');
  const headline = 'Save the edited files with their notes kept, and the page-logic module for the web view';
  expect((await t.send(emptyReport({ summary: headline }))).error).toBeNull();
  expect(gitIn(t.w.path, ['log', '-1', '--format=%B'])).toBe(`Save the edited files with their notes kept, and the…\n\n${headline}`);
});

type Reported = Awaited<ReturnType<typeof reportedTask>>;
/** The message of the commit a report made of a new edit, the worker's own wording in it. */
const committedAs = async (t: Reported, commit: string): Promise<string> => {
  writeFileSync(join(t.w.path, 'a.txt'), `${commit}\n`);
  expect((await t.send(emptyReport({ summary: 'Keep the update', commit }))).error).toBeNull();
  return gitIn(t.w.path, ['log', '-1', '--format=%B']);
};

// The final race, 2026-12-03: Briefy worded each task's commit from its headline, the repo's hook asked the body for an
// ID, and five landings titled by those commits were refused. The worker read the repo: its wording is the commit's.
// No hook is asked at the report (the third read): the worker's own report would start a program outside its jail.
it('commits with the worker’s own message where it reads as one, runs no hook for it, and else words it from the headline', async () => {
  const t = await reportedTask();
  const fired = join(t.repo, 'hook-fired');
  writeFileSync(join(t.repo, '.git', 'hooks', 'commit-msg'), `#!/bin/sh\ntouch '${fired}'\nexit 1\n`, { mode: 0o755 });
  const own = 'Update the note\n\nThe old note was stale.\n\nRefs: SHOP-41';
  expect(await committedAs(t, own)).toBe(own);
  expect(await committedAs(t, 'Update the note\r\n\r\nRefs: SHOP-42\n')).toBe('Update the note\n\nRefs: SHOP-42');
  // How long a subject may be is the repo's own rule, never Briefy's 60 characters said to every project.
  const long = 'Update the note and the list of every stale reference that the old one still kept\n\nRefs: SHOP-43';
  expect(await committedAs(t, long)).toBe(long);
  const untaken = ['Update the note\nRefs: SHOP-41', `Update the note\n\n${'long '.repeat(900)}`, 'Update the note\n\nA \0 byte', ' \n', ''];
  for (const commit of untaken) expect(await committedAs(t, commit)).toBe('Keep the update');
  expect(existsSync(fired)).toBe(false);
});

it('writes Briefy’s lines itself, whatever the worker’s message says of them', async () => {
  const t = await reportedTask({ attribution: 'model' });
  expect(await committedAs(t, 'Update the note\n\nRefs: SHOP-41\nBriefy-Task: 99\nBriefy-Model: another')).toBe('Update the note\n\nRefs: SHOP-41\nBriefy-Task: 7\nBriefy-Brief: signed-brief\nBriefy-Model: chosen-model');
});

// The worker's words are a commit's message, and that commit lands: a secret in them is hidden as in a brief.
it('hides a known secret and a credential by its format in the message it commits from the report', async () => {
  const t = await reportedTask(), value = 'kept-out-fixture-value-0123456789';
  useKeptOut([{ said: 'the value of DB_PASSWORD', value }]);
  try {
    writeFileSync(join(t.w.path, 'a.txt'), 'deploy wired\n');
    expect((await t.send(emptyReport({ summary: 'Keep the update', commit: `Wire the deploy\n\nIt uses ghp_${'c'.repeat(36)} and ${value}.` }))).error).toBeNull();
    expect(gitIn(t.w.path, ['log', '-1', '--format=%B'])).toBe('Wire the deploy\n\nIt uses [secret hidden] and [secret hidden].');
  } finally { useKeptOut([]); }
});

it('takes a subject only as the repo’s history writes them: a plain one never stands where the convention is kept', async () => {
  const t = await reportedTask({ subject: 'chore: keep the base' });
  expect(await committedAs(t, 'Update the note\n\nRefs: SHOP-41')).toBe('fix: Keep the update');
  expect(await committedAs(t, 'fix(notes): update the note\n\nRefs: SHOP-41')).toBe('fix(notes): update the note\n\nRefs: SHOP-41');
});

it('words the headline with no type where nobody said the kind of change', async () => {
  const t = await reportedTask({ subject: 'chore: keep the base', branch: 'feat/report-save' });
  expect(await committedAs(t, 'Update the note')).toBe('Keep the update');
});

it('accepts worker-created commits and repeated reports without adding empty commits', async () => {
  const t = await reportedTask();
  await commitFiles(t.w.path, { 'a.txt': 'already committed\n' }, 'Save the worker change');
  const before = headSha(t.w.path);
  for (let turn = 0; turn < 2; turn += 1) expect((await t.send()).error).toBeNull();
  expect(headSha(t.w.path)).toBe(before);
  expect(gitIn(t.w.path, ['rev-list', '--count', `${t.w.base}..HEAD`])).toBe('1');
});

it('retains checkpoint work on disk and saves it at the next reported ending', async () => {
  const t = await reportedTask();
  writeFileSync(join(t.w.path, 'a.txt'), 'from the checkpoint\n');
  const cp = emptyCheckpoint({ goal: 'Update a.txt', done: ['write the file'], remaining: ['report it'] });
  expect((await t.send(cp)).output).toEqual(cp);
  expect(headSha(t.w.path)).toBe(t.w.base);
  expect(readFileSync(join(t.w.path, 'a.txt'), 'utf8')).toBe('from the checkpoint\n');
  expect((await t.send(emptyReport({ summary: 'Keep checkpoint work' }))).error).toBeNull();
  expect(gitIn(t.w.path, ['show', 'HEAD:a.txt'])).toBe('from the checkpoint');
});

/** The two sessions whose checkout is read-only to them. */
const READ_ONLY = [{ mode: 'review' as const }, { answer: true as const }];
/** Every filing but implement: a session whose answer is its product. */
const READ_FILINGS = [...READ_ONLY, { mode: 'run' as const }, { mode: 'investigate' as const }, { mode: 'browse' as const }];

// A review and an answer session may not write their checkout, so what is changed there is not theirs to commit.
it.each(READ_ONLY)('does not commit for a session that commits nothing: %j', async (options) => {
  const t = await reportedTask(options);
  writeFileSync(join(t.w.path, 'a.txt'), 'left for the read-only verifier\n');
  await t.send();
  expect(headSha(t.w.path)).toBe(t.w.base);
  expect(readFileSync(join(t.w.path, 'a.txt'), 'utf8')).toContain('left for the read-only verifier');
});

// A local model answered a read-only task in prose and left nothing in git, so its answer was refused as no report.
it.each(READ_FILINGS)('takes an answer in prose as the report of a session whose answer is its product: %j', async (options) => {
  const t = await reportedTask(options);
  const answer = proseReport(['The retry lives in src/net.ts:40. It tries three times.']);
  const ran = await t.send(answer, 'prose');
  expect(ran.error).toBeNull();
  expect(ran.output).toMatchObject({ kind: 'report', summary: 'The retry lives in src/net.ts:40.', confidence: 0 });
  expect(headSha(t.w.path)).toBe(t.w.base);
});

it('ends an implement leg that answered in prose and left no work unreported', async () => {
  const t = await reportedTask();
  const ran = await t.send(proseReport(['I added the retry.']), 'prose');
  expect([ran.output, ran.error]).toEqual([null, NO_REPORT]);
});

// A good report must not fail on a path `git add` refuses: the worker's own commit used to carry each of these. The
// file stays on disk, ignored; the commit holds the deletion the worker staged.
it.each([
  { name: 'a file it untracked', files: {}, ignored: 'gone.txt', before: (dir: string) => { gitIn(dir, ['rm', '--cached', '-q', 'gone.txt']); }, keeps: ['.gitignore'] },
  { name: 'a secret-named file it untracked', files: { '.env': 'TOKEN=fixture\n' }, ignored: '.env', before: (dir: string) => { gitIn(dir, ['rm', '--cached', '-q', '.env']); }, keeps: ['.gitignore'] },
  { name: 'the old name of a rename, written again', files: {}, ignored: 'from.txt', before: (dir: string) => { gitIn(dir, ['mv', 'from.txt', 'to.txt']); writeFileSync(join(dir, 'from.txt'), 'local only\n'); }, keeps: ['.gitignore', 'to.txt'] },
])('saves the deletion the worker staged where it also ignored $name', async ({ files, ignored, before, keeps }) => {
  const t = await reportedTask({ files });
  t.h.bus.subscribe((e) => { if (e.type === 'question.asked') t.h.asker.answer(e.questionId, 'leave out', 'owner'); });
  before(t.w.path);
  const onDisk = readFileSync(join(t.w.path, ignored), 'utf8');
  writeFileSync(join(t.w.path, '.gitignore'), `${ignored}\n`);
  expect((await t.send()).error).toBeNull();
  const kept = gitIn(t.w.path, ['ls-tree', '-r', '--name-only', 'HEAD']).split('\n');
  for (const path of keeps) expect(kept).toContain(path);
  expect(kept).not.toContain(ignored);
  expect(readFileSync(join(t.w.path, ignored), 'utf8')).toBe(onDisk);
});

it('saves a rules file the worker rewrote whole, without the block Briefy wrote into it', async () => {
  const t = await reportedTask();
  writeFileSync(join(t.w.path, 'AGENTS.md'), 'Keep the public API, rewritten whole.\n');
  const ran = await t.send();
  expect(ran.error).toBeNull();
  expect(gitIn(t.w.path, ['show', 'HEAD:AGENTS.md'])).toBe('Keep the public API, rewritten whole.');
});

// Workers are no longer asked to commit, so a worker that finished and ended without a report has no commit of its
// own for the rescue to judge (`salvage.ts salvaged`). Its work is saved first; a read-only session's still is not.
it('saves the work a worker left without a report, so the rescue has it to judge', async () => {
  const t = await reportedTask();
  writeFileSync(join(t.w.path, 'a.txt'), 'finished, never reported\n');
  const ran = await t.send(null);
  expect(ran.output).toBeNull();
  expect(ran.error).toBe(NO_REPORT);
  expect(ran.kept).toBe(headSha(t.w.path));
  expect(gitIn(t.w.path, ['show', 'HEAD:a.txt'])).toBe('finished, never reported');
  expect(gitIn(t.w.path, ['rev-list', '--count', `${t.w.base}..HEAD`])).toBe('1');
  const rescued = await salvaged(err(NO_REPORT), { cwd: t.w.path, base: t.w.base });
  expect(rescued).toMatchObject({ ok: true, value: { confidence: 0, changes: [{ path: 'a.txt', kind: 'modified' }] } });
  const review = await reportedTask({ mode: 'review' });
  writeFileSync(join(review.w.path, 'a.txt'), 'a reviewer changes nothing\n');
  expect((await review.send(null)).error).toBe(NO_REPORT);
  expect(headSha(review.w.path)).toBe(review.w.base);
});

it('carries only the attribution and identity the owner selected', async () => {
  const t = await reportedTask({ attribution: 'model' });
  holdSettings({ [t.repo]: { coauthor: 'on' } });
  onTestFinished(() => { holdSettings({}); });
  writeFileSync(join(t.w.path, 'a.txt'), 'credited\n');
  expect((await t.send()).error).toBeNull();
  const body = gitIn(t.w.path, ['log', '-1', '--format=%B']);
  for (const line of ['Briefy-Task: 7', 'Briefy-Brief: signed-brief', 'Briefy-Model: chosen-model']) expect(body).toContain(line);
  expect(body).toContain(`${BRIEFY_COAUTHOR.slice(0, BRIEFY_COAUTHOR.indexOf(':'))}: Project Helper <helper@example.test>`);
});

// A secret's name holds the save where it is staged and its card leaves it out, and a key Briefy holds does in a file of any name.
it.each([
  ['.env', 'SECRET=fixture', 'excluded files are staged (.env)', 1],
  ['config.txt', 'key=sk-held-key-value-0123456789', 'config.txt holds a key Briefy holds, so nothing is committed', 0],
])('holds a failed save with %s staged, and preserves it and the task files', async (path, body, error, asked) => {
  vi.stubEnv('OPENAI_API_KEY', 'sk-held-key-value-0123456789');
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const t = await reportedTask(), cards: string[] = [];
  t.h.bus.subscribe((e) => { if (e.type === 'question.asked') { cards.push(e.text); t.h.asker.answer(e.questionId, 'leave out', 'owner'); } });
  writeFileSync(join(t.w.path, path), `${body}\n`);
  gitIn(t.w.path, ['add', path]);
  writeFileSync(join(t.w.path, 'a.txt'), 'still here\n');
  const ran = await t.send();
  expect(ran.output).toBeNull();
  expect(ran.error).toContain(error);
  expect(headSha(t.w.path)).toBe(t.w.base);
  expect(gitIn(t.w.path, ['show', `:${path}`])).toBe(body);
  expect(readFileSync(join(t.w.path, 'a.txt'), 'utf8')).toBe('still here\n');
  expect(cards).toHaveLength(asked);
});

/** What the worker leaves: `.env` written and `a.txt` changed. */
const leaveSecret = (dir: string): void => { writeFileSync(join(dir, '.env'), 'PORT=1\n'); writeFileSync(join(dir, 'a.txt'), 'kept\n'); };
/** A report whose worker left `.env` (tracked and then untracked, where `untracked` says so) and `a.txt` changed, its card about `.env` answered `answer`: the cards and declared lines. */
const secretAnswered = async (answer: string, o: { readonly untracked?: true } = {}): Promise<{ readonly t: Awaited<ReturnType<typeof reportedTask>>; readonly cards: readonly string[]; readonly said: readonly string[] }> => {
  const t = await reportedTask({ attribution: 'model', ...(o.untracked === undefined ? {} : { files: { '.env': 'X=1\n' } }) });
  if (o.untracked !== undefined) gitIn(t.w.path, ['rm', '-q', '--cached', '.env']);
  const said: string[] = [], cards: string[] = [];
  t.h.bus.subscribe((e) => {
    if (e.type === 'task.alert' && e.kind === 'declared') said.push(e.detail);
    if (e.type === 'question.asked') { cards.push(e.text); t.h.asker.answer(e.questionId, answer, 'owner'); }
  });
  leaveSecret(t.w.path);
  expect((await t.send()).error).toBeNull();
  return { t, cards, said };
};
const SECRET_CARD = 'This task’s commit leaves out .env (named as secrets are). Commit it too?';

// A secret-named file the worker left unstaged is asked about; left out, it is named in the commit body and on the task.
it('asks about a secret-named file a report save leaves out, and names it in the commit body and on the task', async () => {
  const { t, cards, said } = await secretAnswered('leave out');
  const unkept = 'Left in the worktree as secrets: .env (named as secrets are).';
  expect([cards, gitIn(t.w.path, ['show', '--name-only', '--format=', 'HEAD']), said]).toEqual([[SECRET_CARD], 'a.txt', [unkept]]);
  const body = gitIn(t.w.path, ['log', '-1', '--format=%B']);
  // Before the trailer block, which git still reads as one.
  expect([body.includes(`\n\n${unkept}\n\nBriefy-Task: 7`), gitIn(t.w.path, ['log', '-1', '--format=%(trailers:key=Briefy-Brief,valueonly)']).trim()]).toEqual([true, 'signed-brief']);
});

it('commits a secret-named file a report save would leave out where its card says so, and says nothing of it', async () => {
  const { t, cards, said } = await secretAnswered('commit');
  expect([cards, gitIn(t.w.path, ['show', '--name-only', '--format=', 'HEAD']).split('\n').sort(), said]).toEqual([[SECRET_CARD], ['.env', 'a.txt'], []]);
});

// `git rm --cached` names a file deleted while it stays on disk: its removal is kept, its new content asked about.
it('asks about a secret-named file the worker untracked but left on disk, and commits only its removal on leave out', async () => {
  const { t, cards } = await secretAnswered('leave out', { untracked: true });
  expect([cards, gitIn(t.w.path, ['ls-tree', '-r', '--name-only', 'HEAD']).split('\n').includes('.env'), readFileSync(join(t.w.path, '.env'), 'utf8')]).toEqual([[SECRET_CARD], false, 'PORT=1\n']);
});

it('saves nothing where the turn stops while its card is up', async () => {
  const t = await reportedTask();
  const stop = new AbortController();
  t.h.bus.subscribe((e) => { if (e.type === 'question.asked') { stop.abort(); t.h.asker.withdraw('7', 'stopped'); } });
  leaveSecret(t.w.path);
  expect([await keepReported(t.h, t.p, emptyReport(), stop.signal), headSha(t.w.path)]).toEqual([err('reported work stays in its worktree: the turn stopped'), t.w.base]);
});

it('does not save for an aborted turn or a replaced owner', async () => {
  const t = await reportedTask();
  writeFileSync(join(t.w.path, 'a.txt'), 'retained after stop\n');
  const stop = new AbortController(); stop.abort();
  expect((await keepReported(t.h, t.p, emptyReport(), stop.signal)).ok).toBe(false);
  const replaced = { ...t.p, lease: { ...t.p.lease, ownerCheck: () => err('owner replaced') } };
  expect(await keepReported(t.h, replaced, emptyReport(), new AbortController().signal)).toEqual(err('owner replaced'));
  expect(headSha(t.w.path)).toBe(t.w.base);
});

// The owner, 2026-11-25: on the default dial a task filed to read starts on a whole-session route with no card, as a
// build task does, "and Briefy says so if it changed files". Those files are committed as any finished work is.
describe('a task filed to read that wrote files', () => {
  /** A route whose one approval covers the whole session: no call after it is ruled, so no call can say the filing. */
  const WHOLE_SESSION: Capability = { ...SCRIPTED, controls: { ...SCRIPTED.controls, permissions: 'at-spawn' } };
  const FILED = {
    investigate: 'an investigate task is filed to read and report, not to change the checkout',
    browse: 'a browse task is filed to drive a browser, not to change the checkout',
    run: "a run task is filed to run the project's own tooling, not to change the checkout",
  } as const;
  const COMMITTED = 'they can land with its planned work, or on /merge';

  /** The task above with its events written to the store as the daemon writes them, and the filing lines it was told. */
  const filedTo = async (mode: Mode, capability: Capability = WHOLE_SESSION) => {
    const t = await reportedTask({ mode, capability });
    t.h.bus.subscribe((e) => void t.h.store.appendEvent(e));
    return { ...t, said: () => t.h.seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'misfiled' ? [`#${e.taskId} ${e.detail}`] : [])) };
  };
  const edit = (dir: string, path: string): void => { writeFileSync(join(dir, path), `changed by a task filed to read: ${path}\n`); };

  it.each(['investigate', 'browse', 'run'] as const)('commits what a %s task left, and says once how many of the repo’s files it changed', async (mode) => {
    const t = await filedTo(mode);
    edit(t.w.path, 'a.txt');
    edit(t.w.path, 'from.txt');
    edit(t.w.path, 'staged.txt');
    gitIn(t.w.path, ['add', 'staged.txt']);
    edit(t.w.path, 'build-output.log');
    for (let report = 0; report < 2; report += 1) expect((await t.send()).error).toBeNull();
    expect(t.said()).toEqual([`#7 ${FILED[mode]} — its commits changed 2 files, kept on its branch unchecked: ${COMMITTED}`]);
    expect([gitIn(t.w.path, ['diff', '--name-only', t.w.base, 'HEAD']).split('\n'), gitIn(t.w.path, ['status', '--porcelain'])]).toEqual([['a.txt', 'build-output.log', 'from.txt', 'staged.txt'], '']);
  });

  it('says what its own commits changed, which its branch holds unchecked', async () => {
    const t = await filedTo('investigate');
    await commitFiles(t.w.path, { 'a.txt': 'committed by a task filed to read\n' }, 'Change a file');
    expect((await t.send()).error).toBeNull();
    expect(t.said()).toEqual([`#7 ${FILED.investigate} — its commits changed 1 file, kept on its branch unchecked: ${COMMITTED}`]);
  });

  it('counts what it committed itself and what its report saved in the one line', async () => {
    const t = await filedTo('run');
    await commitFiles(t.w.path, { 'a.txt': 'committed\n', 'b.txt': 'committed too\n' }, 'Change two files');
    edit(t.w.path, 'gone.txt');
    expect((await t.send()).error).toBeNull();
    expect(t.said()).toEqual([`#7 ${FILED.run} — its commits changed 2 files, kept on its branch unchecked: ${COMMITTED}`]);
  });

  it('says nothing of a task that changed nothing, or only wrote new files', async () => {
    const clean = await filedTo('investigate'), built = await filedTo('run');
    edit(built.w.path, 'coverage.txt');
    for (const t of [clean, built]) expect((await t.send()).error).toBeNull();
    expect([clean.said(), built.said()]).toEqual([[], []]);
  });

  /** A task filed to investigate that wrote its findings to a new file. */
  const researched = async () => {
    const t = await filedTo('investigate');
    writeFileSync(join(t.w.path, 'findings.md'), '# What changed\n');
    return t;
  };

  // A research task's report sat uncommitted in its worktree: `/merge` said there was nothing to merge, `/diff` said no
  // changes, and `/drop` was the next step offered.
  it('lands a research task’s written report on /merge, and shows it on /diff', async () => {
    const t = await researched();
    expect((await t.send()).error).toBeNull();
    expect((await advanceBranch(t.w)).ok).toBe(true);
    const id = filedTask(t.h, 'find what changed', { state: 'done', repo: t.repo, branch: t.w.branch, worktree: t.w.path, base: t.w.base });
    const shown = await diffOf(t.h.store, t.repo, id, 'shown');
    expect(shown.ok ? shown.value : shown.error).toContain('+# What changed');
    const merged = await mergeTask({ store: t.h.store, bus: t.h.bus }, t.repo, id);
    expect(merged.ok ? merged.value : merged.error).toContain('1 file landed: findings.md');
    expect(readFileSync(join(t.repo, 'findings.md'), 'utf8')).toBe('# What changed\n');
  });

  it('lets the answer stand where its files cannot be saved, and says how many are left and why', async () => {
    const t = await researched();
    leaveSecret(t.w.path);
    gitIn(t.w.path, ['add', '-f', '.env']);
    t.h.bus.subscribe((e) => { if (e.type === 'question.asked') t.h.asker.answer(e.questionId, 'leave out'); });
    const ran = await t.send();
    expect([ran.error, ran.output?.kind, headSha(t.w.path)]).toEqual([null, 'report', t.w.base]);
    expect(t.said()).toEqual([expect.stringMatching(/^#7 an investigate task .* — it left \d changed files uncommitted in its checkout: excluded files are staged \(\.env\)/u)]);
  });

  it('commits nothing of a task filed to read that ended with no report', async () => {
    const t = await researched();
    expect((await t.send(null)).error).toBe(NO_REPORT);
    expect([headSha(t.w.path), t.said()]).toEqual([t.w.base, [`#7 ${FILED.investigate} — it left 1 changed file uncommitted in its checkout: ${NO_REPORT}`]]);
  });

  it.each([{ mode: 'implement' as const }, { mode: 'review' as const }])('says nothing where the filing is to build or to judge: %j', async ({ mode }) => {
    const t = await filedTo(mode);
    edit(t.w.path, 'a.txt');
    await t.send();
    expect(t.said()).toEqual([]);
  });
});
