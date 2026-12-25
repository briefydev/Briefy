// The one door a task is filed through refuses a page it cannot grant (tasks 2026-09-17 row 2), and the browser
// tool is every mode's but review's.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { delegated as filedThrough, NO_BROWSER_HERE, type Filing, type Said } from './delegated.js';
import type { Asker } from './ask.js';
import type { Plan } from '../core/goal.js';
import type { Offer } from './offer-init.js';
import { err, ok } from '../core/result.js';
import { hashOf } from '../core/prefix.js';
import { bootFront } from './boot.js';
import { NO_AUTH } from '../evals/scripted.js';
import { CUT_OFF } from '../core/cut-off.js';
import { toolReq } from './fixture.js';
import { rulingUnder } from './modes.js';
import { worldChangeReach } from '../workers/describe.js';
import * as checks from './checks.js';
import { NONE_DECLARED } from '../core/prefer.js';
import { holdSettings } from '../core/setting.js';
import { PREPARING_ROW, PREPARING_SAID } from '../core/words.js';
import { commitFiles, until } from '../workers/fixture.js';
import { taskRows } from '../memory/store.js';
import { repoKey } from '../core/same-path.js';
import { DISKS } from './copied-in.js';

// The filing door as these tests take it: each line is the chat's hand-over in turn t1 unless the test names its door.
const delegated = (o: Filing, input: string, said: Omit<Said, 'origin'> & Partial<Pick<Said, 'origin'>>): Promise<string> => filedThrough(o, input, { origin: { kind: 'delegated', ref: 't1' }, ...said });

/** A front booted in a folder that is not a repo yet. */
const bareFront = async (o: { readonly unborn?: true } = {}): Promise<{ readonly bare: string; readonly r: Extract<Awaited<ReturnType<typeof bootFront>>, { ok: true }> }> => {
  const bare = mkdtempSync(join(tmpdir(), 'briefy-stale-'));
  if (o.unborn === true) execFileSync('git', ['init', '-q', bare]);
  const r = await bootFront({ cwd: bare, db: ':memory:', preferred: null, auth: { ...NO_AUTH, codexLogin: false } });
  if (!r.ok) throw new Error(r.error);
  return { bare, r };
};

describe('a front decided before its folder was a repo', () => {
  // T32: the birth can happen inside the front's own turn — `git init` through the git tool, the card answered
  // under `delegate` — and a second `delegate` in that turn found the offer with nothing to ask (`''`). The folder is
  // read again and the attachment grows into the repo (item 17): the line is filed there, in the same call.
  it('files the line on the repo the folder became by hand, in the same call', async () => {
    const { bare, r } = await bareFront();
    expect(r.value.repo).toBe('');
    execFileSync('git', ['init', '-q', bare]);
    execFileSync('git', ['-C', bare, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first']);
    const said = await r.value.front.run('delegate: add a README');
    const rows = r.value.store.tasks();
    expect({ ack: said.ok && said.value.text.startsWith('→ '), repo: r.value.repo, filed: rows.ok ? rows.value.length : -1 }).toEqual({ ack: true, repo: repoKey(bare), filed: 1 });
    await r.value.stop();
  });

  // The owner's run of 2026-09-25: full-auto made the folder a repo unasked, the tool said only "tasks can run here",
  // the model filed again and then told the owner to resend a goal Briefy had already planned. The line is filed on the
  // repo now (item 17): the ack first, then the birth.
  it('born unasked at full-auto, it files the line and then says the birth', async () => {
    const { r } = await bareFront();
    r.value.tasks.setProfile('full-auto');
    const said = await r.value.front.run('delegate: add a README');
    const [ack = '', ...born] = (said.ok ? said.value.text : '').split('\n');
    expect({ ack: ack.startsWith('→ '), born: born.join('\n').includes('is a repo now') }).toEqual({ ack: true, born: true });
    await r.value.stop();
  });

  it('in a repo with no commits at full-auto, it says Briefy made the first commit', async () => {
    const { r } = await bareFront({ unborn: true });
    r.value.tasks.setProfile('full-auto');
    const said = await r.value.front.run('delegate: add a README');
    expect(said.ok ? said.value.text : '').toMatch(/^→ [\s\S]+^Briefy made the first commit in .+ — 0 files in the first commit\. .+ · set up without asking: the dial is at full-auto$/mu);
    await r.value.stop();
  });
});

describe('a brief that needs a page', () => {
  // The owner's g1, g3, #73, #74 and #77: promised, then sixteen launches and a fake. The owner, 2026-12-05: said where
  // it is typed, never refused — the work is filed.
  it('is filed with a note on a machine that grants no browser', async () => {
    const f = await repoFiling();
    expect(await f.o.tasks.capabilities()).toEqual({ browser: false });
    const filed = (mode: 'browse' | 'implement'): Promise<string> => delegated(f.o, `open the app in the browser, as ${mode}`, { mode });
    expect(await filed('browse')).toContain(NO_BROWSER_HERE);
    expect(await filed('implement')).not.toContain(NO_BROWSER_HERE);
    const rows = f.o.store.tasks();
    expect(rows.ok && rows.value.length).toBe(2);
    await f.stop();
  });
});

describe('the browser tool at the gate', () => {
  const call = (what: string): ReturnType<typeof toolReq> => toolReq('mcp__briefy__browser', what, { action: 'click' });

  it('is every mode’s but review’s, and a press the browser layer marks asks whatever the mode', () => {
    for (const mode of ['investigate', 'implement', 'browse', 'run'] as const) {
      expect(rulingUnder('auto-edits', mode, call('click #next')).verdict, mode).toBe('allow');
      // A selector's word is addressing, not consequence (task #81); the reach word is the browser layer's own.
      expect(rulingUnder('auto-edits', mode, call('click #purchase')).verdict, mode).toBe('allow');
      expect(rulingUnder('auto-edits', mode, { ...call('click "Buy now" at https://shop.example'), blastRadius: worldChangeReach('https://shop.example') }).verdict, mode).toBe('ask');
    }
    expect(rulingUnder('auto-edits', 'review', call('open localhost')).verdict).toBe('ask');
  });
});

/** A repo with one commit, as a filing forks from. */
const oneCommit = (prefix: string): string => {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first']);
  return repo;
};

/** A front booted in a repo with one commit, its filing door with a recording asker and runner: what was asked, what
 *  was started, and the answer the card is given. */
const repoFiling = async (): Promise<{ readonly o: Filing; readonly asked: readonly { readonly text: string; readonly options: readonly string[] }[]; readonly started: readonly string[]; readonly answer: (a: string) => void; readonly stop: () => Promise<void>; readonly dial: (p: 'manual' | 'auto-edits' | 'full-auto' | 'plan') => void }> => {
  const repo = oneCommit('briefy-waits-');
  const r = await bootFront({ cwd: repo, db: ':memory:', preferred: null, auth: { ...NO_AUTH, codexLogin: false } });
  if (!r.ok) throw new Error(r.error);
  const asked: { readonly text: string; readonly options: readonly string[] }[] = [];
  const started: string[] = [];
  let answer: (a: string) => void = () => undefined;
  const asker: Asker = { ...r.value.asker, ask: (text, options) => { asked.push({ text, options }); return new Promise((done) => { answer = done; }); } };
  const offer: Offer = () => Promise.resolve(err('no offer here'));
  const tasks = { ...r.value.tasks, start: (id: string) => { started.push(id); } };
  const o: Filing = { cwd: repo, repo: r.value.repo, store: r.value.store, bus: r.value.bus, tasks, asker, offer };
  return { o, asked, started, answer: (a) => { answer(a); }, stop: () => r.value.stop(), dial: (p) => { r.value.tasks.setProfile(p); } };
};

/** A door whose browser grant waits for `grant`: a browser line's read is held there, before its row is written. */
const heldBrowser = (door: Filing): { readonly o: Filing; readonly grant: () => void } => {
  let grant = (): void => undefined;
  const granted = new Promise<{ readonly browser: boolean }>((resolve) => { grant = () => { resolve({ browser: true }); }; });
  return { o: { ...door, tasks: { ...door.tasks, capabilities: () => granted } }, grant: () => { grant(); } };
};

/** A clip in a folder of its own outside the project, as a drop names it. */
const droppedClip = (): string => {
  const clip = join(mkdtempSync(join(tmpdir(), 'briefy-dropped-')), 'a.mov');
  writeFileSync(clip, 'clip a');
  return clip;
};

/** The door's repo marked as one Briefy made: its birth, as the offer says it. */
const briefys = (o: Filing): void => { o.bus.emit({ type: 'repo.initialised', folder: o.repo, files: 0, ignored: false, how: 'card', kept: true }); };

// Track 1 step 3 (the owner, 2026-11-29; with no card, 2026-11-30): files dropped into a project Briefy made are copied in
// and committed before the task forks, so its checkout has them and its brief names them by their place in the project.
describe('a line naming a file outside its project', () => {
  it('copies it with no card in a repo Briefy made, in the commit the task forks from and named there in the brief', async () => {
    // A disk under 10 GB free asks the size card (`project-files.ts sizeAsk`): this case is about a disk with room, so it
    // says so, rather than read the machine's own (a CI runner filled by other tests left it waiting on that card).
    const roomy = vi.spyOn(DISKS, 'free').mockResolvedValue(1024 ** 4);
    onTestFinished(() => { roomy.mockRestore(); });
    const f = await repoFiling();
    briefys(f.o);
    const clip = droppedClip();
    await delegated(f.o, `cut a reel from @${clip}`, { person: true });
    expect(f.asked).toEqual([]);
    const rows = f.o.store.tasks();
    const row = rows.ok ? rows.value[0] : undefined;
    expect(row?.brief).toContain('@Files/a.mov');
    expect(row?.brief).not.toContain(clip);
    expect(execFileSync('git', ['-C', f.o.repo, 'show', '--name-only', '--format=%s', row?.base ?? ''], { encoding: 'utf8' }).trim().split('\n')).toEqual(['Add 1 file to Files', '', 'Files/a.mov']);
    expect(f.started).toHaveLength(1);
    await f.stop();
  });

  // 2026-11-29: the chat's hand-over — its own task, done-when and limits — was all a worker read of a person's line.
  it('keeps the line a person typed on the task the chat filed from it, and none where the brief is that line or nobody typed', async () => {
    const f = await repoFiling();
    const typed: (string | undefined)[] = [];
    f.o.bus.subscribe((e) => { if (e.type === 'task.created') typed.push(e.owner); });
    await delegated(f.o, 'Add a health endpoint that answers 200 with the build number', { person: true, owner: 'can you add a health check' });
    await delegated(f.o, 'rename the upload helper to sendFile', { person: true, owner: 'rename the upload helper to sendFile' });
    await delegated(f.o, 'bump the lockfile to the newest patch versions', { owner: 'a schedule filed this, no person' });
    expect(typed).toEqual(['can you add a health check', undefined, undefined]);
    await f.stop();
  });

  it('carries on the task it files what its filing said beyond the words: the issue it is for, kept with its row, and the full review asked for', async () => {
    const f = await repoFiling();
    const said: (readonly [string, string | undefined])[] = [];
    f.o.bus.subscribe((e) => { if (e.type === 'task.created') said.push([e.taskId, e.review]); });
    const issue = { tracker: 'github', id: 'I_41', closes: 'Closes #41' };
    await delegated(f.o, 'Fix the crash on save\n\nGitHub issue #41', { issue });
    await delegated(f.o, 'add the cache', { person: true, review: 'full' });
    await delegated(f.o, 'rename the helper', { person: true });
    expect(said.map(([, review]) => review)).toEqual([undefined, 'full', undefined]);
    expect(said.map(([id]) => f.o.store.taskIssue(id))).toEqual([ok(issue), ok(null), ok(null)]);
    // The same line on the same base is the task already filed: the issue stays that task's, and no second row is made.
    expect(await delegated(f.o, 'Fix the crash on save\n\nGitHub issue #41', { issue })).toContain(`already filed as #${said[0]?.[0] ?? ''}`);
    expect(f.o.store.issueTask(issue)).toEqual(ok(said[0]?.[0]));
    await f.stop();
  });

  it('keeps the declared checks a task is to turn green on its row, and files nothing for a name the project does not declare', async () => {
    const f = await repoFiling();
    const none = await delegated(f.o, 'make the tests pass', { checks: ['test'] });
    expect(none).toContain('not filed: no declared check is named test — no checks declared');
    await commitFiles(f.o.repo, { '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'true' }, { name: 'lint', run: 'true' }] }) }, 'checks');
    expect(await delegated(f.o, 'make the tests pass', { checks: ['test', 'tests'] })).toBe('not filed: no declared check is named tests — the declared checks are test, lint');
    const piece = { mode: 'implement' as const, depends_on: [] };
    expect(await delegated(f.o, 'make both pass', { plan: { tasks: [{ ...piece, line: 'fix the tests', checks: ['test'] }, { ...piece, line: 'fix the types', checks: ['types'] }] } })).toContain('not filed: no declared check is named types');
    expect(taskRows(f.o.store)).toEqual([]);
    await delegated(f.o, 'make the tests pass', { checks: ['test'] });
    await delegated(f.o, 'rename the helper', {});
    expect(taskRows(f.o.store).map((r) => r.mustPass)).toEqual([['test'], undefined]);
    await f.stop();
  });

  // The owner's answer 2: in a repo the person made, nothing is copied or committed; the brief names the file where it is.
  it('copies and commits nothing in a repo the person made, and starts the work with the file where it is', async () => {
    const f = await repoFiling();
    const clip = droppedClip();
    await delegated(f.o, `cut a reel from @${clip}`, { person: true });
    const rows = f.o.store.tasks();
    expect([f.asked.length, f.started.length, rows.ok && rows.value[0]?.brief.includes(clip), execFileSync('git', ['-C', f.o.repo, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim()]).toEqual([0, 1, true, '1']);
    await f.stop();
  });

  // The review of 2026-11-29: a schedule's `summarise ~/Documents/notes.md` waited on a copy card nobody was there for, and
  // at full-auto committed `notes 2.md`, `notes 3.md`. The daemon's own filings copy nothing and start no project.
  it('copies nothing for a filing no person sent, and hands the offer a person’s line with who sent it', async () => {
    const f = await repoFiling();
    const clip = droppedClip();
    expect(await delegated(f.o, `cut a reel from @${clip}`, {})).toMatch(/^→ /u);
    expect(f.asked).toEqual([]);
    const by: unknown[] = [];
    const away: Filing = { ...f.o, repo: '', offer: (_folder, asked) => { by.push({ words: asked?.words, from: asked?.from, told: typeof asked?.made }); return Promise.resolve(err('refused')); } };
    await delegated(away, 'make a reel @~/Downloads/a.mov', { person: true, from: 'your phone' });
    await delegated(away, 'summarise ~/Documents/notes.md', {});
    expect(by).toEqual([{ words: ['make a reel @~/Downloads/a.mov'], from: 'your phone', told: 'function' }, { told: 'undefined' }]);
    await f.stop();
  });
});

// E171 (2026-10-28): 13 filings at once answered 60–100 ms apart, each waiting out the one before for its HEAD, its sizing
// and its goal lookup. Their reads now run side by side; their rows are still written in the order the lines came.
describe('a burst of filings', () => {
  it('writes its rows in the order the lines came, a slow read ahead holding the rows behind it, never their reads', async () => {
    const f = await repoFiling();
    const { o, grant } = heldBrowser(f.o);
    const first = delegated(o, 'open the hello world app in the browser', { mode: 'browse' });
    const second = delegated(o, 'add a README', {});
    const rows = (): readonly string[] => { const r = o.store.tasks(); return r.ok ? r.value.map((t) => t.brief) : []; };
    // Long enough for the second's own reads to end: before, its row went in ahead of the first's.
    expect(await until(() => rows().length > 0, 2_000)).toBe(false);
    grant();
    await Promise.all([first, second]);
    expect(rows().map((b) => (b.includes('browser') ? 'first' : 'second'))).toEqual(['first', 'second']);
    await f.stop();
  });
});

// Walk 7: Esc while the folder became a repo said "Not finished: delegate — nothing came of it", and the filing then went
// on and filed #7. A turn stopped while its line is still being read files nothing.
describe('a filing whose turn was stopped', () => {
  it('says that its phone was cut off, not that it was stopped, where both came, and files nothing', async () => {
    const f = await repoFiling();
    expect(await delegated({ ...f.o, stopped: () => true, off: () => CUT_OFF }, 'add a README', { person: true })).toBe(CUT_OFF);
    expect(f.o.store.tasks()).toEqual(ok([]));
    await f.stop();
  });

  it('files nothing once the turn stops before its row is written, and says the call was cancelled', async () => {
    const f = await repoFiling();
    let stop = false;
    const { o, grant } = heldBrowser({ ...f.o, stopped: () => stop });
    const filed = delegated(o, 'open the hello world app in the browser', { mode: 'browse' });
    stop = true;
    grant();
    const said = await filed;
    const rows = o.store.tasks();
    expect({ said, rows: rows.ok ? rows.value.length : -1 }).toEqual({ said: 'tool call cancelled', rows: 0 });
    await f.stop();
  });
});

// The owner, 2026-11-30: setup and starting asked-for work have no card on every dial, manual and plan included; a
// paid-per-call route keeps one start card. "done build yet" (meant "dont", 2026-10-13) is answered by `/kill`.
describe('work the chat chose starts at once', () => {
  const said = { waits: true, spec: { doneWhen: ['arrow keys steer it'], constraints: ['plain JS, no build step'] } } as const;
  /** How a task lands with nothing said about it. */
  const SQUASHED = 'lands as one squashed commit (Briefy’s default)';
  /** The door with its first worker billing a key per call. */
  const billed = (o: Filing): Filing => ({ ...o, tasks: { ...o.tasks, billedStart: () => true } });

  it('on manual, auto-edits, plan and full-auto files and starts it with no card, its ack saying how to stop it', async () => {
    const f = await repoFiling();
    const acks: string[] = [];
    for (const [dial, brief] of [['manual', 'add a README'], ['auto-edits', 'add a LICENSE'], ['plan', 'add a CHANGELOG'], ['full-auto', 'add a NOTICE']] as const) {
      f.dial(dial);
      acks.push(await delegated(f.o, brief, said));
    }
    expect([f.asked.length, f.started.length]).toEqual([0, 4]);
    expect(acks.filter((ack, i) => ack.endsWith(` · /kill ${f.started[i] ?? ''} stops it\n${SQUASHED}\n${NONE_DECLARED}`))).toHaveLength(4);
    await f.stop();
  });

  // The chat reads the ack and not the row, so with nothing declared it told the person the work lands only once checks pass.
  it('tells the chat no check gates the work where none is declared where it lands, and only then', async () => {
    const f = await repoFiling();
    const pieces: Plan = { tasks: [{ line: 'add the api', mode: 'implement', depends_on: [], adapter: null }, { line: 'add its page', mode: 'implement', depends_on: [0], adapter: null }] };
    const told = async (line: string, how: Partial<Said>): Promise<boolean> => (await delegated(f.o, line, how)).includes(NONE_DECLARED);
    expect(await told('add a README', said)).toBe(true);
    expect(await told('add an api and its page', { ...said, plan: pieces })).toBe(true);
    // Nothing of an investigation lands, and a line the person typed has the fact on its own row.
    expect(await told('why is it slow', { ...said, mode: 'investigate' })).toBe(false);
    expect(await told('add a LICENSE', { person: true })).toBe(false);
    await commitFiles(f.o.repo, { [checks.DECLARATION]: checks.declarationText([{ name: 'test', run: 'true' }]) }, 'declare a check');
    expect(await told('add a CHANGELOG', said)).toBe(false);
    await f.stop();
  });

  it('tells the chat how the work will land, as its landing decides it, and keeps the request on the task', async () => {
    const f = await repoFiling();
    onTestFinished(() => { holdSettings({}); });
    const kept: (string | undefined)[] = [];
    f.o.bus.subscribe((e) => { if (e.type === 'task.created') kept.push(e.commits); });
    const lands = async (line: string, how: Partial<Said> = {}): Promise<readonly string[]> => (await delegated(f.o, line, { ...said, ...how })).split('\n').filter((l) => l.startsWith('lands '));
    const asked = { commits: 'separate' } as const;
    const apart = 'lands as separate commits under a merge commit';
    const pieces: Plan = { tasks: [{ line: 'add the api', mode: 'implement', depends_on: [], adapter: null }, { line: 'add its page', mode: 'implement', depends_on: [0], adapter: null }] };
    expect(await lands('add a README')).toEqual([SQUASHED]);
    expect(await lands('add a LICENSE', asked)).toEqual([`${apart} (as the user asked)`]);
    expect(kept).toEqual([undefined, 'separate']);
    expect(await lands('add an api and its page', { plan: pieces })).toEqual([`${apart} (Briefy’s default)`]);
    // Nothing of an investigation lands, and a line the person typed is told nothing.
    expect(await lands('why is it slow', { ...asked, mode: 'investigate' })).toEqual([]);
    expect(await lands('add a NOTICE', { waits: false })).toEqual([]);
    holdSettings({ [f.o.repo]: { way: 'rebase' } });
    // Rebase keeps the commits separate already, so the request leaves it in force.
    const replayed = 'lands as separate commits replayed onto the branch, with no merge commit (the user’s Merge method setting; a pull request merged on GitHub does not use it)';
    expect(await lands('add a CHANGELOG')).toEqual([replayed]);
    expect(await lands('add a CONTRIBUTING', asked)).toEqual([replayed]);
    holdSettings({ [f.o.repo]: { way: 'squash' } });
    expect(await lands('add a CODEOWNERS', asked)).toEqual([`${apart} (as the user asked)`]);
    await commitFiles(f.o.repo, { [checks.DECLARATION]: JSON.stringify({ checks: [], merge: 'squash' }) }, 'land by squash');
    expect(await lands('add a SECURITY', asked)).toEqual(['lands as one squashed commit (set by `merge` in this repository’s .briefy.json) — this overrides the separate commits the user asked for']);
    await f.stop();
  });

  it('says of a line filed before how that task lands, and that a request made only now was not applied to it', async () => {
    const f = await repoFiling();
    const again = async (line: string, how: Partial<Said> = {}): Promise<readonly string[]> => (await delegated(f.o, line, { ...said, ...how })).split('\n').slice(1);
    const asked = { commits: 'separate' } as const;
    const apart = 'lands as separate commits under a merge commit (as the user asked)';
    await delegated(f.o, 'add a README', said);
    await delegated(f.o, 'add a LICENSE', { ...said, ...asked });
    expect(await again('add a README', asked)).toEqual(['#1 was filed without the separate commits asked for now', SQUASHED]);
    expect(await again('add a README')).toEqual([SQUASHED]);
    expect(await again('add a LICENSE', asked)).toEqual([apart]);
    expect(await again('add a README', { ...asked, waits: false })).toEqual([]);
    expect(f.started).toEqual(['1', '2']);
    // Part of a goal, it lands as the goal does.
    const goal = f.o.store.addGoal('write the docs');
    if (!goal.ok) throw goal.error;
    expect(f.o.store.updateTask('1', { goalId: goal.value }).ok).toBe(true);
    expect(await again('add a README', asked)).toEqual(['lands as separate commits under a merge commit (Briefy’s default)']);
    await f.stop();
  });

  it('says that the commits are kept where a request made before cannot be read', async () => {
    const f = await repoFiling();
    await delegated(f.o, 'add a README', said);
    const store = { ...f.o.store, events: () => err(new Error('disk I/O error')) };
    expect(await delegated({ ...f.o, store }, 'add a README', said)).toContain('\nlands as separate commits under a merge commit (Briefy’s choice) — whether separate commits were asked for could not be read (disk I/O error)');
    await f.stop();
  });

  it('says that a pull request needs merge commits allowed where separate commits were asked for and origin is GitHub', async () => {
    const f = await repoFiling();
    execFileSync('git', ['-C', f.o.repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']);
    expect(await delegated(f.o, 'add a README', { ...said, commits: 'separate' })).toContain('(as the user asked; a pull request needs merge commits allowed on GitHub)');
    expect(await delegated(f.o, 'add a LICENSE', said)).not.toContain('pull request');
    await f.stop();
  });

  // Nothing is assumed of a line and written on its row: the line goes to its worker as it was given.
  it('on the plan dial, a line starts at once with nothing assumed on its row', async () => {
    const f = await repoFiling();
    f.dial('plan');
    await delegated(f.o, 'add a health endpoint', { waits: true });
    const rows = f.o.store.tasks();
    expect([f.asked.length, f.started.length, rows.ok && rows.value[0]?.lastAction.includes('assumed')]).toEqual([0, 1, false]);
    await f.stop();
  });

  it('asks once below full-auto where its worker bills a key per call, and starts nothing until "start"', async () => {
    const f = await repoFiling();
    f.dial('auto-edits');
    const ack = await delegated(billed(f.o), 'build a snake game in plain HTML and JS', said);
    // One line on its start, naming no second way to start it; then that no check is declared here.
    const [first, ...rest] = ack.split('\n');
    expect(first).toMatch(/^→ implement #\d+ · waits for your start on its card$/u);
    expect(rest).toEqual([SQUASHED, NONE_DECLARED]);
    expect(f.asked.map((c) => c.options)).toEqual([['start', 'not yet']]);
    // Each item on its own line under its label (the owner, 2026-10-14: the `·`-joined card was one dense block).
    expect(f.asked[0]?.text.split('\n')).toEqual(['#1 runs on your API key, which is paid per call.', 'build a snake game in plain HTML and JS', 'Done when:', '· arrow keys steer it', 'Limits:', '· plain JS, no build step', 'Briefy’s chat wrote these, not you.', 'Start it?']);
    expect(f.started).toEqual([]);
    f.answer('start');
    await new Promise((done) => setTimeout(done, 0));
    expect(f.started).toHaveLength(1);
    await f.stop();
  });

  it('"not yet" on the paid card leaves it filed and not started; full-auto really on and your own line never ask, shadow does', async () => {
    const f = await repoFiling();
    f.dial('manual');
    await delegated(billed(f.o), 'add a README', said);
    f.answer('not yet');
    await new Promise((done) => setTimeout(done, 0));
    expect(f.started).toEqual([]);
    await delegated(billed(f.o), 'add a LICENSE', {});
    f.dial('full-auto');
    // Shadow is not full-auto in force (cards2-8): the paid card still asks there.
    await delegated(billed(f.o), 'add a CHANGELOG', said);
    const live = billed(f.o);
    await delegated({ ...live, tasks: { ...live.tasks, shadow: () => ({ state: 'live', line: '', mayConfirm: false }) } }, 'add a NOTICE', said);
    expect([f.asked.length, f.started.length]).toEqual([2, 2]);
    await f.stop();
  });

  // Every task a line files carries the line, so `^Z` takes the whole line back (`core/undo.ts`).
  it('carries the line you sent on each task it files', async () => {
    const f = await repoFiling();
    const lines: unknown[] = [];
    f.o.bus.subscribe((e) => { if (e.type === 'task.created') lines.push(e.line); });
    const line = { id: 'r1:t3', text: 'add a README and a LICENSE' };
    await delegated(f.o, 'add a README', { ...said, line });
    await delegated(f.o, 'add a LICENSE', { ...said, line });
    await delegated(f.o, 'add a NOTICE', {});
    expect(lines).toEqual([line, line, undefined]);
    await f.stop();
  });

  // The review of 2026-11-30: `^Z` spends the whole line, so a task its turn filed after the undo could never be taken back.
  it('files nothing more under a line you took back with ^Z, and tells the chat', async () => {
    const f = await repoFiling();
    const line = { id: 'r1:t4', text: 'a README, then a LICENSE' };
    await delegated(f.o, 'add a README', { ...said, line });
    f.o.bus.emit({ type: 'line.undone', line: line.id, tasks: ['1'] });
    const after = await delegated(f.o, 'add a LICENSE', { ...said, line });
    const rows = f.o.store.tasks();
    expect([after, f.started.length, rows.ok ? rows.value.length : -1]).toEqual(['nothing was filed: the person took this line back with ^Z, so its work is stopped. Say so; do not call delegate again for this line', 1, 1]);
    await f.stop();
  });
});

// Piece 5 of the cards step: the chat names where a line belongs — a project Briefy made before, from anywhere, or a
// project of its own for another client typed inside this one — and the filing goes there, in the same call.
describe('a line its delegate names a project for', () => {
  /** A project folder Briefy made, as its birth says it. */
  const madeProject = (o: Filing, name: string): string => {
    const folder = join(mkdtempSync(join(tmpdir(), 'briefy-made-')), name);
    mkdirSync(folder);
    o.bus.emit({ type: 'repo.initialised', folder, files: 0, ignored: false, how: 'card', kept: true, made: { place: `Briefy › ${name}`, line: 'make it' } });
    return folder;
  };
  /** A door in a repo, what its offer was asked, and what was filed elsewhere. */
  const named = async (): Promise<{ readonly o: Filing; readonly offered: unknown[]; readonly owns: unknown[]; readonly names: unknown[]; readonly filed: string[]; readonly stop: () => Promise<void> }> => {
    const f = await repoFiling();
    const [offered, owns, names, filed]: [unknown[], unknown[], unknown[], string[]] = [[], [], [], []];
    const offer: Offer = (_folder, by) => {
      offered.push(by?.anew);
      owns.push(by?.own);
      names.push(by?.name);
      by?.made?.({ folder: '/Users/someone/Briefy/Rosie', place: 'Briefy › Rosie', takeBack: () => Promise.resolve('taken back') });
      return Promise.resolve(ok({ asked: false, settled: Promise.resolve(ok('Briefy › Rosie is a new project')) }));
    };
    const o: Filing = { ...f.o, offer, fileIn: (folder, line) => { filed.push(`${basename(folder)}: ${line}`); return Promise.resolve('→ implement #1 · /kill 1 stops it'); } };
    return { o, offered, owns, names, filed, stop: f.stop };
  };

  it('says of a project made for a line whether the line is the user’s own', async () => {
    const { o, owns, stop } = await named();
    for (const facts of [{ ranAsPerson: true }, {}]) await delegated(o, 'cut a short', { person: true, project: 'new', origin: { kind: 'delegated', ref: 't1', facts } });
    expect(owns).toEqual([true, undefined]);
    await stop();
  });

  it('files it in a project made before, from anywhere, and makes nothing', async () => {
    const { o, offered, filed, stop } = await named();
    madeProject(o, 'Spring Sale');
    expect(await delegated(o, 'cut a short', { person: true, project: 'spring sale' })).toMatch(/^→ implement #1 · \/kill 1 stops it\nfiled in .*Spring Sale, a project made before$/u);
    const rows = o.store.tasks();
    expect([filed, offered, rows.ok ? rows.value.length : -1]).toEqual([['Spring Sale: cut a short'], [], 0]);
    await stop();
  });

  it('makes a project of its own for "new" and files it there, noting a line that names the project it is in', async () => {
    const { o, offered, filed, stop } = await named();
    expect(await delegated(o, 'a reel for Rosie’s Bakery', { person: true, project: 'new' })).toBe('→ implement #1 · /kill 1 stops it\nBriefy › Rosie is a new project');
    expect([offered, filed]).toEqual([[true], ['Rosie: a reel for Rosie’s Bakery']]);
    const here = basename(o.repo);
    // The owner, 2026-12-05: the filer's "new" stands; that the line names this folder is said beside the ack.
    expect(await delegated(o, `another cut for ${here}`, { person: true, project: 'new' })).toBe(`→ implement #1 · /kill 1 stops it\nBriefy › Rosie is a new project\nnote: the line names ${here}, the project it was typed in`);
    // Whole words only: a line that names this folder's name inside another word is not about it.
    expect(await delegated(o, `a reel for the ${here}s next door`, { person: true, project: 'new' })).toBe('→ implement #1 · /kill 1 stops it\nBriefy › Rosie is a new project');
    // A dropped file's path names its folders, not the work (the walk, 2026-11-30: "the line names vicky" from home).
    expect(await delegated(o, `@/Users/x/${here}/clip.mp4 a reel for the bakery`, { person: true, project: 'new' })).toBe('→ implement #1 · /kill 1 stops it\nBriefy › Rosie is a new project');
    expect(await delegated(o, 'a cut', { person: true, project: 'Nobody Made This' })).toBe('not filed: Briefy made no project called “Nobody Made This” — made so far: none');
    // This folder's own name is here (2026-12-15: a chat named the project it was in, and was refused).
    expect(await delegated(o, 'a cut', { person: true, project: here.toUpperCase() })).toMatch(/^→ implement #1/u);
    expect(offered).toEqual([true, true, true, true]);
    await stop();
  });

  // The chat names a new project: `new: Wedding film` makes its folder `Wedding film`; bare `new` leaves it to the day.
  it('hands the name a "new: <name>" gives to the project it makes, and none for a bare "new"', async () => {
    const { o, offered, names, stop } = await named();
    for (const project of ['new: Wedding film', 'New:  Spring Sale ', 'new']) await delegated(o, 'cut the film', { person: true, project });
    expect([offered, names]).toEqual([[true, true, true], ['Wedding film', 'Spring Sale', '']]);
    await stop();
  });
});

// The owner, 2026-11-30: a line where no project lives is filed in the project made for it, in the same call, through the
// daemon's door into that folder; the window that sent it moves there after its turn. Stopped first, nothing is filed.
describe('a line a project was made for', () => {
  const PROJECT = '/Users/someone/Briefy/Spring Sale';
  /** A bare folder's door whose offer makes a project for the line, and what was filed there and taken back. */
  const madeFor = async (stopped = { now: false }): Promise<{ readonly o: Filing; readonly filed: string[]; readonly back: number[]; readonly chosen: unknown[]; readonly stop: () => Promise<void> }> => {
    const f = await repoFiling();
    const [filed, back, chosen]: [string[], number[], unknown[]] = [[], [], []];
    f.o.bus.subscribe((e) => { if (e.type === 'repo.chosen') chosen.push(e); });
    const offer: Offer = (_folder, by) => {
      by?.made?.({ folder: PROJECT, place: 'Briefy › Spring Sale', takeBack: () => { back.push(1); return Promise.resolve('Briefy took back the folder it made'); } });
      return Promise.resolve(ok({ asked: false, settled: Promise.resolve(ok('Briefy › Spring Sale is a new project')) }));
    };
    const o: Filing = { ...f.o, repo: '', offer, stopped: () => stopped.now, fileIn: (folder, line) => { filed.push(`${folder}: ${line}`); return Promise.resolve('→ implement #1 · done when: it is made · /kill 1 stops it'); } };
    return { o, filed, back, chosen, stop: f.stop };
  };

  it('files it there in the same call, the ack first, and moves the window that sent it', async () => {
    const { o, filed, back, chosen, stop } = await madeFor();
    const said = await delegated(o, 'make a reel', { person: true, owner: 'make a reel @~/Downloads/a.mov', from: 'your phone' });
    expect([said, filed, back, chosen]).toEqual(['→ implement #1 · done when: it is made · /kill 1 stops it\nBriefy › Spring Sale is a new project', [`${PROJECT}: make a reel`], [], [expect.objectContaining({ folder: PROJECT, asked: hashOf('make a reel @~/Downloads/a.mov'), filed: true })]]);
    await stop();
  });

  it('takes back what was made and files nothing where the call was stopped first', async () => {
    const { o, filed, back, chosen, stop } = await madeFor({ now: true });
    expect(await delegated(o, 'make a reel', { person: true })).toBe('tool call cancelled — Briefy took back the folder it made');
    expect([filed, back, chosen]).toEqual([[], [1], []]);
    await stop();
  });
});

// Review of walk 7's fix: a Start card left up after `/resume` started the task made it read as waiting on the card,
// and a `/kill` while the row was still being set up let the card go up on a task already over.
describe('a paid Start card goes with its task', () => {
  const askingFiling = async (): ReturnType<typeof repoFiling> => {
    const f = await repoFiling();
    onTestFinished(() => f.stop());
    f.dial('auto-edits');
    return { ...f, o: { ...f.o, tasks: { ...f.o.tasks, billedStart: () => true } } };
  };

  it('comes down when the task starts another way', async () => {
    const f = await askingFiling();
    const signals: AbortSignal[] = [];
    const asker: Asker = { ...f.o.asker, ask: (_text, _options, extra) => { if (extra?.signal !== undefined) signals.push(extra.signal); return new Promise(() => undefined); } };
    expect(await delegated({ ...f.o, asker }, 'write the contributing guide', { waits: true })).toMatch(/^→ /u);
    expect(await until(() => signals.length > 0, 5_000)).toBe(true);
    const rows = f.o.store.tasks();
    const id = rows.ok ? (rows.value.at(-1)?.id ?? '') : '';
    expect([signals.length, signals[0]?.aborted]).toEqual([1, false]);
    f.o.bus.emit({ type: 'task.started', taskId: id, workerId: 'w', adapter: 'a', cwd: f.o.cwd, rulesHash: '', cardHash: '', reason: '', light: false });
    expect(signals[0]?.aborted).toBe(true);
  });

  it('is not raised for a task stopped while it was being set up', async () => {
    const f = await askingFiling();
    const real = f.o.store;
    const store: Filing['store'] = { ...real, tasks: () => { const rows = real.tasks(); return rows.ok ? { ...rows, value: rows.value.map((r) => ({ ...r, state: 'failed' })) } : rows; } };
    // Control: the same line on the real rows raises its card; on rows that say stopped, none goes up.
    expect(await delegated({ ...f.o, store }, 'write the code of conduct', { waits: true })).toMatch(/^task #1 was stopped before it started — nothing is waiting on you$/mu);
    expect(f.asked).toHaveLength(0);
    expect(await delegated(f.o, 'write the security policy', { waits: true })).toMatch(/^→ /u);
    expect(await until(() => f.asked.length > 0, 5_000)).toBe(true);
  });
});

// The owner's plan, wave 4: no word count or file count makes a filing a goal. A brief the filer said is one task is
// filed and started as one, however long; whether to split work is the chat's: it lists the pieces (wave 7).
describe('a long brief filed as one task', () => {
  const THREE = [
    'Size the ceiling alert in src/harness/ceiling.ts and src/harness/ceiling-line.ts',
    'Add a fourth pane to src/ui/panes.ts, src/ui/layout.ts and src/ui/dock.ts',
    'Move the goal card into src/harness/goals.ts, src/harness/plan-card.ts and src/harness/goal-pane.ts',
  ].join('\n');
  const ONE_PIECE: Plan = { tasks: [{ line: THREE, mode: 'implement', depends_on: [] }] };
  const LONG = `Rework the row reader in src/a.ts so ${Array.from({ length: 60 }, (_, i) => `caller ${String(i)} in src/c${String(i)}.ts keeps its order`).join(', ')}`;

  it.each([
    ['three changes over eight files, listed as one task', THREE, { plan: ONE_PIECE }],
    ['one line of 400 words naming sixty files', LONG, {}],
    ['a review naming nine files', `Review ${Array.from({ length: 9 }, (_, i) => `src/harness/f${String(i)}.ts`).join(', ')}`, { mode: 'review' }],
  ] as const)('%s stays one task, started as one, with no plan', async (_, brief, said) => {
    const f = await repoFiling();
    f.dial('full-auto');
    const planned: string[] = [];
    const o: Filing = { ...f.o, tasks: { ...f.o.tasks, plan: (line, plan, owner, parent) => { planned.push(line); return f.o.tasks.plan(line, plan, owner, parent); } } };
    const ack = await delegated(o, brief, said);
    expect([planned, f.started.length, ack.includes('sized:')]).toEqual([[], 1, false]);
    await f.stop();
  });
});

// Front-door E1: a `+` or `say --task` row exists the moment it is filed, and its line was answered only after setup —
// here, the read of the checks it is judged by, held until `release`. Setup still running, the line is
// answered with the task it filed and that it prepares, and the row says so; a setup that then fails keeps the brief on
// the row with how to start it again, and says it as news.
describe('a filing whose setup outlives its answer', () => {
  const WAIT_MS = 10_000;
  /** A filing's read of the checks it is judged by, held until `release`: setup that outlives the answer. */
  const heldCheckout = (): { readonly release: () => void; readonly held: Promise<void> } => {
    const gate = Promise.withResolvers<undefined>();
    const read = checks.declaredChecks;
    const spy = vi.spyOn(checks, 'declaredChecks').mockImplementation(async (cwd, ref) => { await gate.promise; return read(cwd, ref); });
    onTestFinished(() => { spy.mockRestore(); });
    return { release: () => { gate.resolve(undefined); }, held: gate.promise };
  };

  /** The answer, while the checkout is still held — or null, where it waited for the setup behind it. */
  const soon = (answer: Promise<string>): Promise<string | null> => Promise.race([answer, new Promise<null>((resolve) => { setTimeout(() => { resolve(null); }, WAIT_MS / 2); })]);
  /** The task filed with `word` in its brief: its id, brief, state and row line. */
  const rowWith = (o: Filing, word: string): { readonly id: string; readonly brief: string; readonly state: string; readonly lastAction: string } => {
    const all = o.store.tasks();
    const row = all.ok ? all.value.find((r) => r.brief.includes(word)) : undefined;
    return row === undefined ? { id: '', brief: '', state: '', lastAction: '' } : { id: row.id, brief: row.brief, state: row.state, lastAction: row.lastAction };
  };
  const ACKED = (id: string): string => `→ implement #${id}`;
  /** Each row line said on the bus, in order. */
  const rowLines = (o: Filing): readonly string[] => {
    const lines: string[] = [];
    o.bus.subscribe((e) => { if (e.type === 'task.alert') lines.push(e.detail); });
    return lines;
  };

  /** A filing door on a repo at `auto-edits`, its checkout held, and the news and row lines it says. */
  const heldFiling = async (): Promise<{ readonly f: Awaited<ReturnType<typeof repoFiling>>; readonly checkout: ReturnType<typeof heldCheckout>; readonly news: string[]; readonly rows: readonly string[] }> => {
    const f = await repoFiling();
    f.dial('auto-edits');
    return { f, checkout: heldCheckout(), news: [], rows: rowLines(f.o) };
  };

  it('answers with the task filed and that it prepares, the row saying so, and a setup that fails after keeps the brief', async () => {
    const { f, checkout, news, rows } = await heldFiling();
    const o: Filing = { ...f.o, tasks: { ...f.o.tasks, start: () => { throw new Error('no worker can take it'); } }, news: (l) => { news.push(l); } };
    const answer = await soon(delegated(o, 'add a file named slow.txt', {}));
    const row = rowWith(f.o, 'slow.txt');
    expect(answer).toBe(`${ACKED(row.id)}\n${PREPARING_SAID}`);
    expect([row.state, row.lastAction, rows]).toEqual(['queued', PREPARING_ROW, [PREPARING_ROW]]);
    checkout.release();
    await checkout.held;
    const parked = `not started — no worker can take it, then \`/resume ${row.id}\``;
    expect(await until(() => news.length === 1, WAIT_MS)).toBe(true);
    expect(news).toEqual([`${ACKED(row.id)}\n${parked}`]);
    expect(rowWith(f.o, 'slow.txt')).toEqual({ ...row, lastAction: parked });
    await f.stop();
  });

  it('a setup that ends after its answer and starts the task takes `preparing` off the row and says no news', async () => {
    const { f, checkout, news, rows } = await heldFiling();
    expect(await soon(delegated({ ...f.o, news: (l) => { news.push(l); } }, 'add a file named later.txt', {}))).toContain(PREPARING_SAID);
    checkout.release();
    await checkout.held;
    expect(await until(() => f.started.length === 1, WAIT_MS)).toBe(true);
    // Nothing is assumed on the row: `preparing` goes, and the row says again the fact its setup wrote about its checks —
    // none declared, which is a note, never a stop — so an open screen drops `preparing` too.
    expect([rowWith(f.o, 'later.txt').lastAction, rows.at(-1), news]).toEqual([NONE_DECLARED, NONE_DECLARED, []]);
    await f.stop();
  });

  // The owner's plan, wave 4: the kind is the filer's word. A line naming a pull request is not read as a review.
  it('files a line naming a pull request as implement where no kind was said, as said where one was, assuming nothing', async () => {
    const { f, checkout } = await heldFiling();
    checkout.release();
    await checkout.held;
    await delegated(f.o, 'Fix the two tests switched off on main since PR #8', {});
    expect(await until(() => f.started.length === 1, WAIT_MS)).toBe(true);
    await delegated(f.o, 'Fix the three tests switched off on main since PR #9', { mode: 'review' });
    expect(await until(() => f.started.length === 2, WAIT_MS)).toBe(true);
    const all = f.o.store.tasks();
    const modeOf = (word: string): string | undefined => (all.ok ? all.value.find((r) => r.brief.includes(word))?.mode : undefined);
    expect([modeOf('PR #8'), modeOf('PR #9')]).toEqual(['implement', 'review']);
    expect([rowWith(f.o, 'PR #8').lastAction, rowWith(f.o, 'PR #9').lastAction].filter((l) => l.includes('assumed'))).toEqual([]);
    await f.stop();
  });
});
