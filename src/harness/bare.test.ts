// A folder git has never seen is a place you can be (§4b).
//
// Every bare folder used to attach under the key `''` — one per daemon — which is why `serve.ts` refused to move
// an already-attached connection onto one: two of them would have been one attachment, and the wire would have
// heard both. Keyed by their own folder they are two attachments, and the refusal has nothing left to protect.
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { standUp, type Stood } from '../evals/daemon-fixture.js';
import type { Repos } from './repos.js';
import { router } from './serve.js';
import { attachedResult } from '../core/rpc.js';
import { repoKey } from '../core/same-path.js';

const folderIn = (name: string): string => mkdtempSync(join(tmpdir(), `briefy-${name}-`));

/** What `repo.attach` answers for a folder, through the real router. */
const attach = async (repos: Repos, cwd: string, from = ''): Promise<{ readonly ok: boolean; readonly folder: string; readonly repo: string; readonly note: string; readonly error: string }> => {
  const handler = router(repos).route('repo.attach', { cwd, repo: from });
  if (handler === null) throw new Error('repo.attach is not routed');
  const r = await handler({ cwd, repo: from });
  if (!r.ok) return { ok: false, folder: '', repo: '', note: '', error: r.error };
  const shaped = attachedResult.parse(r.value);
  return { ok: true, folder: shaped.folder, repo: shaped.repo, note: shaped.note, error: '' };
};

const git = (folder: string): void => {
  execFileSync('git', ['init', '-q', folder]);
  writeFileSync(join(folder, 'a.txt'), 'a');
  execFileSync('git', ['-C', folder, 'add', '-A']);
  execFileSync('git', ['-C', folder, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'first']);
};

/** A daemon standing in a real repo, with one bare folder beside it: what every case here starts from. */
/** Every folder made a repo on `s`'s bus from here on. */
const bornIn = (s: Stood): readonly string[] => {
  const born: string[] = [];
  s.shared.bus.subscribe((e) => { if (e.type === 'repo.initialised') born.push(e.folder); });
  return born;
};
/** Every card the daemon raises, declined a beat later — and the texts it raised, for the assertion. */
const declining = (s: Stood): string[] => {
  const cards: string[] = [];
  s.shared.bus.subscribe((e) => {
    if (e.type === 'question.asked') {
      cards.push(e.text);
      setTimeout(() => void s.shared.asker.answer(e.questionId, e.options.includes('n') ? 'n' : 'not now'), 0);
    }
  });
  return cards;
};

const withBare = async (name: string): Promise<{ readonly s: Stood; readonly home: string; readonly bare: string }> => {
  const home = folderIn('home');
  git(home);
  const bare = folderIn(name);
  writeFileSync(join(bare, 'notes.md'), 'x');
  return { s: await standUp(home), home, bare };
};

/** A daemon at home, and a brand-new empty folder beside it — row 12's folder, the one that used to be born a repo
 *  at the pick and is asked about on the first task line now. */
const pickedEmpty = async (): Promise<{ readonly s: Stood; readonly home: string; readonly empty: string }> => {
  const { s, home } = await withBare('unused');
  const empty = join(folderIn('parent'), 'brand-new');
  mkdirSync(empty);
  return { s, home, empty };
};

/** Whether git has a commit to branch from in the folder. */
const hasHead = (folder: string): boolean => spawnSync('git', ['-C', folder, 'rev-parse', '--verify', 'HEAD']).status === 0;

/** The attachment a bare folder gets from a client that is already at home. */
const bootedOn = async (s: Stood, bare: string, home: string): Promise<ReturnType<Repos['of']>> => s.repos.of((await attach(s.repos, bare, home)).folder);

/** A task line is the `+` dialog's since fix 2 — the composer's line is the model's to read, and no model is
 *  signed in here — so every line asking for work below takes the door that files with no model on the path. */
const AS_TASK = { as: 'task' as const };

/** More than one piece of work on one line (`core/goal.ts isGoal`). */
const GOAL_LINE = 'add the auth middleware, then add the login route';

/** Every event type the bus carries from here on: what a case asserts was never planned or filed. */
const filedOn = (s: Stood): (() => readonly string[]) => {
  const seen: string[] = [];
  s.shared.bus.subscribe((e) => seen.push(e.type));
  return () => seen.filter((t) => t === 'goal.planned' || t === 'task.created');
};

describe('a folder that is not a repo', () => {
  it('two bare folders from one client are two attachments, and each routes to its own', async () => {
    const { s, home, bare: one } = await withBare('bare-one');
    const two = folderIn('bare-two');
    writeFileSync(join(two, 'notes.md'), 'x');
    // Attached from a connection that is already somewhere: the move that used to be refused outright.
    const a = await attach(s.repos, one, home);
    const b = await attach(s.repos, two, a.folder);
    expect(a.ok && b.ok).toBe(true);
    expect(a.repo).toBe('');
    expect(b.repo).toBe('');
    // Two keys, two attachments — and each call naming one reaches that one and not the other.
    expect(a.folder).not.toBe(b.folder);
    expect(s.repos.of(a.folder)).not.toBe(s.repos.of(b.folder));
    expect(s.repos.of(a.folder)?.folder).toBe(a.folder);
    expect(s.repos.of(b.folder)?.folder).toBe(b.folder);
    await s.close();
  });

  it('joins the room with a sentence rather than an error, and says the first task sets up its safety net', async () => {
    const { s, home, bare } = await withBare('bare');
    const a = await attach(s.repos, bare, home);
    expect(a.ok).toBe(true);
    expect(a.note).toContain('no git yet');
    expect(a.note).toContain('the first task sets up its safety net (git)');
    await s.close();
  });

  // Row 12 (the owner, 2026-09-16): the empty folder was born at the pick with no question. It joins as a bare
  // folder now, and the first task line asks — the same door every other folder without a repo goes through.
  it('an empty folder is picked as it is — no repo yet, and the git question waits for the first task', async () => {
    const { s, empty } = await pickedEmpty();
    const a = await attach(s.repos, empty, s.repos.all()[0]?.folder ?? '');
    expect(a.ok && a.repo).toBe('');
    expect(a.note).toContain('no git yet');
    expect(hasHead(empty)).toBe(false);
    await s.close();
  });

  it('a place no project lives is refused at the pick, and never added', async () => {
    const { s, home } = await withBare('unused');
    const a = await attach(s.repos, '/', home);
    expect(a.ok).toBe(false);
    expect(a.error).toContain('belongs to the machine');
    await s.close();
  });

  // §4b: the git question belongs to the **first task line** and to nothing before it — and since the owner's 2026-11-30
  // decision Briefy answers it itself on a disk inside this machine: the safety net is set up, said, and the task filed.
  it('asks nothing at the attach nor at a task line: sets up its safety net and files the task', async () => {
    const { s, home, bare } = await withBare('bare-task');
    const cards = declining(s);
    await attach(s.repos, bare, home);
    expect(cards).toEqual([]);
    const said = await s.repos.of(repoKey(bare))?.front.run('add a README to this folder', AS_TASK);
    expect([cards, hasHead(bare)]).toEqual([[], true]);
    expect(said?.ok === true ? said.value.text : '').toMatch(/^→ /u);
    await s.close();
  });

  // The owner's `~/Desktop/f_0` had a `.git` and no commit: a task line there was filed with no base, parked
  // behind git's own words, and the line was gone (2026-09-15). No HEAD is the same moment as no repo.
  it('asks to set the repo up when a task line lands on a repo with no commits, and files nothing', async () => {
    const { s, home, bare } = await withBare('unborn-task');
    execFileSync('git', ['-C', bare, 'init', '-q', '-b', 'main']);
    const cards = declining(s);
    const a = await attach(s.repos, bare, home);
    expect(a.repo).not.toBe('');
    // Asked below full-auto: on full-auto, where a new folder starts (the owner, 2026-12-04), nobody is asked and the
    // first commit is made unasked (`offer-init.ts unaskedFor`).
    const there = s.repos.of(a.folder);
    there?.tasks.setProfile('auto-edits');
    const said = await there?.front.run('add a README to this folder', AS_TASK);
    expect(cards).toHaveLength(1);
    const text = said?.ok === true ? said.value.text : '';
    expect(text).not.toContain('not started');
    expect(text).not.toContain('name for commits');
    const rows = s.repos.of(a.folder)?.store.tasks();
    expect(rows?.ok === true ? rows.value : ['unreadable']).toEqual([]);
    await s.close();
  });

  // The owner's g2 in an empty `f_1` (2026-09-16): a goal-shaped line was planned first, and every task then failed on the
  // spot with `not a git repo`. The safety net comes first, for a goal as for a task.
  it('sets up the safety net for a goal-shaped line too, before anything is planned', async () => {
    const { s, home, bare } = await withBare('bare-goal');
    const cards = declining(s);
    const born = bornIn(s);
    await (await bootedOn(s, bare, home))?.front.run(GOAL_LINE, AS_TASK);
    expect([cards, born, hasHead(bare)]).toEqual([[], [repoKey(bare)], true]);
    await s.close();
  });

  // `/plan`, the `goal.plan` wire and the delegate tool reach the planner without the composer's turn: the same
  // folder, the same answer, and nothing planned (R20 review of 012567b).
  it('refuses /plan on a bare folder with the way in, and plans nothing', async () => {
    const { s, home, bare } = await withBare('bare-slash-plan');
    const filed = filedOn(s);
    const said = await (await bootedOn(s, bare, home))?.front.run(`/plan ${GOAL_LINE}`);
    // **A refusal, never an answer** (2026-12-10, a fresh install): `/plan` has a surface of its own, so the screen keeps
    // its answer out of the conversation and only a refusal joins it (`ui/state.ts refused`). Handed down as answer
    // text, this line was shown nowhere: `/plan <line>` in a new folder did nothing at all.
    expect(said?.ok === false ? said.error : '').toBe('this folder is not a git project yet — /init sets one up');
    expect(filed()).toEqual([]);
    await s.close();
  });

  // Row 12 through the real boot: the owner typed a line into a fresh folder and "it never asked for the git prompt". At
  // the auto-edits default Briefy now makes it a repo itself (the owner, 2026-11-30): `.git` and nothing else.
  it('makes an empty folder a repo with no card at a task line, at the auto-edits default', async () => {
    const { s, home, empty } = await pickedEmpty();
    const cards = declining(s);
    await (await bootedOn(s, empty, home))?.front.run('add a README to this folder', AS_TASK);
    expect([cards, hasHead(empty)]).toEqual([[], true]);
    await s.close();
  });

  // …and at full-auto nobody is asked (the owner: "in fully auto mode nothing should be asked"): the folder is set
  // up on the line itself, said once, and the client's re-attach files the line as before.
  it('sets an empty folder up with no card when the dial is at full-auto', async () => {
    const { s, home, empty } = await pickedEmpty();
    const cards = declining(s);
    const born = bornIn(s);
    const booted = await bootedOn(s, empty, home);
    booted?.tasks.setProfile('full-auto');
    const said = await booted?.front.run('add a README to this folder', AS_TASK);
    // Full-auto raises no card, its own switch neither (the owner, 2026-11-30); the git question is never one.
    expect(cards).toEqual([]);
    expect(born).toEqual([repoKey(empty)]);
    expect(said?.ok === true ? said.value.text : '').toContain('set up without asking: the dial is at full-auto');
    expect(hasHead(empty)).toBe(true);
    await s.close();
  });

  // The owner set the dial to full-auto in a fresh folder; the folder was born, the client re-attached, and the
  // dial read auto-edits and asked for everything (2026-09-16). The dial is the folder's, and the attachment the folder
  // had grows into the repo in place (item 17): the same one, the dial where the owner left it.
  it('keeps the dial the owner set through the folder becoming a repo', async () => {
    const { s, home } = await withBare('unused');
    const bare = folderIn('bare-dial');
    writeFileSync(join(bare, 'notes.md'), 'x');
    const before = await bootedOn(s, bare, home);
    before?.tasks.setProfile('full-auto');
    expect(before?.tasks.profile()).toBe('full-auto');
    // Born, as the card's `set it up` would do it: the attachment grows, and the next attach finds it grown.
    git(bare);
    s.shared.bus.emit({ type: 'repo.initialised', folder: repoKey(bare), files: 1, ignored: false, how: 'card', kept: true });
    const after = await bootedOn(s, bare, home);
    expect({ same: after === before, repo: after?.repo, profile: after?.tasks.profile() }).toEqual({ same: true, repo: repoKey(bare), profile: 'full-auto' });
    await s.close();
  });

  // …and a **boot** is not a pick. `briefy` started in a folder gets the offline room whatever the folder is;
  // refusing it left the client drawing a folder it had never attached to, while every call fell through to
  // another repo's attachment (R20 review, blocker).
  it('a fresh connection attaches wherever it was started, refusal list and all', async () => {
    const { s } = await withBare('unused');
    const fresh = await attach(s.repos, homedir());
    expect(fresh.ok).toBe(true);
    // …while the same folder is refused to a connection that is already somewhere: that is a pick.
    const picked = await attach(s.repos, homedir(), s.repos.all()[0]?.folder ?? '');
    expect(picked.ok).toBe(false);
    expect(picked.error).toContain('your home folder');
    await s.close();
  });
});
