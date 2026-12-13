// A failed host is a refused attach, never a slow successful click. Real client, scripted wire, fake terminal.
import { describe, expect, it, onTestFinished, vi, type Mock } from 'vitest';
import { basename } from 'node:path';
import * as files from 'node:fs';
import * as filePromises from 'node:fs/promises';
import * as processes from 'node:child_process';
import { onHost } from '../../workers/jail-fixture.js';
import { tempRepo } from '../../workers/fixture.js';
import { standListening } from '../daemon-fixture.js';
import { wireTo } from '../client-fixture.js';
import { NO_AUTH } from '../kit.js';
import { attachParams, reposResult } from '../../core/rpc.js';
import { summarize } from '../../core/stats.js';
import type { Stamped } from '../../core/events.js';
import * as drive from '../../engine/drive-fixture.js';
import { bootClocked, inputToPaint, until } from '../e91/stand.js';
import { fakeClient } from '../frame-fixture.js';
import { toClick, clickOn, showsRepo } from './click.js';
import { boardRow } from '../board-fixture.js';
import { BOARD_SIZE, boardScale, boardWithin, type BoardReading } from './board.js';
import * as time from '../../core/time.js';
import * as retention from '../e91/retention.js';

vi.mock('node:fs', { spy: true });
vi.mock('node:fs/promises', { spy: true });
vi.mock('node:child_process', { spy: true });

const HEALTHY = ['/tmp/ra', '/tmp/rb', '/tmp/rc'];
const FAILED = '/tmp/rd';
const nameOf = (repo: string): string => repo.slice('/tmp/'.length);
const wantedOf = (params: unknown): string => {
  const p = attachParams.parse(params);
  return p.repo === '' ? p.cwd : p.repo;
};
const FIXED: Readonly<Record<string, unknown>> = { status: { candidate: 'fake:model', prefixHash: '', busy: false, pending: [] }, 'profile.get': 'auto-edits', 'board.list': [], 'transcript.tail': [], 'repo.state': { branch: 'main', dirty: [], moreDirty: 0, commits: [], ahead: null }, 'repo.files': [] };
const stand = async (hold = '', extra: readonly string[] = [], board: readonly ReturnType<typeof boardRow>[] = []) => {
  let here = HEALTHY[0] ?? '';
  let release = (): void => undefined;
  const daemon = fakeClient((method, params) => {
    if (method === 'repo.attach') {
      const wanted = wantedOf(params);
      const land = (): unknown => { here = wanted; return { repo: wanted, folder: wanted, candidate: 'fake:model', adapters: [], terminals: [] }; };
      if (wanted !== hold) return land();
      return new Promise((r) => { release = () => { r(land()); }; });
    }
    if (method === 'repos.list') return [...[...HEALTHY, ...extra].map((repo) => ({ repo, host: 'up' })), { repo: FAILED, host: 'failed' }].sort((a, b) => a.repo.localeCompare(b.repo)).map((r) => ({ ...r, name: nameOf(r.repo), attached: r.repo === here, tasks: 0, counts: {}, branch: 'main' }));
    return method === 'board.list' ? board : FIXED[method] ?? null;
  }, (method, params) => method === 'repo.attach' && wantedOf(params) === FAILED ? 'host failed' : null);
  // No case here reads the boot's time, so its start is 0: no clock is read (AGENTS.md rule 3).
  const { app, term } = await bootClocked(daemon.client, here, 0);
  await until(() => app.frame().some((r) => r.slice(0, 25).includes(' rd')));
  return { app, term, daemon, here: () => here, release: () => { release(); } };
};

describe('E171 sidebar click selection', () => {
  it('times board keys through their selected detail without fetching on the key', async () => {
    const s = await stand('', [], [boardRow(0, 'running'), boardRow(1, 'running'), boardRow(2, 'running')]);
    try {
      // The board's boot read-ahead (55 ms, `board-fetch.ts`) fires before the resize here, as it did under load in the
      // merge queue on 2026-10-29: at 120 columns no detail is drawn, so it skips task.hunks. A resize runs no effects,
      // so the empty feed settles the client and asks the read that fell due; the keys are counted from after it.
      expect(await until(() => s.daemon.asked.some((a) => a.method === 'task.events'))).toBe(true);
      s.term.resize(BOARD_SIZE);
      await until(() => s.app.frame().some((r) => r.includes('Needs you')));
      // The timeline is read last of the three: a loaded check run on 2026-10-29 counted it against the keys.
      s.term.feed('');
      expect(await until(() => ['task.hunks', 'task.events', 'task.timeline'].every((m) => s.daemon.asked.some((a) => a.method === m)), 10_000)).toBe(true);
      onTestFinished(() => { vi.resetAllMocks(); vi.restoreAllMocks(); });
      const noIo = (): never => { throw new Error('board frame attempted I/O'); };
      const reads = [
        vi.spyOn(JSON, 'parse').mockImplementation(noIo),
        vi.spyOn(globalThis, 'fetch').mockImplementation(noIo),
        vi.spyOn(files, 'readFileSync').mockImplementation(noIo),
        vi.spyOn(files, 'existsSync').mockImplementation(noIo),
        vi.spyOn(files, 'readdirSync').mockImplementation(noIo),
        vi.spyOn(filePromises, 'readFile').mockImplementation(noIo),
        vi.spyOn(processes, 'spawn').mockImplementation(noIo),
        vi.spyOn(processes, 'spawnSync').mockImplementation(noIo),
        vi.spyOn(processes, 'exec').mockImplementation(noIo),
        vi.spyOn(processes, 'execSync').mockImplementation(noIo),
        vi.spyOn(processes, 'execFile').mockImplementation(noIo),
        vi.spyOn(processes, 'execFileSync').mockImplementation(noIo),
      ];
      for (const read of reads) read.mockClear();
      const before = s.daemon.asked.length;
      await inputToPaint(s, '\t', () => s.app.frame().some((r) => r.includes('↑↓ move')));
      await inputToPaint(s, '\u001b[B', () => s.app.frame().some((r) => r.includes('#2 · raw-op')));
      expect(s.app.frame().join('\n')).toContain('#2 · raw-op');
      await inputToPaint(s, '\u001b[B', () => s.app.frame().some((r) => r.includes('#3 · raw-op')));
      expect(s.app.frame().join('\n')).toContain('#3 · raw-op');
      expect(s.daemon.asked.slice(before)).toEqual([]);
      const changed = { ...boardRow(2, 'running'), name: 'updated task', lastAction: 'reading src/new.ts' };
      const updates: readonly Stamped[] = [
        { type: 'task.verified', taskId: '3', passed: false, checks: [{ name: 'deps', ok: false, evidence: 'missing', rule: '' }], seq: 1, at: 1, repo: s.here() },
        { type: 'task.row', taskId: changed.id, row: changed, seq: 2, at: 2, repo: s.here() },
      ];
      for (const event of updates) {
        s.daemon.emit(event);
        s.app.flush();
        expect(s.app.frame().join('\n')).toContain('gate refused deps');
      }
      expect(s.app.frame().join('\n')).toContain(changed.name);
      for (const read of reads) expect(read).not.toHaveBeenCalled();
    } finally { s.app.quit(); }
  });

  it('never offers a failed host or the repo already selected', async () => {
    const s = await stand();
    try {
      const frame = s.app.frame();
      const failed = frame.findIndex((r) => r.slice(0, 25).includes(' rd'));
      const current = frame.findIndex((r) => r.slice(0, 25).includes(' ra'));
      expect(failed).toBeGreaterThan(0);
      expect(toClick(s.app)).not.toContain(failed);
      expect(toClick(s.app)).not.toContain(current);
      expect(toClick(s.app)).toHaveLength(2);
      expect(await clickOn(s, failed, 10_000)).toBeNull();
      expect(await clickOn(s, current, 10_000)).toBeNull();
    } finally { s.app.quit(); }
  });
  it('reads a failed host correctly when the overflowing sidebar appends its scrollbar', async () => {
    const s = await stand('', ['/tmp/re', '/tmp/rf', '/tmp/rg']);
    try {
      const failed = s.app.frame().findIndex((r) => r.slice(0, 25).includes(' rd'));
      expect(s.app.frame()[failed + 1]?.slice(0, 25)).toContain('host failed');
      expect(toClick(s.app)).not.toContain(failed);
      const healthy = s.app.frame().findIndex((r) => r.slice(0, 25).includes(' rb'));
      expect(await clickOn(s, healthy, 10_000)).not.toBeNull();
      expect(s.here()).toBe('/tmp/rb');
    } finally { s.app.quit(); }
  });

  it('each measured click lands on the repo it pressed without timing assertions', async () => {
    const s = await stand();
    try {
      const went: string[] = [];
      for (let k = 0; k < HEALTHY.length * 2; k += 1) {
        const rows = toClick(s.app);
        const y = rows[k % rows.length];
        if (y === undefined) throw new Error('no selectable repo');
        const name = s.app.frame()[y]?.slice(0, 25).trim().split(' ').at(-1) ?? '';
        expect(await clickOn(s, y, 10_000)).not.toBeNull();
        expect(s.here()).toBe(`/tmp/${name}`);
        expect(showsRepo(s.app.frame(), name)).toBe(true);
        went.push(name);
      }
      expect(new Set(went)).toEqual(new Set(HEALTHY.map(nameOf)));
      expect(s.daemon.asked.filter((a) => a.method === 'repo.attach' && wantedOf(a.params) === FAILED)).toHaveLength(0);
    } finally { s.app.quit(); }
  });

  it('does not close a held click on an unrelated frame, then closes on its own repo', async () => {
    const s = await stand('/tmp/rb');
    try {
      const row = s.app.frame().findIndex((r) => r.slice(0, 25).includes(' rb'));
      let closed = false;
      const pending = clickOn(s, row, 10_000).then((ms) => { closed = true; return ms; });
      await until(() => s.daemon.asked.some((a) => a.method === 'repo.attach' && wantedOf(a.params) === '/tmp/rb'));
      const painted = s.term.nextWrite();
      s.daemon.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'meanwhile', seq: 1, at: 1, repo: '/tmp/ra' });
      s.app.flush();
      await painted;
      expect([closed, s.here()]).toEqual([false, '/tmp/ra']);
      s.release();
      expect(await pending).not.toBeNull();
      expect(s.here()).toBe('/tmp/rb');
      expect(showsRepo(s.app.frame(), 'rb')).toBe(true);
    } finally { s.app.quit(); }
  });
});

describe('E171 board distributions', () => {
  // Every sample is a real paint. The accounting test needs two selectable rows and the inspector, not the
  // eval's tall screen: repainting the extra rows across all three workloads exhausted its CI timeout.
  const SAMPLED = { cols: 200, rows: 16 };
  // Taken before any case spies on it: a spy over a spy that is still on would call itself.
  const mount = drive.mount;
  it('keeps every size, warm-up and channel, and gates each new distribution and held call', async () => {
    // Timing belongs to the eval: keep the real client/input/paint path and judge fixed summaries here.
    const original = summarize;
    const summary = vi.spyOn(await import('../../core/stats.js'), 'summarize').mockImplementation((values) => ({ ...original(values), min: 1, p50: 1, p95: 1, max: 1 }));
    const mounted: drive.Mounted[] = [];
    const emitted: Mock<drive.Mounted['fake']['emit']>[] = [];
    const quit: Mock<drive.Mounted['app']['quit']>[] = [];
    // Verify the requested loads, but exercise channel accounting on the smallest scrollable board.
    const mounting = vi.spyOn(drive, 'mount').mockImplementation((o = {}) => {
      const board = o.board?.slice(0, 30) ?? [];
      const m = mount({ ...o, board, size: SAMPLED, answer: (method, params) => method === 'board.list' ? board : o.answer?.(method, params) });
      mounted.push(m);
      emitted.push(vi.spyOn(m.fake, 'emit'));
      quit.push(vi.spyOn(m.app, 'quit'));
      return m;
    });
    const stop = vi.fn(() => Promise.resolve());
    const check = vi.fn();
    const recording = vi.spyOn(retention, 'recordRetention').mockImplementation(() => {
      // Only the three-hour retention phase needs a virtual clock. Setup's bounded waits need the real one.
      vi.useFakeTimers({ toFake: ['performance'] });
      return Promise.resolve({ check, complete: vi.fn(), stop });
    });
    const sleep = time.sleep;
    const projects: (readonly string[])[] = [];
    const pauses = vi.spyOn(time, 'sleep').mockImplementation(async (ms) => {
      if (ms === 30_000) { vi.advanceTimersByTime(ms); return; }
      if (ms !== 250) return sleep(ms);
      const m = mounted.at(-1);
      expect(m?.fake.asked.filter((a) => a.method === 'repo.attach')).toHaveLength(0);
      expect(m?.fake.calls).toHaveLength(0);
      expect(m?.term.written).toHaveLength(0);
      projects.push(m?.app.frame() ?? []);
      vi.advanceTimersByTime(60 * 60_000);
    });
    const stages: string[] = [];
    onTestFinished(() => {
      mounted.forEach((m) => { m.app.quit(); });
      summary.mockRestore(); mounting.mockRestore(); recording.mockRestore(); pauses.mockRestore(); vi.useRealTimers();
    });
    try {
      const result = await boardScale(undefined, (tasks, stage) => { stages.push(`${String(tasks)} ${stage}`); },
        { directory: 'evals/results/board-test', revision: 'measured-tree', workload: {} });
      expect(result.readings.map((r) => r.tasks)).toEqual([30, 2_000, 20_000]);
      expect(mounting.mock.calls.map(([o]) => [o?.board?.length, o?.size])).toEqual([30, 2_000, 20_000].map((tasks) => [tasks, { cols: 200, rows: 50 }]));
      expect(result.ok).toBe(true);
      for (const r of result.readings) {
        expect([r.down.n, r.row.n, r.wheel.n, r.selection.n, r.project.n]).toEqual([100, 100, 100, 100, 100]);
        expect(r.tabs.map((t) => [t.worker, t.next.n, t.previous.n, t.click.n])).toEqual([[false, 400, 400, 400], [true, 400, 400, 400]]);
        expect(r.calls).toEqual([]);
        for (const phase of ['sample', 'wheel/selection', 'Briefy tabs', 'worker tabs', 'project']) {
          expect(stages.filter((s) => s.startsWith(`${String(r.tasks)} ${phase} `))).toEqual([0, 20, 40, 60, 80, 100].map((n) => `${String(r.tasks)} ${phase} ${String(n)}/100`));
        }
      }
      const baseline = result.readings[0], large = result.readings.at(-1);
      if (baseline === undefined || large === undefined) throw new Error('missing board readings');
      for (const via of ['down', 'row', 'wheel', 'selection', 'project'] as const) {
        for (const percentile of ['p50', 'p95'] as const) {
          const changed: BoardReading = { ...large, [via]: { ...large[via], [percentile]: 1 } };
          expect(boardWithin(baseline, changed), `${via}.${percentile} at limit`).toBe(true);
          expect(boardWithin(baseline, { ...changed, [via]: { ...changed[via], [percentile]: 1.001 } }), `${via}.${percentile} fractional regression`).toBe(false);
        }
      }
      expect(boardWithin({ ...baseline, calls: ['task.hunks'] }, large)).toBe(false);
      expect(boardWithin(baseline, { ...large, calls: ['repo.state'] })).toBe(false);
      expect(boardWithin(baseline, { ...large, tabs: [] })).toBe(false);
      large.tabs.forEach((tab, index) => {
        for (const via of ['next', 'previous', 'click'] as const) {
          for (const percentile of ['p50', 'p95'] as const) {
            const tabs = large.tabs.map((t, i) => i === index ? { ...t, [via]: { ...t[via], [percentile]: 1.001 } } : t);
            expect(boardWithin(baseline, { ...large, tabs }), `${String(tab.worker)} ${via}.${percentile} fractional regression`).toBe(false);
          }
        }
      });
      expect(recording).toHaveBeenCalledOnce();
      expect(recording.mock.calls.map(([run]) => run)).toMatchObject([{
        directory: 'evals/results/board-test', revision: 'measured-tree',
        workload: { tasks: 20_000, projects: 2, durationHours: 3 },
      }]);
      expect(large.drive).toMatchObject({ directory: 'evals/results/board-test', turns: 3, events: 3 });
      expect(emitted.at(-1)?.mock.calls.slice(-3).map(([e]) => [e.type, 'taskId' in e ? e.taskId : null, e.repo])).toEqual([
        ['task.row', '1', '/r/triage'], ['task.row', '2', '/r/other'], ['task.row', '3', '/r/triage'],
      ]);
      expect(projects.map((frame) => ['other', 'triage'].find((name) => showsRepo(frame, name)) ?? frame[1])).toEqual(['other', 'triage', 'other']);
      expect(check).toHaveBeenCalledTimes(4);
      expect(stop).toHaveBeenCalledOnce();
      expect(quit.at(-1)?.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0] ?? 0);
    } finally { summary.mockRestore(); mounting.mockRestore(); recording.mockRestore(); pauses.mockRestore(); vi.useRealTimers(); }
  }, 120_000);

  it('reports a failed destination paint to its caller', async () => {
    const mounting = vi.spyOn(drive, 'mount').mockImplementation((o = {}) => mount({ ...o, size: SAMPLED }));
    const failure = vi.spyOn(drive, 'paintedAt').mockRejectedValueOnce(new Error('destination paint failed'));
    try {
      await expect(boardScale()).rejects.toThrow('destination paint failed');
      expect(failure).toHaveBeenCalledOnce();
    } finally { failure.mockRestore(); mounting.mockRestore(); }
  }, 60_000);
});

// The fake-wire cases cannot catch a missing daemon-level route: E171 used to draw just its seeded current row.
onHost('the scale socket lists every attached repo outside the first-run flow', async () => {
  const [first, second] = await Promise.all([tempRepo(), tempRepo()]);
  const { stood, socket } = await standListening(first, { auth: NO_AUTH, workers: 'cold', adapters: [] }, 'b862-');
  const wire = await wireTo(socket.path);
  try {
    expect((await stood.repos.attach(second)).ok).toBe(true);
    const read = await wire.call('repos.list');
    expect(read.ok).toBe(true);
    expect(reposResult.parse(read.ok ? read.value : null).map((r) => r.repo)).toEqual(expect.arrayContaining([first, second]));
    const st = await bootClocked(wire, first, 0);
    try {
      await until(() => toClick(st.app).length === 1);
      const row = toClick(st.app)[0];
      if (row === undefined) throw new Error('the other repo is not clickable');
      expect(await clickOn(st, row, 10_000)).not.toBeNull();
      expect(showsRepo(st.app.frame(), basename(second))).toBe(true);
    } finally { st.app.quit(); }
  } finally { wire.close(); await socket.close(); await stood.close(); }
});
