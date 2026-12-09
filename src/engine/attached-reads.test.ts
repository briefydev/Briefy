// Where a read's answer lands (task row 112): the newest ask per folder wins, and a fetch with no session router
// draws only while the attachment it was asked under is still on screen.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { askedFrom, landedKeys, newestWins, retainedReads, retainedTabs, routedRead, sharedCalls } from './attached-reads.js';
import { attachmentReads, type HeldTab, type TabKey } from './attach.js';
import { inspectorFrame } from '../evals/board-frame-fixture.js';
import { planFrame, type Painted } from '../ui/screens/frame.js';
import { stand } from './loop-fixture.js';
import type { Extra } from '../ui/live.js';

describe('sharedCalls', () => {
  /** A client whose calls wait until `answer` lets the oldest go. */
  const held = () => {
    const calls: unknown[] = [];
    const open: ((r: Result<unknown, string>) => void)[] = [];
    let scope = '1:/a';
    const shared = sharedCalls({ call: (method, params) => { calls.push([method, params]); return new Promise((go) => { open.push(go); }); } }, () => scope);
    const answer = async (r: Result<unknown, string>): Promise<void> => {
      open.shift()?.(r);
      await new Promise((done) => setTimeout(done, 0));
    };
    const ask = (asker = 'pane', params: unknown = { taskId: '1' }): Promise<Result<unknown, string>> => shared(asker).call('task.hunks', params);
    /** The pane and a peek asking the same call while it is on its way, and what each was given once it answered `r`. */
    const twice = async (r: Result<unknown, string>): Promise<readonly Result<unknown, string>[]> => {
      const got = [ask('pane'), ask('peek')];
      await answer(r);
      return Promise.all(got);
    };
    return { calls, answer, ask, twice, move: (to: string) => { scope = to; } };
  };

  it('asks once while the same call is on its way, and gives every reader its answer', async () => {
    const h = held();
    expect(await h.twice(ok('change'))).toEqual([ok('change'), ok('change')]);
    expect(h.calls).toEqual([['task.hunks', { taskId: '1' }]]);
  });

  it('asks apart for other params, again once answered, and afresh for a new attachment', async () => {
    const h = held();
    void h.ask();
    void h.ask('pane', { taskId: '1', file: 'a.ts' });
    h.move('2:/b');
    void h.ask();
    expect(h.calls).toHaveLength(3);
    await h.answer(ok('first'));
    h.move('1:/a');
    void h.ask();
    expect(h.calls).toHaveLength(4);
  });

  it('asks afresh for the reader whose own call is on its way, and the next reader waits on that newer one', async () => {
    const h = held();
    const older = h.ask('pane');
    const newer = h.ask('pane');
    const joined = h.ask('peek');
    expect(h.calls).toHaveLength(2);
    await h.answer(ok('older'));
    void h.ask('files');
    expect(h.calls).toHaveLength(2);
    await h.answer(ok('newer'));
    expect(await Promise.all([older, newer, joined])).toEqual([ok('older'), ok('newer'), ok('newer')]);
  });

  it('hands a failure to every reader, and the next ask goes out again', async () => {
    const h = held();
    expect(await h.twice(err('git is not answering'))).toEqual([err('git is not answering'), err('git is not answering')]);
    void h.ask();
    expect(h.calls).toHaveLength(2);
  });
});

describe('newestWins', () => {
  it('lands an answer only where no newer ask has landed for its folder', () => {
    const order = newestWins();
    const [first, second] = [order.ask('/a'), order.ask('/a')];
    expect(order.lands(second, '/a')).toBe(true);
    order.done(second, '/a');
    expect(order.size).toBe(1);
    expect(order.lands(first, '/a')).toBe(false);
    order.done(first, '/a');
    expect(order.size).toBe(0);
    expect(order.lands(first, '/a')).toBe(false);
  });

  it('orders each folder on its own: a late answer for a project left still lands in its cache', () => {
    const order = newestWins();
    const forA = order.ask('/a');
    const forB = order.ask('/b');
    expect(order.lands(forB, '/b')).toBe(true);
    expect(order.lands(forA, '/a')).toBe(true);
  });

  it('retires N completed folders while keeping the watermark needed by an older pending owner', () => {
    const order = newestWins();
    const older = order.ask('/left');
    const newer = order.ask('/left');
    expect(order.lands(newer, '/left')).toBe(true);
    order.done(newer, '/left');
    for (let revision = 0; revision < 64; revision += 1) {
      const folder = `retained:${String(revision)}`;
      const ticket = order.ask(folder);
      expect(order.lands(ticket, folder)).toBe(true);
      order.done(ticket, folder);
      expect(order.size).toBe(1);
    }
    expect(order.lands(older, '/left')).toBe(false);
    order.done(older, '/left');
    expect(order.size).toBe(0);
  });
});

describe('landedKeys', () => {
  it('takes a key a land moved under the same attachment as the baseline, and asks on a new attachment or a move in one room', () => {
    const keys = landedKeys();
    const [kept, landed] = [{}, {}];
    expect(keys.news({ attached_seq: 1, attached: kept }, '1:3')).toBe(true);
    expect(keys.news({ attached_seq: 1, attached: kept }, '1:3')).toBe(false);
    expect(keys.news({ attached_seq: 1, attached: landed }, '1:1')).toBe(false);
    expect(keys.news({ attached_seq: 1, attached: landed }, '1:2')).toBe(true);
    expect(keys.news({ attached_seq: 2, attached: {} }, '2:2')).toBe(true);
  });

  it('asks again once forgotten, even across a land', () => {
    const keys = landedKeys();
    keys.news({ attached_seq: 1, attached: {} }, '1:3');
    keys.forget();
    expect(keys.news({ attached_seq: 1, attached: {} }, '1:1')).toBe(true);
  });
});

describe('askedFrom', () => {
  it('draws while its attachment is on screen and drops the answer once it has moved on', () => {
    let seq = 1;
    let drawn = 0;
    const to = askedFrom<number>({ state: () => ({ attached_seq: seq }), setExtra: (f) => { drawn = f(drawn); } });
    expect([to.here(), to.put((x) => x + 1), drawn]).toEqual([true, true, 1]);
    seq = 2;
    expect([to.here(), to.put((x) => x + 1), drawn]).toEqual([false, false, 1]);
  });

  it('routes through the session\'s own `asked` where it has one', () => {
    const routed = { folder: '/a', here: () => false, put: () => false };
    expect(askedFrom<number>({ state: () => ({ attached_seq: 1 }), setExtra: () => undefined, asked: () => routed })).toBe(routed);
  });

  it('releases ordering when a transport rejection is returned to the caller', async () => {
    const order = newestWins();
    const read = routedRead({
      state: () => ({ attached_seq: 1 }), setExtra: (f: (x: number) => number) => { f(0); },
      client: { call: () => Promise.reject(new Error('socket closed')) },
    }, order, { method: 'board.read', schema: z.number(), put: (_, value) => value });
    await expect(read).rejects.toThrow('socket closed');
    expect(order.size).toBe(0);
  });
});

/** Real pane frames, with daemon answers held independently from tab visibility and the five invalidation keys. */
const tabStand = () => {
  type Held = HeldTab<readonly Painted[], readonly string[], { readonly selected: string | null; readonly scroll: number }>;
  let seq = 1;
  let visible: string | null = 'board';
  const keys = new Map<string, TabKey>(['board', 'changes', 'review', 'checks'].map((tab) => [tab, { subject: 'task 1', revision: 1, cols: 120, rows: 40, theme: 'clay' }]));
  let drawn: Held | undefined;
  const failures: unknown[] = [];
  const calls: unknown[] = [];
  const answers: ((r: Result<unknown, string>) => void)[] = [];
  const tabs = retainedTabs<Held>({
    seq: () => seq, key: (tab) => keys.get(tab) ?? null, visible: () => visible,
    initial: () => ({ frame: null, data: [], local: { selected: null, scroll: 0 } }),
    draw: (_, value) => { drawn = value; },
    failed: (tab, message) => { failures.push([tab, message]); },
  });
  const order = newestWins();
  const read = (tab = 'board', params: unknown = { taskId: '1' }): Promise<readonly string[] | null> => routedRead({
    client: { call: (method, sent) => { calls.push([method, sent]); return new Promise((go) => { answers.push(go); }); } },
    state: () => ({ attached_seq: seq }), setExtra: () => { throw new Error('bypassed tab router'); }, asked: () => tabs.asked(tab),
  }, order, { method: 'board.read', params, schema: z.array(z.string()), put: (held, data) => ({ ...held, frame: null, data }) });
  const show = (tab: string | null): void => { visible = tab; tabs.sync(); };
  const change = (patch: Partial<TabKey>, tab = 'board'): void => {
    const key = keys.get(tab);
    if (key === undefined) throw new Error('missing tab key');
    keys.set(tab, { ...key, ...patch });
    tabs.sync();
  };
  const frame = planFrame(inspectorFrame('working', { depth: 'truecolor', theme: 'clay' }, { columns: 120, rows: 40 }));
  return { tabs, order, frame, read, calls, answers, failures, show, change, drawn: () => drawn, move: () => { seq += 1; tabs.sync(); }, remove: () => { keys.delete('board'); tabs.sync(); } };
};

describe('retained tab reads', () => {
  it('restores each hidden tab’s real frame, data, selection and scroll synchronously with no client calls', () => {
    const h = tabStand();
    for (const [i, tab] of ['board', 'changes', 'review', 'checks'].entries()) {
      h.show(tab);
      h.tabs.keep(tab, { frame: h.frame, data: [tab], local: { selected: String(i + 1), scroll: i + 3 } });
    }
    for (const [i, tab] of ['board', 'changes', 'review', 'checks'].entries()) {
      h.show(tab);
      expect(h.drawn()?.frame).toBe(h.frame);
      expect([h.drawn()?.data, h.drawn()?.local]).toEqual([[tab], { selected: String(i + 1), scroll: i + 3 }]);
    }
    expect(h.drawn()?.frame?.flatMap((row) => row.row?.cells.map((cell) => cell.text) ?? []).join('')).toContain('Board');
    expect(h.calls).toEqual([]);
  });

  it('reuses completed validated reads, including an empty answer, but separates params and tabs', async () => {
    const h = tabStand();
    const first = h.read();
    h.answers.shift()?.(ok([]));
    expect(await first).toEqual([]);
    const again = h.read();
    expect(h.drawn()?.data).toEqual([]);
    expect(await again).toEqual([]);
    expect(h.calls).toHaveLength(1);
    const asks = [h.read('board', { taskId: '2' }), h.read('review')];
    h.answers.shift()?.(ok(['task 2']));
    h.answers.shift()?.(ok(['review']));
    await Promise.all(asks);
    expect(h.tabs.held('review')?.data).toEqual(['review']);
    expect(h.calls).toHaveLength(3);
  });

  it('retains a read that finishes hidden, leaves the visible tab alone and reuses it when shown', async () => {
    const h = tabStand();
    const pending = h.read();
    h.show('checks');
    h.tabs.keep('checks', { frame: h.frame, data: ['checks'], local: { selected: 'lint', scroll: 4 } });
    h.answers.shift()?.(ok(['new board data']));
    expect(await pending).toBeNull();
    expect(h.drawn()?.data).toEqual(['checks']);
    h.show('board');
    expect(h.drawn()?.data).toEqual(['new board data']);
    expect(await h.read()).toEqual(['new board data']);
    expect(h.calls).toHaveLength(1);
  });

  it.each([
    { subject: 'task 2' }, { revision: 2 }, { cols: 80 }, { rows: 24 }, { theme: 'paper' as const },
  ])('invalidates frames and data and refuses pending answers when $subject $revision $cols $rows $theme changes', async (patch) => {
    const h = tabStand();
    h.tabs.keep('board', { frame: h.frame, data: ['old'], local: { selected: '1', scroll: 8 } });
    const pending = h.read();
    h.show('checks');
    h.change(patch);
    h.answers.shift()?.(ok(['stale']));
    expect(await pending).toBeNull();
    expect(h.tabs.held('board')).toBeUndefined();
    h.show('board');
    expect(h.drawn()).toEqual({ frame: null, data: [], local: { selected: null, scroll: 0 } });
    const fresh = h.read();
    h.answers.shift()?.(ok(['fresh']));
    expect(await fresh).toEqual(['fresh']);
    expect(h.calls).toHaveLength(2);
  });

  it('rejects an old generation after keys return, a reconnect, or the subject disappears', async () => {
    const h = tabStand();
    const first = h.read();
    h.change({ revision: 2 });
    h.change({ revision: 1 });
    const second = h.read();
    h.move();
    const third = h.read();
    h.remove();
    for (const answer of h.answers) answer(ok(['stale']));
    expect(await Promise.all([first, second, third])).toEqual([null, null, null]);
    expect(h.drawn()?.data).toEqual([]);
    expect(h.tabs.held('board')).toBeUndefined();
    expect(h.order.size).toBe(0);
  });

  it.each([
    { answer: ok(['completed']), answers: 1 }, { answer: ok([]), answers: 1 },
    { answer: err('unavailable'), answers: 0 }, { answer: ok({ unexpected: true }), answers: 0 },
  ])('releases answers, drawn entries and external owners across N invalidations: $answer', async ({ answer, answers }) => {
    const h = tabStand();
    const owners = new Set<string>();
    const released: ReturnType<typeof h.tabs.counts>[] = [];
    for (let revision = 1; revision <= 32; revision += 1) {
      const to = h.tabs.asked('board');
      owners.add(to.folder);
      to.onInvalidate?.(() => {
        owners.delete(to.folder);
        released.push(h.tabs.counts());
      });
      let detached = 0;
      const unsubscribe = to.onInvalidate?.(() => { detached += 1; });
      unsubscribe?.();
      const read = h.read();
      h.answers.shift()?.(answer);
      await read;
      expect(h.order.size).toBe(0);
      expect(to.kept?.size).toBe(answers);
      // Both key-driven and explicit invalidation must clear the previously drawn value before notifying.
      if (revision % 2 === 0) h.change({ revision });
      else h.tabs.invalidate('board');
      expect(owners.size).toBe(0);
      expect(to.kept?.size).toBe(0);
      expect(to.put((x) => ({ ...x, data: ['obsolete'] }))).toBe(false);
      expect(detached).toBe(0);
    }
    expect(released).toEqual(Array.from({ length: 32 }, () => ({ entries: 0, answers: 0, drawn: 0 })));
    const expired = h.tabs.asked('board');
    h.tabs.invalidate('board');
    let notified = 0;
    expired.onInvalidate?.(() => { notified += 1; });
    h.tabs.invalidate('board');
    expect(notified).toBe(1);
    expect(h.tabs.counts()).toEqual({ entries: 0, answers: 0, drawn: 0 });
    expect(h.calls).toHaveLength(32);
  });

  it.each([ok(['stale']), ok([]), err('stale failure'), ok({ unexpected: true })])('retires obsolete pending tickets without letting their answers touch the current generation: %o', async (answer) => {
    const h = tabStand();
    for (let revision = 1; revision <= 32; revision += 1) {
      const stale = h.read();
      h.change({ revision: revision + 1 });
      expect(h.order.size).toBe(0);
      const current = h.read();
      expect(h.order.size).toBe(1);
      h.answers.shift()?.(answer);
      expect(await stale).toBeNull();
      expect(h.order.size).toBe(1);
      h.answers.shift()?.(ok([String(revision)]));
      expect(await current).toEqual([String(revision)]);
      expect(h.drawn()?.data).toEqual([String(revision)]);
      expect(h.order.size).toBe(0);
      h.tabs.invalidate('board');
    }
    expect(h.failures).toEqual([]);
    expect(h.calls).toHaveLength(64);
  });

  it.each([err('board unavailable'), ok({ unexpected: true })])('reports failed or malformed reads and retries instead of retaining them: %o', async (answer) => {
    const h = tabStand();
    const first = h.read();
    h.answers.shift()?.(answer);
    expect(await first).toBeNull();
    expect(h.failures).toEqual([['board', answer.ok ? 'board.read: unexpected shape' : 'board unavailable']]);
    const retry = h.read();
    h.answers.shift()?.(ok(['recovered']));
    expect(await retry).toEqual(['recovered']);
    expect(h.calls).toHaveLength(2);
  });

  it('ignores an older malformed answer without deleting a newer completed read or reporting a failure', async () => {
    const h = tabStand();
    const older = h.read();
    const newer = h.read();
    h.answers[1]?.(ok(['newer']));
    expect(await newer).toEqual(['newer']);
    h.answers[0]?.(ok({ unexpected: true }));
    expect(await older).toBeNull();
    expect(h.failures).toEqual([]);
    expect(h.drawn()?.data).toEqual(['newer']);
    expect(await h.read()).toEqual(['newer']);
    expect(h.calls).toHaveLength(2);
  });

  it.each([{ subject: '' }, { cols: 0 }, { rows: NaN }, { revision: Infinity }])('refuses an unusable key: %o', (patch) => {
    const h = tabStand();
    expect(() => { h.change(patch); }).toThrow('invalid retained tab identity');
    expect(h.calls).toEqual([]);
  });
});

describe('retained reads through the project router', () => {
  it.each([ok(['newest']), ok([]), err('left project failed'), ok({ unexpected: true })])('keeps late-project ordering until pending reads settle, without reviving expired answer maps: %o', async (answer) => {
    const { s } = stand();
    s.setExtra((x) => ({ ...x, files: ['previous'] }));
    const { asked, failed } = attachmentReads(s, () => undefined);
    const reads = retainedReads<Extra>({
      seq: () => s.state().attached_seq,
      key: (subject) => ({ subject, revision: 1, ...s.state().size, theme: s.state().theme }),
      initial: () => s.state().extra, extra: () => s.state().extra, asked,
      field: () => 'files', showing: () => true, failed,
    });
    const order = newestWins();
    const answers: ((r: Result<unknown, string>) => void)[] = [];
    const read = () => routedRead({
      state: s.state, setExtra: s.setExtra, asked: reads.asked,
      client: { call: () => new Promise<Result<unknown, string>>((resolve) => { answers.push(resolve); }) },
    }, order, { method: 'repo.files', subject: 'files', schema: z.array(z.string()), put: (x, files) => ({ ...x, files }) });
    const expired = reads.asked('files');
    const [older, newer] = [read(), read()];
    s.reattach({ ...s.props, repo: '/other' });
    reads.sync();
    expect(order.size).toBe(1);
    answers[1]?.(answer);
    expect(await newer).toBeNull();
    expect(order.size).toBe(1);
    const expected = answer.ok && Array.isArray(answer.value) ? answer.value : ['previous'];
    expect(s.state().places['/demo']?.cache.files).toEqual(expected);
    answers[0]?.(ok(['older']));
    expect(await older).toBeNull();
    expect(order.size).toBe(0);
    expect(expired.kept?.size).toBe(0);
    expect(s.state().places['/demo']?.cache.files).toEqual(expected);
    expect(s.state().extra.files).toEqual([]);
    expect(s.state().screen.lines.filter((line) => line.kind === 'failed')).toEqual([]);
    expect(s.restore('/demo')).toBe(true);
    expect(s.state().extra.files).toEqual(expected);
  });
});
