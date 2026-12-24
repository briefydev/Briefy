// `/repo`'s answers about repos other than the one you are in: the gone ones under their own heading (§P4), and
// the two words that make a project leave briefy without leaving the disk (E7).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { repoCommand } from './repo-commands.js';
import { restoreLine } from './repo-leave.js';
import { createElsewhere, type Elsewhere } from './repo-rows.js';
import { createAsker, type Asker } from './ask.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { worktreeRoot } from '../workers/worktree.js';
import { openStore, type Store } from '../memory/store.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';

const DESKTOP = '/Users/dev/Desktop/f2';
const DOCUMENTS = '/Users/dev/Documents/f2';

const store = (repos: readonly string[]): Store => {
  const s = openStore(':memory:');
  if (!s.ok) throw s.error;
  for (const repo of repos) {
    const id = s.value.addTask('work', 'implement');
    if (!id.ok) throw id.error;
    s.value.updateTask(id.value, { repo });
  }
  return s.value;
};

/** A checkout to be standing in, so `/repo`'s first lines are a real repo's and only the heading under them is
 *  what the test is reading. */
const WHO = { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b' };
const checkout = (): string => {
  const at = mkdtempSync(join(tmpdir(), 'briefy-repo-cmd-'));
  execFileSync('git', ['init', '-q', at]);
  execFileSync('git', ['-C', at, 'commit', '-q', '--allow-empty', '-m', 'first'], { env: WHO });
  return at;
};

const HOME = '/Users/dev';

type Ask = { readonly cwd: string; readonly elsewhere: Elsewhere; readonly asker: Asker; readonly bus: EventBus; readonly home: string; readonly worktrees?: string };
type Options = { readonly ask: Ask; readonly held: () => Config; readonly said: readonly Stamped[] };

/** Everything `/repo` reads off its options, and nothing else. The config is held the way `boot.ts` holds it —
 *  live, merged by a patch — so "the config after it" is read here exactly as the daemon would read it. */
const options = (cwd: string, s: Store, config: Config, more: { readonly worktrees?: string; readonly attached?: readonly string[] } = {}): Options => {
  const { worktrees, attached } = more;
  let now = config;
  const elsewhere = createElsewhere({ store: s, config: () => now, save: (patch) => { now = { ...now, ...patch }; return Promise.resolve(); }, home: HOME, ...(attached === undefined ? {} : { attached: () => attached }) });
  const bus = createBus();
  const said: Stamped[] = [];
  bus.subscribe((e) => said.push(e));
  return { ask: { cwd, elsewhere, asker: createAsker(bus), bus, home: HOME, ...(worktrees === undefined ? {} : { worktrees }) }, held: () => now, said };
};

type Card = ReturnType<Asker['pending']>[number];

/** The card `run` raises, heard as a client hears it: `remove` reads the disk before it asks, for as long as that takes.
 *  A command that ends with no card says so with its own answer. */
const raised = async (o: Options, run: Promise<string>): Promise<Card> => {
  const up = o.ask.asker.pending()[0];
  if (up !== undefined) return up;
  const asked = Promise.withResolvers<Card>();
  const stop = o.ask.bus.subscribe((e) => {
    const card = e.type === 'question.asked' ? o.ask.asker.pending()[0] : undefined;
    if (card !== undefined) asked.resolve(card);
  });
  try {
    return await Promise.race([asked.promise, run.then((said) => { throw new Error(`no card was raised: ${said}`); })]);
  } finally { stop(); }
};

/** …answered the way a client answers it, while the command is still in flight. */
const answering = async (o: Options, answer: string, run: Promise<string>): Promise<string> => {
  o.ask.asker.answer((await raised(o, run)).questionId, answer);
  return run;
};

describe('/repo', () => {
  it('lists the gone repos under their own heading, with what they still hold and the way to end them', async () => {
    const { ask } = options(checkout(), store([DESKTOP, DESKTOP, DESKTOP]), { ...DEFAULT_CONFIG, repos: [DESKTOP] });
    const said = await repoCommand(ask, []);
    expect(said).toContain('\ngone\n');
    expect(said).toContain('  f2 · gone from ~/Desktop · 3 tasks in history · /repo archive f2 removes the row');
  });

  it('says nothing about gone repos when there are none', async () => {
    const { ask } = options(checkout(), store([]), DEFAULT_CONFIG);
    expect(await repoCommand(ask, [])).not.toContain('gone');
  });

  // Two gone repos named `f2` are two paths: the name would not name one, so the line offers the path instead.
  it('offers the path where two gone repos share a name', async () => {
    const { ask } = options(checkout(), store([DESKTOP, DOCUMENTS]), { ...DEFAULT_CONFIG, repos: [DESKTOP, DOCUMENTS] });
    const said = await repoCommand(ask, []);
    expect(said).toContain(`/repo archive ${DESKTOP} removes the row`);
    expect(said).toContain(`/repo archive ${DOCUMENTS} removes the row`);
  });
});

describe('/repo archive', () => {
  it('drops the config entry, keeps every task, and says the way back', async () => {
    const { ask, held, said } = options(checkout(), store([DESKTOP]), { ...DEFAULT_CONFIG, repos: [DESKTOP] });
    const answer = await repoCommand(ask, ['archive', 'f2']);
    expect(answer).toBe('f2 is out of the sidebar — everything about it is kept: 1 task in history, its chat put away, nothing touched on disk. ^Z puts it back with its chat; /repo add ~/Desktop/f2 puts the row back later');
    expect([held().repos, held().archived]).toEqual([[], [DESKTOP]]);
    expect(await repoCommand(ask, [])).not.toContain('gone');
    // The event every other client hears, and what `^Z` reads: an archive gave nothing back.
    expect(said.filter((e) => e.type === 'repo.left')).toMatchObject([{ name: 'f2', removed: false, worktrees: 0, bytes: 0, tasks: 1, chat: 0 }]);
  });

  it('refuses an ambiguous name with the two paths, and an unknown one with the list', async () => {
    const { ask, held } = options(checkout(), store([DESKTOP, DOCUMENTS]), { ...DEFAULT_CONFIG, repos: [DESKTOP, DOCUMENTS] });
    expect(await repoCommand(ask, ['archive', 'f2'])).toBe(`2 repos are named f2: ${DESKTOP} · ${DOCUMENTS} — say the path`);
    expect(await repoCommand(ask, ['archive', 'nowhere'])).toBe('no repo named nowhere · known: f2 · f2');
    expect(await repoCommand(ask, ['archive'])).toBe('usage: /repo archive <name> — the project to put away, keeping everything');
    // Nothing was written by any of the three.
    expect(held().archived).toEqual([]);
  });

  it('takes the path where the name is ambiguous', async () => {
    const { ask, held } = options(checkout(), store([DESKTOP, DOCUMENTS]), { ...DEFAULT_CONFIG, repos: [DESKTOP, DOCUMENTS] });
    await repoCommand(ask, ['archive', DESKTOP]);
    expect([held().repos, held().archived]).toEqual([[DOCUMENTS], [DESKTOP]]);
  });
});

/** A set-aside (`renew.ts`): the earlier f2's one task under the key its mark makes, as `/repo` lists it. */
const ASIDE = '/Users/dev/Desktop/f2@3fa85f64';
const withAside = (): Options => {
  const s = store([ASIDE, DESKTOP]);
  expect(s.setMark({ repo: ASIDE, id: '3fa85f64-aaaa', roots: [] }, Date.UTC(2026, 8, 15)).ok).toBe(true);
  return options(checkout(), s, DEFAULT_CONFIG);
};
const HIDDEN = /^f2 \(until \d+ \w+\) is hidden from \/repo — nothing is deleted; \^Z lists it again$/u;

describe('/repo archive on a set-aside', () => {
  // `/repo` prints `/repo archive <key> hides this line` beside a set-aside; typed, it toasted "f2 is out of the
  // sidebar — /repo add puts it back" to every client while the live f2 row stayed where it was, and the
  // `/repo add <key>` it prescribed dead-ended on a key that is no folder (R20 review, M7). A set-aside is a line
  // of `/repo`, and hiding it is the whole of what either word can do to one.
  it('hides the line in its own words, says the same to every client, and names nothing about the sidebar', async () => {
    const { ask, held, said } = withAside();
    const answer = await repoCommand(ask, ['archive', ASIDE]);
    expect(answer).toMatch(HIDDEN);
    expect([held().repos, held().archived]).toEqual([[], [ASIDE]]);
    const left = said.flatMap((e) => (e.type === 'repo.left' ? [e] : []));
    expect(left).toMatchObject([{ path: ASIDE, name: 'f2', removed: false, tasks: 1 }]);
    expect(left[0]?.label).toMatch(/^f2 \(until /u);
    expect(await repoCommand(ask, [])).not.toContain('(until');
    // …and a bare name still means the project that is there, whose row leaves the sidebar the usual way.
    expect(await repoCommand(ask, ['archive', 'f2'])).toContain('f2 is out of the sidebar');
  });

  it('is what remove does to one too — there is nothing held under a set-aside to card about', async () => {
    const { ask, said } = withAside();
    expect(await repoCommand(ask, ['remove', ASIDE])).toMatch(HIDDEN);
    expect(ask.asker.pending()).toEqual([]);
    expect(said.filter((e) => e.type === 'repo.left')).toMatchObject([{ path: ASIDE, removed: false }]);
  });

  it('^Z says the line is listed again, and a live repo that it is back in the sidebar', () => {
    const { ask } = withAside();
    expect(restoreLine(ask, ASIDE)).toMatch(/^f2 \(until \d+ \w+\) is listed by \/repo again$/u);
    expect(restoreLine(ask, DESKTOP)).toBe('f2 is back in the sidebar');
  });
});

/** A checkout to remove from, with a worktree briefy made for it and a file of a known size in it — so what the
 *  card promises can be counted rather than believed. `worktrees` is briefy's own home for this one test. */
const MB = 1024 * 1024;
const holding = (name: string): Options & { readonly here: string; readonly worktrees: string } => {
  const here = checkout();
  const worktrees = mkdtempSync(join(tmpdir(), name));
  const dir = join(worktreeRoot(here, worktrees), 'task-1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'checkout.bin'), Buffer.alloc(MB));
  return { ...options(here, store([here]), { ...DEFAULT_CONFIG, repos: [here] }, { worktrees }), here, worktrees };
};

describe('/repo remove', () => {
  it('raises one card naming what goes and what is kept, and the answer takes it', async () => {
    const o = holding('briefy-wt-');
    const here = o.here;
    const run = repoCommand(o.ask, ['remove', here]);
    const card = await raised(o, run);
    expect(card.text).toContain(`remove ${basename(here)} from briefy?`);
    expect(card.text).toContain('goes: 1 working copy · 1.0 MB under ');
    expect(card.text).toContain(`kept: your folder at ${here} — not one file of it is touched, .git included`);
    expect(card.options).toEqual(['remove', 'keep it']);
    // Task row 104: leaving starts the folder's chat again, and the card says so before anyone takes it.
    expect(card.text).toContain('kept: its chat, put away — it starts fresh there');
    o.ask.asker.answer(card.questionId, 'remove');
    expect(await run).toContain('is out of briefy — 1 working copy (1.0 MB) cleaned up');
    expect(await run).toContain('its chat is put away; ^Z puts the row and the chat back');
    // …and where its chat began before, for `^Z` to give back: the first line, for a folder never cleared.
    expect(o.said.filter((e) => e.type === 'repo.left')).toMatchObject([{ removed: true, worktrees: 1, bytes: MB, chat: 0 }]);
  });

  // The promise of the item, proved rather than commented: every entry of the repo folder, top to bottom and
  // `.git` included, is the same list after the card is answered as it was before it.
  it('leaves the repo folder exactly as it was, and removes only what is under ~/.briefy', async () => {
    const o = holding('briefy-wt-untouched-');
    const ls = (): readonly string[] => readdirSync(o.here, { recursive: true }).map(String).sort();
    const before = ls();
    expect(await answering(o, 'remove', repoCommand(o.ask, ['remove', o.here]))).toContain('is untouched');
    expect(ls()).toEqual(before);
    // …and briefy's own directory for that repo is the one thing that went.
    expect(readdirSync(o.worktrees)).toEqual([]);
  });

  // A folder with no git is a sidebar row only while it is attached, and in no config list (§4b): the owner's `cv`
  // answered "no repo named" (2026-10-08). Its card promises no `.git` and no branch, and the answer hides its row.
  it('finds a bare folder by its attachment, cards it without git\'s words, and hides its row', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'briefy-bare-rm-'));
    const o = options(bare, store([]), DEFAULT_CONFIG, { attached: [bare] });
    const run = repoCommand(o.ask, ['remove', bare]);
    const card = await raised(o, run);
    expect(card.text).toContain(`kept: your folder at ${bare} — not one file of it is touched`);
    expect(card.text).not.toContain('.git');
    expect(card.text).not.toContain('branch');
    o.ask.asker.answer(card.questionId, 'remove');
    expect(await run).toContain('is out of briefy');
    expect(o.held().archived).toEqual([bare]);
  });

  it('takes nothing at all when the card is not taken', async () => {
    const o = holding('briefy-wt-kept-');
    expect(await answering(o, 'keep it', repoCommand(o.ask, ['remove', o.here]))).toContain('is still here — nothing was touched');
    expect(o.held().repos).toEqual([o.here]);
    expect(readdirSync(o.worktrees).length).toBe(1);
  });

  // Stopped mid-leg, a task's last commit sits on the detached HEAD the watch never moved its branch to (1.40), and
  // another's edit was never committed: the card said the work is kept on its branch and said nothing of either,
  // and the answer took both (tasks 2026-09-25 row 7). The card names each; a clean checkout it does not.
  it('names on the card the tasks whose work no branch holds, and still touches nothing in the repo', async () => {
    const here = checkout();
    const worktrees = mkdtempSync(join(tmpdir(), 'briefy-wt-unsaved-'));
    const s = store([]);
    const task = (branch: string, brief: string, name = ''): { readonly id: string; readonly path: string } => {
      const path = join(worktreeRoot(here, worktrees), 'feat', branch);
      execFileSync('git', ['-C', here, 'worktree', 'add', '-q', '--detach', path]);
      execFileSync('git', ['-C', here, 'branch', `feat/${branch}`]);
      const id = s.addTask(brief, 'implement');
      if (!id.ok) throw id.error;
      s.updateTask(id.value, { name, repo: here, state: 'failed', worktree: path, branch: `feat/${branch}` });
      return { id: id.value, path };
    };
    const [ahead, edited] = [task('ahead', 'The last leg', 'Recover the last commit'), task('edited', '')];
    task('clean', 'Saved checkout');
    execFileSync('git', ['-C', ahead.path, 'commit', '-q', '--allow-empty', '-m', 'the last leg'], { env: WHO });
    writeFileSync(join(edited.path, 'draft.txt'), 'unfinished');
    const o = options(here, s, { ...DEFAULT_CONFIG, repos: [here] }, { worktrees });
    const tips = (): string => execFileSync('git', ['-C', here, 'for-each-ref', 'refs/heads'], { encoding: 'utf8' });
    const before = tips();
    const removing = repoCommand(o.ask, ['remove', here]);
    const card = await raised(o, removing);
    expect(card.text).toContain('goes too: work in Recover the last commit · planned work that no branch holds');
    expect(card.text).not.toContain('Saved checkout');
    expect(card.text).not.toMatch(/#\d+|\bg\d+\b/u);
    expect(o.ask.asker.pending()[0]?.consequences?.['remove']).toContain('Recover the last commit · planned work lose what no branch holds');
    expect(await answering(o, 'remove', removing)).toContain('is out of briefy');
    expect(tips()).toBe(before);
  });

  // What git ignores is never in a branch, and the card's look for unsaved work does not see it: a task's film went
  // with its checkout. It goes aside first, and the answer names it and where.
  it('keeps aside what git ignores that a task made, and names it in the answer', async () => {
    const here = checkout();
    writeFileSync(join(here, '.gitignore'), 'out/\n');
    execFileSync('git', ['-C', here, 'add', '.gitignore']);
    execFileSync('git', ['-C', here, 'commit', '-q', '-m', 'ignore out'], { env: WHO });
    const worktrees = mkdtempSync(join(tmpdir(), 'briefy-wt-ignored-'));
    const path = join(worktreeRoot(here, worktrees), 'feat', 'film');
    execFileSync('git', ['-C', here, 'worktree', 'add', '-q', '-b', 'feat/film', path]);
    mkdirSync(join(path, 'out'));
    writeFileSync(join(path, 'out', 'demo.mp4'), Buffer.alloc(2048));
    const o = options(here, store([]), { ...DEFAULT_CONFIG, repos: [here] }, { worktrees });
    const said = await answering(o, 'remove', repoCommand(o.ask, ['remove', here]));
    expect(said).toContain('is out of briefy');
    const folder = /kept 1 file git ignores \(2 KB\) in (.+): out$/u.exec(said)?.[1] ?? '';
    expect(readdirSync(join(folder, 'out'))).toEqual(['demo.mp4']);
    expect(readdirSync(worktrees)).toEqual([]);
  });

  // The refusal. A worker is in that checkout; the row may not go out from under it, and the sentence says what
  // to do rather than only saying no (R17).
  it('refuses while a task is still running there, and raises no card at all', async () => {
    const here = checkout();
    const s = openStore(':memory:');
    if (!s.ok) throw s.error;
    const id = s.value.addTask('work', 'implement');
    if (!id.ok) throw id.error;
    s.value.updateTask(id.value, { repo: here, state: 'running' });
    const o = options(here, s.value, { ...DEFAULT_CONFIG, repos: [here] });
    expect(await repoCommand(o.ask, ['remove', here])).toContain('has 1 task still running — briefy will not take a project out from under a worker');
    expect(o.ask.asker.pending()).toEqual([]);
    expect(o.held().repos).toEqual([here]);
  });
});
