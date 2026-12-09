// The diff reader (`diff-hub.ts`, `diff-thread.ts`): a diff is read into hunks, and a checkout's files and state are
// read, on a thread beside the daemon's loop, which goes on answering while it waits; the answer is what the loop
// itself would have read; and a thread that stops mid-question answers every question it owed with why, and the next
// one starts another; and a read that throws fails only its own question, with what the loop threw.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { listFiles } from '../core/files.js';
import { hunksOf, takeBack, type WantedHunk } from '../core/hunks.js';
import { toError } from '../core/result.js';
import { within } from '../harness/changes.js';
import { weighed } from '../harness/speed-fixture.js';
import { repoState } from '../core/repo-state.js';
import { filesOff, forgetRepo, hunksOff, stateOff, takeOff } from './diff-hub.js';
import { tempDir, tempRepo } from './fixture.js';
import { gitIn } from './worktree.js';

/** How often the loop itself walked a checkout or read its state: the thread loads its own copies, which this never counts. */
const onLoop = vi.hoisted(() => ({ files: 0, state: 0 }));
vi.mock('../core/files.js', async (load) => {
  const real = await load<typeof import('../core/files.js')>();
  return { ...real, listFiles: (...a: Parameters<typeof real.listFiles>) => { onLoop.files += 1; return real.listFiles(...a); } };
});
/** The questions put to the thread, by kind: two asks that meet share one read (`kept-answers.ts`). */
const asked = vi.hoisted(() => new Map<string, number>());
vi.mock('./thread-hub.js', async (load) => (await import('./thread-fixture.js')).threadAsksCounted(load<typeof import('./thread-hub.js')>, asked));
vi.mock('../core/repo-state.js', async (load) => {
  const real = await load<typeof import('../core/repo-state.js')>();
  return { ...real, repoState: (repo: string) => { onLoop.state += 1; return real.repoState(repo); } };
});

/** A diff of `files` files, each `hunks` hunks of `lines` changed lines. */
const diffOf = (o: { readonly files: number; readonly hunks: number; readonly lines: number }): string => {
  const out: string[] = [];
  for (let f = 0; f < o.files; f += 1) {
    out.push(`diff --git a/f${String(f)}.txt b/f${String(f)}.txt`, `--- a/f${String(f)}.txt`, `+++ b/f${String(f)}.txt`);
    for (let h = 0; h < o.hunks; h += 1) {
      const at = h * o.lines * 2 + 1;
      out.push(`@@ -${String(at)},${String(o.lines)} +${String(at)},${String(o.lines)} @@`);
      for (let l = 0; l < o.lines; l += 1) out.push(`-was ${String(f)} ${String(h)} ${String(l)}`);
      for (let l = 0; l < o.lines; l += 1) out.push(`+now ${String(f)} ${String(h)} ${String(l)}`);
    }
  }
  return `${out.join('\n')}\n`;
};

const SMALL = diffOf({ files: 3, hunks: 2, lines: 2 });
/** About 3 MB of diff, 10 000 hunks: read on the loop it is tens of milliseconds at the least, every one of them everyone's. */
const BIG = diffOf({ files: 40, hunks: 250, lines: 10 });
/** A cut that holds the first file whole and not the second. */
const ONE_FILE = 200;

const wanted = (diff: string, at: number): WantedHunk => {
  const h = hunksOf(diff)[at];
  if (h === undefined) throw new Error('fixture');
  return { file: h.file, lines: h.lines };
};

/** A hunk of the first file, with its lines on its class rather than its own. */
class Lineless implements WantedHunk {
  readonly file = 'f0.txt';
  static readonly none: readonly string[] = [];
  get lines(): readonly string[] {
    return Lineless.none;
  }
}

/** Turns of the loop that came round with `pending` still pending: none for an answer the loop worked out itself. */
const turnsWhile = async (pending: Promise<unknown>): Promise<number> => {
  const state = { settled: false };
  void pending.finally(() => {
    state.settled = true;
  });
  let turns = 0;
  for (;;) {
    await new Promise((resolve) => setImmediate(resolve));
    if (state.settled) return turns;
    turns += 1;
  }
};

describe('a diff read on a thread beside the loop', () => {
  it('answers the hunks the loop would have read, cut or whole, and none of an empty diff', async () => {
    expect(await hunksOff(SMALL)).toEqual({ ok: true, value: hunksOf(SMALL) });
    const cut = await hunksOff(SMALL, ONE_FILE);
    expect(cut).toEqual({ ok: true, value: hunksOf(within(SMALL, ONE_FILE).text) });
    expect(cut.ok && new Set(cut.value.map((h) => h.file))).toEqual(new Set(['f0.txt']));
    expect(await hunksOff('')).toEqual({ ok: true, value: [] });
  });

  it('finds the hunk to take back and its patch, and says null of one no longer there', async () => {
    const want = wanted(SMALL, 3);
    expect(await takeOff(SMALL, want)).toEqual({ ok: true, value: takeBack(SMALL, want) });
    expect(await takeOff(SMALL, { file: want.file, lines: ['+not in it'] })).toEqual({ ok: true, value: null });
  });

  it('leaves the loop answering everyone else while a big diff is read', async () => {
    // Handing the diff over weighs less than reading it on the loop (rule 3: weighed in reads, not timed).
    const onLoop = weighed(() => hunksOf(BIG));
    const asked: { read?: ReturnType<typeof hunksOff> } = {};
    const handed = weighed(() => { asked.read = hunksOff(BIG); });
    const { read } = asked;
    if (read === undefined) throw new Error('fixture');
    // The loop turns while the answer is pending: a status call, a key, another client's frame are answered.
    expect(await turnsWhile(read)).toBeGreaterThan(0);
    // The same read on the loop is done before the loop comes round once, so it is counted no turn at all.
    expect(await turnsWhile(Promise.resolve().then(() => hunksOf(BIG)))).toBe(0);
    expect(handed).toBeLessThan(onLoop);
    const hunks = await read;
    expect(hunks.ok && hunks.value.length).toBe(hunksOf(BIG).length);
  });

  it('answers every question it owed with why when the thread stops, and the next question starts another', async () => {
    // A question the thread cannot read stops it: a message carries an object's own fields and no more, so a hunk whose
    // lines its class keeps arrives without them.
    const broken = takeOff(SMALL, new Lineless());
    const waiting = hunksOff(BIG);
    const [failed, owed] = await Promise.all([broken, waiting]);
    expect(failed.ok ? '' : failed.error).toContain('the diff reader stopped');
    expect(owed.ok ? '' : owed.error).toMatch(/the diff reader (stopped|closed)/u);
    expect(await hunksOff(SMALL)).toEqual({ ok: true, value: hunksOf(SMALL) });
  });
});

const LIMIT = 2000;

/** `read` called with a limit its type refuses, as a caller that never checked one would. */
const withLimit = (read: (...a: never[]) => Promise<unknown>, ...a: readonly unknown[]): Promise<unknown> => Promise.resolve<unknown>(Reflect.apply(read, undefined, a));

/** A checkout with `files` committed files under `src/` and one file left uncommitted. */
const checkout = async (files: number): Promise<string> => {
  const repo = await tempRepo();
  mkdirSync(join(repo, 'src'));
  for (let i = 0; i < files; i += 1) writeFileSync(join(repo, 'src', `f${String(i)}.ts`), `export const f${String(i)} = ${String(i)};\n`);
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', `add ${String(files)} files`, '--no-verify']);
  writeFileSync(join(repo, 'loose.txt'), 'not yet\n');
  return repo;
};

describe("a checkout's files and state read on a thread beside the loop", () => {
  it('answers what the loop would have read, and none of a checkout with nothing in it', async () => {
    const repo = await checkout(3);
    expect(await filesOff(repo, LIMIT)).toEqual({ ok: true, value: await listFiles(repo, repo, LIMIT) });
    expect(await filesOff(repo, 2)).toEqual({ ok: true, value: await listFiles(repo, repo, 2) });
    const state = await stateOff(repo);
    expect(state).toEqual(await repoState(repo));
    expect(state.ok && state.value).toMatchObject({ branch: 'main', dirty: ['loose.txt'], ahead: null });
    expect(state.ok && state.value.commits[0]).toContain('add 3 files');
    expect(await filesOff(await tempDir(), LIMIT)).toEqual({ ok: true, value: [] });
  });

  it('reads the checkout as it is now on every ask, never an earlier answer', async () => {
    const repo = await checkout(1);
    const before = await filesOff(repo, LIMIT);
    writeFileSync(join(repo, 'later.txt'), 'new\n');
    execFileSync('git', ['-C', repo, 'add', '-A']);
    execFileSync('git', ['-C', repo, 'commit', '-qm', 'land later.txt', '--no-verify']);
    expect(before.ok && before.value).not.toContain('later.txt');
    const after = await filesOff(repo, LIMIT);
    expect(after.ok && after.value).toEqual(expect.arrayContaining(['later.txt', 'loose.txt']));
    const state = await stateOff(repo);
    expect(state.ok && [state.value.dirty, state.value.commits[0]]).toEqual([[], expect.stringContaining('land later.txt')]);
  });

  it('keeps one answer per repo and limit, shared by asks that meet it, and reads again once the repo is let go', async () => {
    const [repo, other] = [await checkout(1), await checkout(2)];
    const before = asked.get('files') ?? 0;
    // The same question while it is out is the same read; another limit or another repo is a read of its own. The
    // stamp is read before the shelf is asked (scale step 1), so the read is shared, not the promise.
    const [first, again] = [filesOff(repo, LIMIT), filesOff(repo, LIMIT)];
    const [one, theirs] = [filesOff(repo, 1), filesOff(other, LIMIT)];
    const mine = { ok: true, value: await listFiles(repo, repo, LIMIT) };
    expect([await first, await again, await one, await theirs]).toEqual([mine, mine, { ok: true, value: await listFiles(repo, repo, 1) }, { ok: true, value: await listFiles(other, other, LIMIT) }]);
    expect((asked.get('files') ?? 0) - before).toBe(3);
    const state = await stateOff(repo);
    // A file git has not been told of moves none of its files: it is in the answers once the repo is let go.
    writeFileSync(join(repo, 'unseen.txt'), 'new\n');
    forgetRepo(repo);
    const [files, now] = [await filesOff(repo, LIMIT), await stateOff(repo)];
    expect(files.ok && files.value).toContain('unseen.txt');
    expect([state.ok && state.value.dirty, now.ok && now.value.dirty]).toEqual([['loose.txt'], ['loose.txt', 'unseen.txt']]);
  });

  it('gives each of answers that overlap and finish out of order to the question that asked it', async () => {
    const [one, two] = [await checkout(1), await checkout(40)];
    const want = { oneFiles: await listFiles(one, one, LIMIT), twoFiles: await listFiles(two, two, LIMIT), oneState: await repoState(one), twoState: await repoState(two) };
    // A big diff in among them takes the thread longest: what was asked after it is not given its answer.
    const [big, twoState, oneFiles, oneState, twoFiles] = await Promise.all([hunksOff(BIG), stateOff(two), filesOff(one, LIMIT), stateOff(one), filesOff(two, LIMIT)]);
    expect(big.ok && big.value.length).toBe(hunksOf(BIG).length);
    expect({ oneFiles, twoFiles, oneState, twoState }).toEqual({ oneFiles: { ok: true, value: want.oneFiles }, twoFiles: { ok: true, value: want.twoFiles }, oneState: want.oneState, twoState: want.twoState });
  });

  it('leaves the loop answering everyone else while either is read, the reading done on the thread', async () => {
    const repo = await checkout(400);
    const before = { ...onLoop };
    const files = filesOff(repo, LIMIT);
    const state = stateOff(repo);
    const done = { files: false, state: false };
    void files.then(() => {
      done.files = true;
    });
    void state.then(() => {
      done.state = true;
    });
    // Another call answered from the loop meanwhile — a status, a key — is not kept waiting behind either.
    const unrelated = await new Promise<typeof done>((resolve) => setImmediate(() => {
        resolve({ ...done });
      }),
    );
    expect(unrelated).toEqual({ files: false, state: false });
    expect(await turnsWhile(Promise.all([files, state]))).toBeGreaterThan(0);
    expect((await files).ok && (await state).ok).toBe(true);
    // Neither was walked nor read on the loop: an answer the loop read itself, however it awaited, would count here.
    expect(onLoop).toEqual(before);
  });

  it('fails only the read that threw, with what the loop threw, and goes on answering the rest', async () => {
    const repo = await checkout(1);
    // A limit that is no number: the walk throws as it shares it out, on the loop as on the thread.
    const unusable = BigInt(LIMIT);
    const thrown = await withLimit(listFiles, repo, repo, unusable).then(() => '', (e: unknown) => toError(e).message);
    expect(thrown).not.toBe('');
    // A big diff asked beside it is still answered: the thread did not stop, it failed the one question.
    const [failed, beside] = await Promise.allSettled([withLimit(filesOff, repo, unusable), hunksOff(BIG)]);
    expect(failed.status === 'rejected' && toError(failed.reason).message).toBe(thrown);
    expect(beside.status === 'fulfilled' && beside.value.ok && beside.value.value.length).toBe(hunksOf(BIG).length);
    expect(await filesOff(repo, LIMIT)).toEqual({ ok: true, value: await listFiles(repo, repo, LIMIT) });
    // A folder git does not know is the state the loop gave it, git's failures and all.
    const bare = await tempDir();
    expect(await stateOff(bare)).toEqual(await repoState(bare));
  });

  it("reads the state in the repo's line at git, after what was queued before it", async () => {
    const repo = await checkout(1);
    // A commit queued first is in the state asked for after it, as it was when the loop read the state itself.
    writeFileSync(join(repo, 'loose.txt'), 'now\n');
    const added = gitIn(repo, ['add', '-A']);
    const committed = gitIn(repo, ['commit', '-qm', 'queued first', '--no-verify']);
    const state = await stateOff(repo);
    expect([(await added).ok, (await committed).ok]).toEqual([true, true]);
    expect(state.ok && [state.value.dirty, state.value.commits[0]]).toEqual([[], expect.stringContaining('queued first')]);
  });

  it('answers a read owed when the thread stops with why, and the next read starts another', async () => {
    const repo = await checkout(1);
    const broken = takeOff(SMALL, new Lineless());
    const [files, state] = [filesOff(repo, LIMIT), stateOff(repo)];
    expect((await broken).ok).toBe(false);
    for (const owed of [await files, await state]) expect(owed.ok ? '' : owed.error).toMatch(/the diff reader (stopped|closed)/u);
    expect(await stateOff(repo)).toEqual(await repoState(repo));
    expect(await filesOff(repo, LIMIT)).toEqual({ ok: true, value: await listFiles(repo, repo, LIMIT) });
  });
});
