// A checkout's heavy answers kept per repo (`kept-answers.ts`): given again while unchanged, kept apart by repo and
// by inputs, let go by `forget` — and a read that was out when they were let go never puts its answer back.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { shelf } from './kept-answers.js';

const FRESH_MS = 2000;

/** A shelf on a clock the test moves, and a read that counts how often it ran and answers what `answers` says. */
const stand = () => {
  const clock = { at: 0 };
  const s = shelf<string>({ freshMs: FRESH_MS, now: () => clock.at });
  const reads = { n: 0 };
  const read = (answer: string) => (): Promise<Result<string, string>> => {
    reads.n += 1;
    return Promise.resolve(ok(answer));
  };
  return { clock, s, reads, read };
};

/** A read the test finishes by hand. */
const held = () => {
  const open: { finish: (r: Result<string, string>) => void } = { finish: () => undefined };
  const answer = new Promise<Result<string, string>>((resolve) => {
    open.finish = resolve;
  });
  return { open, read: () => answer };
};

describe('kept answers', () => {
  it('gives an unchanged repo its kept answer again, and reads again once git moved or it aged', async () => {
    const { clock, s, reads, read } = stand();
    expect(await s.kept('/a', 'state', 'one', read('first'))).toEqual(ok('first'));
    clock.at = FRESH_MS - 1;
    expect(await s.kept('/a', 'state', 'one', read('second'))).toEqual(ok('first'));
    expect(reads.n).toBe(1);
    expect(await s.kept('/a', 'state', 'two', read('moved'))).toEqual(ok('moved'));
    clock.at += FRESH_MS;
    expect(await s.kept('/a', 'state', 'two', read('aged'))).toEqual(ok('aged'));
    expect(reads.n).toBe(3);
  });

  it('keeps each repo, and each of its inputs, apart', async () => {
    const { s, reads, read } = stand();
    expect(await s.kept('/a', 'files:2', 'x', read('a2'))).toEqual(ok('a2'));
    expect(await s.kept('/b', 'files:2', 'x', read('b2'))).toEqual(ok('b2'));
    expect(await s.kept('/a', 'files:2000', 'x', read('a2000'))).toEqual(ok('a2000'));
    expect([await s.kept('/a', 'files:2', 'x', read('no')), await s.kept('/b', 'files:2', 'x', read('no')), await s.kept('/a', 'files:2000', 'x', read('no'))]).toEqual([ok('a2'), ok('b2'), ok('a2000')]);
    expect(reads.n).toBe(3);
    // Forgetting one repo leaves the other's.
    s.forget('/a');
    expect([await s.kept('/a', 'files:2', 'x', read('a2 now')), await s.kept('/b', 'files:2', 'x', read('no'))]).toEqual([ok('a2 now'), ok('b2')]);
  });

  it('shares one read among asks that meet it', async () => {
    const { s } = stand();
    const one = held();
    const runs = { n: 0 };
    const read = () => {
      runs.n += 1;
      return one.read();
    };
    const asks = [s.kept('/a', 'state', 'x', read), s.kept('/a', 'state', 'x', read), s.kept('/a', 'state', 'x', read)];
    one.open.finish(ok('shared'));
    expect(await Promise.all(asks)).toEqual([ok('shared'), ok('shared'), ok('shared')]);
    expect(runs.n).toBe(1);
  });

  it('never keeps a read that was out when the repo was forgotten, and the next ask reads again', async () => {
    const { s, reads, read } = stand();
    const stale = held();
    const before = s.kept('/a', 'state', 'x', stale.read);
    s.forget('/a');
    const after = s.kept('/a', 'state', 'x', read('current'));
    stale.open.finish(ok('stale'));
    expect(await before).toEqual(ok('stale'));
    expect(await after).toEqual(ok('current'));
    expect(await s.kept('/a', 'state', 'x', read('no'))).toEqual(ok('current'));
    expect(reads.n).toBe(1);
    // Nor does a read forgotten before it fails take the newer answer away with it.
    const failing = held();
    const out = s.kept('/a', 'other', 'x', failing.read);
    s.forget('/a');
    expect(await s.kept('/a', 'other', 'x', read('newer'))).toEqual(ok('newer'));
    failing.open.finish(err('stopped'));
    expect(await out).toEqual(err('stopped'));
    expect(await s.kept('/a', 'other', 'x', read('no'))).toEqual(ok('newer'));
  });

  it('lets a failed or thrown read go, so the next ask tries again and says what failed', async () => {
    const { s, read } = stand();
    expect(await s.kept('/a', 'state', 'x', () => Promise.resolve(err('the diff reader stopped')))).toEqual(err('the diff reader stopped'));
    expect(await s.kept('/a', 'state', 'x', read('retried'))).toEqual(ok('retried'));
    await expect(s.kept('/a', 'files:2', 'x', () => Promise.reject(new Error('read failed')))).rejects.toThrow('read failed');
    expect(await s.kept('/a', 'files:2', 'x', read('again'))).toEqual(ok('again'));
  });

  it.each([
    { name: 'an explicit cap', options: { most: 2 }, most: 2, count: 20 },
    { name: 'the production default', options: {}, most: 64, count: 80 },
  ])('bounds pending and completed reads with $name without losing callers or sharing', async ({ options, most, count }) => {
    const s = shelf<string>({ freshMs: FRESH_MS, now: () => 0, ...options });
    const runs = { n: 0 };
    const counted = (read: () => Promise<Result<string, string>>) => () => {
      runs.n += 1;
      return read();
    };
    const pending = Array.from({ length: count }, (_, i) => ({ key: String(i), ...held() }));
    const asks = pending.map((p) => s.kept('/a', p.key, 'x', counted(p.read)));
    const newest = String(count - 1);
    const shared = s.kept('/a', newest, 'x', counted(() => Promise.resolve(ok('duplicate'))));
    await Promise.resolve();
    expect(runs.n).toBe(count);
    expect(shared).toBe(asks.at(-1));
    const retained = pending.slice(-most);
    const checkSurvivors = async (survivors: typeof retained): Promise<void> => {
      for (const p of survivors) {
        expect(await s.kept('/a', p.key, 'x', counted(() => Promise.resolve(ok('unexpected read'))))).toEqual(ok(p.key));
      }
    };
    // Finish newest first: completion order must not reorder the oldest-read eviction policy.
    for (const p of retained.toReversed()) p.open.finish(ok(p.key));
    expect(await Promise.all(asks.slice(-most))).toEqual(retained.map((p) => ok(p.key)));
    expect(await shared).toEqual(ok(newest));
    await checkSurvivors(retained);
    expect(runs.n).toBe(count);
    expect(await s.kept('/a', 'extra', 'x', counted(() => Promise.resolve(ok('extra'))))).toEqual(ok('extra'));

    // Evicted pending reads still settle, but cannot reclaim a slot or displace retained answers.
    for (const p of pending.slice(0, -most).toReversed()) p.open.finish(ok(p.key));
    expect(await Promise.all(asks)).toEqual(pending.map((p) => ok(p.key)));
    await checkSurvivors(retained.slice(1));
    expect(runs.n).toBe(count + 1);
    // Check newest survivors first, then every evicted key: exactly those reads must run again.
    for (const p of pending.slice(0, count - most + 1)) {
      expect(await s.kept('/a', p.key, 'x', counted(() => Promise.resolve(ok('read again'))))).toEqual(ok('read again'));
    }
    expect(runs.n).toBe(count + 1 + count - most + 1);
  });
});

// 2026-10-23: a worker switched to drew its diff a second late, read again from ~17 git processes because the worker
// had moved. `fresher` hands back the last good answer while the read of what moved is out, and the new one once it
// lands — Cursor's review view and Claude Code's diff both show what they have and read on.
describe('fresher', () => {
  it('hands back the last good answer while the newer read is out, then the newer one; kept waits as before', async () => {
    const shelved = shelf<string>({ freshMs: 60_000 });
    let release: (r: Result<string, string>) => void = () => undefined;
    const slow = (): Promise<Result<string, string>> => new Promise((resolve) => { release = resolve; });
    expect(await shelved.fresher('/r', 'k', 's1', () => Promise.resolve(ok('first')))).toEqual(ok('first'));
    expect(await shelved.fresher('/r', 'k', 's2', slow)).toEqual(ok('first'));
    expect(await shelved.fresher('/r', 'k', 's2', slow)).toEqual(ok('first'));
    release(ok('second'));
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(await shelved.fresher('/r', 'k', 's2', slow)).toEqual(ok('second'));
    let waited = false;
    const pending = shelved.kept('/r', 'k', 's3', slow).then((r) => { waited = true; return r; });
    await Promise.resolve();
    expect(waited).toBe(false);
    release(ok('third'));
    expect(await pending).toEqual(ok('third'));
  });
});
