import { existsSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { gitSync, headSha, tempDir, tempRepo, workedCheckout } from '../workers/fixture.js';
import { RULES_FILES } from '../workers/rules-files.js';
import * as daemonGitModule from '../workers/daemon-git.js';
import { err } from '../core/result.js';
import { roomOnlyAdapters } from '../workers/index.js';
import { unjailed } from '../workers/jail.js';
import { OWN as AS_YOU } from '../workers/own-fixture.js';
import { PLUGINS } from '../workers/own-files.js';
import { TerminalEnvironment } from '../workers/terminal-env.js';
import { ownPaths, uncommittedWork } from '../workers/worktree.js';
import { treeNow } from './work-now.js';
import { readTurns, sweepLedgers, turnLedger, turnRef } from './room-ledger.js';

const put = (dir: string, file: string, text: string): void => {
  writeFileSync(join(dir, file), text);
};
const read = (dir: string, file: string): string => readFileSync(join(dir, file), 'utf8');
const LONG_AGO = new Date('2020-01-01T00:00:00Z');
/** A rules file Briefy writes into every checkout it cuts, kept out of git's sight. */
const OWN = RULES_FILES[0];

describe('the turn ledger (rooms P2, task row 6)', () => {
  it('keeps the checkout before and after each turn, and undoes turns newest first — new files and a shell’s edits too', async () => {
    const { repo, w } = await workedCheckout();
    const head = headSha(w.path);
    const ledger = turnLedger(w);
    put(w.path, 'a.txt', 'one\n');
    await ledger.asked('make a say two');
    put(w.path, 'a.txt', 'two\n');
    put(w.path, 'new.txt', 'new\n');
    await ledger.ended();
    await ledger.asked('add b');
    put(w.path, 'b.txt', 'b\n');
    await ledger.ended();
    const turns = await ledger.turns();
    expect(turns.map((t) => [t.n, t.asked])).toEqual([[1, 'make a say two'], [2, 'add b']]);
    // A turn's own diff is its `after` read against its parent, the `before`.
    expect(gitSync(repo, ['diff', '--name-only', `${turnRef(w.branch, 1, 'after')}^`, turnRef(w.branch, 1, 'after')]).split('\n')).toEqual(['a.txt', 'new.txt']);
    const second = await ledger.undo(null);
    expect(second.ok && second.value).toMatch(/^back to before turn 2 · 1 file back as it was/u);
    expect(existsSync(join(w.path, 'b.txt'))).toBe(false);
    expect(read(w.path, 'a.txt')).toBe('two\n');
    const first = await ledger.undo(null);
    expect(first.ok && first.value).toMatch(/^back to before turn 1 · 2 files back as they were/u);
    expect(read(w.path, 'a.txt')).toBe('one\n');
    expect(existsSync(join(w.path, 'new.txt'))).toBe(false);
    // Nothing of yours moved: HEAD, the branch, and nothing staged.
    expect(headSha(w.path)).toBe(head);
    expect(gitSync(w.path, ['diff', '--cached', '--name-only'])).toBe('');
    expect((await ledger.turns()).map((t) => t.undone !== null)).toEqual([true, true]);
    expect(read(w.path, 'a.txt')).toBe('one\n');
  });

  it('keeps what was there when a turn is undone, and a named turn takes every turn after it back too', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    for (const n of [1, 2, 3]) {
      await ledger.asked(`turn ${String(n)}`);
      put(w.path, `f${String(n)}.txt`, `${String(n)}\n`);
      await ledger.ended();
    }
    put(w.path, 'mine.txt', 'my own edit\n');
    const undone = await ledger.undo(2);
    expect(undone.ok).toBe(true);
    expect(['f1.txt', 'f2.txt', 'f3.txt', 'mine.txt'].map((f) => existsSync(join(w.path, f)))).toEqual([true, false, false, false]);
    expect(gitSync(w.path, ['show', `${turnRef(w.branch, 2, 'undone')}:mine.txt`])).toBe('my own edit');
    expect((await ledger.turns()).map((t) => t.undone !== null)).toEqual([false, true, true]);
    expect(await ledger.undo(9)).toEqual({ ok: false, error: 'it has no turn 9 — /turns lists them' });
  });

  it('passes over a turn that changed nothing, and ends an unsaid turn at the next prompt', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    await ledger.asked('only a question');
    await ledger.ended();
    expect(await ledger.undo(null)).toEqual({ ok: false, error: 'no turn of its own has changed a file yet — nothing to undo' });
    await ledger.asked('an edit, then an interrupt no hook says');
    put(w.path, 'half.txt', 'half\n');
    await ledger.asked('the next prompt');
    const [, interrupted] = await ledger.turns();
    expect(interrupted?.after).not.toBeNull();
    expect(gitSync(w.path, ['show', `${interrupted?.after ?? ''}:half.txt`])).toBe('half');
  });

  it('writes only what differs: Briefy’s own files and a linked node_modules are left alone', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    const modules = await tempDir();
    symlinkSync(modules, join(w.path, 'node_modules'));
    put(w.path, OWN, 'briefy’s compiled rules\n');
    utimesSync(join(w.path, OWN), LONG_AGO, LONG_AGO);
    await ledger.asked('touch a file');
    put(w.path, 'x.txt', 'x\n');
    await ledger.ended();
    expect((await ledger.undo(null)).ok).toBe(true);
    expect(statSync(join(w.path, OWN)).mtime).toEqual(LONG_AGO);
    expect(read(w.path, OWN)).toBe('briefy’s compiled rules\n');
    expect(existsSync(join(w.path, 'node_modules'))).toBe(true);
  });

  it('is read back from its refs by a new ledger — a restart loses no turn — and swept once its branch is gone', async () => {
    const { repo, w } = await workedCheckout('feat/kept');
    const ledger = turnLedger(w);
    await ledger.asked('first\n\nwith a second paragraph');
    await ledger.ended();
    const again = await readTurns(w);
    expect(again?.map((t) => [t.n, t.asked, t.after !== null])).toEqual([[1, 'first\n\nwith a second paragraph', true]]);
    gitSync(repo, ['update-ref', 'refs/briefy/room/feat/gone/1/before', headSha(repo)]);
    await sweepLedgers(repo);
    expect(gitSync(repo, ['for-each-ref', '--format=%(refname)', 'refs/briefy/room/'])).toBe([turnRef('feat/kept', 1, 'after'), turnRef('feat/kept', 1, 'before')].join('\n'));
  });

  // Task row 113: a switch hands the next CLI each ask with the answer it got, so each turn keeps its CLI's last word.
  it('keeps what its CLI said at each turn’s end — read as the end is kept — and reads it back after a restart', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    let said = '';
    await ledger.asked('add a.txt');
    const ended = ledger.ended(() => said);
    // The CLI's last word lands just after the turn's end: it is read as the snapshot is written.
    said = 'wrote a.txt\n\nand a test for it';
    expect((await ended)?.said).toBe('wrote a.txt\n\nand a test for it');
    await ledger.asked('go on');
    await ledger.ended();
    expect((await readTurns(w))?.map((t) => [t.asked, t.said])).toEqual([['add a.txt', 'wrote a.txt\n\nand a test for it'], ['go on', '']]);
  });

  // An agent's answer to a phone's line must be kept with its turn: the end is heard first, the word after.
  it('keeps a word heard after its turn’s end was kept with that end — once, the turn’s files as they were', async () => {
    const { w } = await workedCheckout();
    const ledger = turnLedger(w);
    await ledger.said('before any turn');
    await ledger.asked('add a.txt');
    put(w.path, 'a.txt', 'one\n');
    // A turn still open keeps its word at its end, never before it.
    await ledger.said('too early');
    const ended = await ledger.ended();
    expect(ended?.said).toBe('');
    await ledger.said('wrote a.txt');
    await ledger.said('a later word is another’s');
    const [turn] = await ledger.turns();
    expect([turn?.said, turn?.after === ended?.after]).toEqual(['wrote a.txt', false]);
    expect(gitSync(w.repo, ['diff', '--name-only', `${turn?.before ?? ''}..${turn?.after ?? ''}`])).toBe('a.txt');
    // After a restart it is read back from the ref.
    expect((await readTurns(w))?.map((t) => [t.asked, t.said])).toEqual([['add a.txt', 'wrote a.txt']]);
  });

  it('reads turns git could not list as unread, never as none: no turn is numbered over a kept one, nothing undone', async () => {
    const { w } = await workedCheckout('feat/unlisted');
    const unlisted = { ...w, repo: join(w.path, 'no-such-repo') };
    expect(await readTurns(unlisted)).toBeNull();
    const ledger = turnLedger(unlisted);
    await ledger.asked('first');
    expect(await ledger.undo(null)).toEqual(err('this room’s turns could not be read, so nothing was undone'));
    expect(gitSync(w.repo, ['for-each-ref', 'refs/briefy/room/feat/unlisted/'])).toBe('');
  });
});

// The tree a room is handed on from, and what its work is read as, holds none of Briefy's own files: where the reset
// that takes them out fails, both ways, no tree is made.
describe('the tree of a checkout as it stands', () => {
  it('is made of nothing where Briefy’s own files could not be taken out: git’s words, and its throwaway index gone', async () => {
    const { w } = await workedCheckout('feat/held');
    writeFileSync(join(w.path, 'work.txt'), 'the work\n');
    const LOCKED = 'fatal: Unable to create index.lock: File exists.', real = daemonGitModule.daemonGit, resets: string[][] = [], indexes: string[] = [];
    const held = vi.spyOn(daemonGitModule, 'daemonGit').mockImplementation((at, args, io) => {
      if (args[0] !== 'reset') return real(at, args, io);
      resets.push(args.slice(0, 3));
      indexes.push(io?.index ?? '');
      return Promise.resolve(err(new Error(LOCKED)));
    });
    try {
      expect(await treeNow(w.path, await ownPaths(w.path))).toEqual(err(LOCKED));
    } finally { held.mockRestore(); }
    expect(resets).toEqual([['reset', '-q', '--no-refresh'], ['reset', '-q', '--']]);
    expect(indexes.map((at) => at !== '' && !existsSync(dirname(at)))).toEqual([true, true]);
  });
});

// The undo moves the files back, then puts your staging back on HEAD: where that fails, what is staged is said.
describe('an undo whose staging could not be put back on HEAD', () => {
  it('takes the files back and says what is still staged, with the command that puts it back', async () => {
    const { w } = await workedCheckout('feat/staged');
    const ledger = turnLedger(w);
    await ledger.asked('add b');
    put(w.path, 'b.txt', 'b\n');
    gitSync(w.path, ['add', 'b.txt']);
    await ledger.ended();
    const LOCKED = 'fatal: Unable to create index.lock: File exists.', real = daemonGitModule.daemonGit;
    const held = vi.spyOn(daemonGitModule, 'daemonGit').mockImplementation((at, args, io) => (args.join(' ') === 'reset -q' ? Promise.resolve(err(new Error(LOCKED))) : real(at, args, io)));
    const undone = await (async () => { try { return await ledger.undo(null); } finally { held.mockRestore(); } })();
    expect(undone.ok ? undone.value.split(' · ').slice(0, 3) : undone.error).toEqual(['back to before turn 1', '1 file back as it was', `your staging could not be put back on HEAD (${LOCKED}), so what was staged before the undo still is — \`git reset -q\` in ${w.path} puts it back`]);
    expect([existsSync(join(w.path, 'b.txt')), gitSync(w.path, ['diff', '--cached', '--name-only'])]).toEqual([false, 'b.txt']);
  });
});

describe('Briefy’s plugin in the checkout of a Goose tab with no sandbox', () => {
  it.each(['a checkout of its own', 'the user’s own checkout'])('is in no commit, diff, review or kept turn, in %s', async (where) => {
    const { path, branch, repo } = where === 'a checkout of its own' ? (await workedCheckout()).w : await tempRepo().then((made) => ({ path: made, branch: 'main', repo: made }));
    const door = roomOnlyAdapters().find((each) => each.capability.id === 'goose')?.room, home = realpathSync(await tempDir());
    const environment = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', GOOSE_PATH_ROOT: home, GOOSE_PROVIDER: 'openai' }), own = await ownPaths(path);
    const trees = async (): Promise<unknown> => [await uncommittedWork(path), await treeNow(path, own)], before = await trees();
    await door?.prepare?.({ home, cwd: path, file: '/goose', jail: unjailed(), reads: () => true, own: AS_YOU, environment });
    const plugin = readdirSync(join(path, PLUGINS))[0] ?? '';
    expect([await trees(), plugin]).toEqual([before, expect.stringMatching(/^briefy-tab-/u)]);
    const ledger = turnLedger({ path, branch, repo });
    await ledger.asked('make a note');
    put(path, 'note.txt', 'made\n');
    await ledger.ended();
    gitSync(path, ['add', '-A']);
    gitSync(path, ['commit', '-qm', 'the work']);
    for (const kept of ['HEAD', turnRef(branch, 1, 'before'), turnRef(branch, 1, 'after')]) expect(gitSync(path, ['ls-tree', '-r', '--name-only', kept])).not.toContain(plugin);
  });
});
