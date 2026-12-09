import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createBus, type Stamped } from '../../core/events.js';
import { openStore, type Store } from '../../memory/store.js';
import { forRepo } from '../../memory/store-repo.js';
import { rowNews } from '../../harness/row-news.js';
import { boardRowOf } from '../../harness/board-list.js';
import { taskRows } from '../../memory/store.js';
import { stand as sessionStand } from '../../engine/loop-fixture.js';
import { boardEffect } from '../../engine/board-fetch.js';
import { timelineEffect } from '../../engine/timeline-fetch.js';
import { peekEffect } from '../../engine/peek-fetch.js';
import { attachmentReads } from '../../engine/attach.js';
import { boardResult, TIMELINE_EVENTS, timelineParams } from '../../core/rpc.js';
import { emptyCockpit, newTab } from '../../ui/cockpit-tree.js';
import { fakeClient } from '../frame-fixture.js';
import { reviewAnswer } from '../../ui/review-wire.js';
import { onHost } from '../../workers/jail-fixture.js';
import { seed } from '../e171/workload.js';
import { stand, until } from './stand.js';
import { retentionVisit, type Journey } from './retention-journey.js';
import { retentionWire } from './retention-wire.js';
import { RETENTION_ENV, retentionLoad, retentionSource, retentionStepSchema, retentionTurn, type RetentionStep } from './retention-load.js';
import { retentionOwnership } from './retention.js';

const ordering = vi.hoisted((): { folders: number | null } => ({ folders: 0 }));
vi.mock('../../engine/attached-reads.js', async (original) => (await import('./retention.js')).countedOrderings(() => ordering, original));

const config = { seed: 171, tasks: 7 };
const expectCompletionProof = (store: Store, id: string): void => {
  const completed = store.events(id, 100, ['task.done']);
  if (!completed.ok) throw completed.error;
  const latest = completed.value.at(-1);
  if (latest?.type !== 'task.done' || latest.completion === undefined) throw new Error('seeded completion proof missing');
  expect(store.findReceipt(latest.completion.receipt)).toMatchObject({ value: { name: 'task-completion' } });
};
const opened = (): Store => {
  const result = openStore(':memory:');
  if (!result.ok) throw result.error;
  return result.value;
};
const source = (o = config) => {
  const store = opened();
  const bus = createBus((event) => store.nextSeq(event, { persist: true }));
  const events: Stamped[] = [];
  const off = bus.subscribe((e) => events.push(e));
  const unrow = rowNews(store, bus, () => true);
  const projects = ['/retention/a', '/retention/b'].map((repo) => ({ repo, bus: bus.forRepo(repo), store: forRepo(store, repo) }));
  const routes = retentionSource(projects, o);
  const call = async (method: string, params: unknown) => {
    const route = routes.get(method);
    if (route === undefined) throw new Error(`missing test route ${method}`);
    return route(params);
  };
  return { store, bus, projects, events, call, close: () => { unrow(); off(); store.close(); } };
};

/** The soak's session/effects boundary, fed by the real seeded store and bus without a server. */
const measuredClient = (h: ReturnType<typeof source>) => {
  const fake = fakeClient(async (method, params) => {
    if (method === 'task.timeline') {
      const p = timelineParams.parse(params);
      const result = h.store.events(p.taskId, 1000, TIMELINE_EVENTS, p.before);
      if (!result.ok) throw result.error;
      return result.value;
    }
    if (method !== 'task.hunks') return null;
    const result = await h.call(method, params);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  });
  const wire = retentionWire(fake.client, () => Promise.resolve(fake.client));
  const client = wire.current();
  const board = (project: number) => boardResult.parse(taskRows(h.projects[project]?.store ?? h.store).map((row) => boardRowOf(row, undefined)));
  const { s } = sessionStand({ size: { cols: 160, rows: 44 },
    props: { client, repo: '/retention/a', board: board(0) } });
  const timeline = timelineEffect({ client, state: s.state, setTree: (tree) => { s.set({ tree }); },
    setWatched: (watched) => { s.set({ watched }); }, say: () => undefined, changed: () => undefined,
    patch: s.patch, rooms: () => ({}) });
  ordering.folders = 0;
  const diff = boardEffect(s, { client, changed: () => undefined });
  const peeks = peekEffect({ client, state: s.state, setExtra: s.setExtra, changed: () => undefined, asked: attachmentReads(s, () => undefined).asked });
  const fx: Journey['fx'] = { run: () => { diff(); timeline.run(); peeks(); }, start: () => undefined, reposChanged: () => undefined };
  const settle: Journey['settle'] = async (ready) => {
    for (let pass = 0; !ready(); pass += 1) {
      if (pass === 100) throw new Error('retention count client did not settle');
      fx.run();
      await Promise.resolve();
    }
  };
  const off = h.bus.subscribe((e) => {
    if (e.repo !== s.state().attached.folder) return;
    s.event(e);
    fake.emit(e);
  });
  // The soak's owner names (retention-pair.ts OWNER_KINDS), read from the effects' own accessors.
  const owners = () => {
    const board = diff.counts();
    const held = timeline.held();
    return retentionOwnership(s.state(), {
      boardReaders: diff.readers(), boardEntries: board.entries, boardAnswers: board.answers, boardDrawn: board.drawn,
      orderingFolders: ordering.folders,
      timelineWindows: held.windows, timelineRaw: held.raw, timelineReads: held.reads, timelineBuffered: held.buffered,
    }).owners;
  };
  const saturated: ReturnType<typeof owners>[] = [];
  const clear = () => { s.patch({ selected: null, cockpit: emptyCockpit }); fx.run(); };
  return { s, close: () => { off(); wire.close(); }, counts: () => ({ saturated, closed: owners() }),
    prepare: async (planned: ReturnType<typeof retentionTurn>) => {
      const project = planned.project;
      const repo = h.projects[project]?.repo;
      if (repo === undefined) throw new Error('retention count client has no project');
      if (s.state().attached.folder !== repo) {
        s.reattach({ repo, candidate: 'fake:model', pending: [], fronts: null, board: board(project),
          profile: 'auto-edits', adapters: [], tail: [] });
        fx.run();
      }
      if (planned.phase !== 'saturated' || planned.phaseTurn % 8 !== 0) return;
      for (const active of [planned.taskId, String(Number(planned.taskId) + 1)]) {
        s.patch({ cockpit: newTab(s.state().ui.cockpit) });
        s.patch({ selected: active });
        fx.run();
        await settle(() => s.state().watched.through?.[active] !== undefined && timeline.held().reads === 0);
      }
    },
    visit: async (step: RetentionStep) => {
      await retentionVisit({ s, fx, wire, settle }, step, 1 + Math.floor(step.turn / 2) % 32);
      if (step.phase !== 'saturated' || step.phaseTurn % 8 !== 7) return;
      saturated.push(owners());
      clear();
    },
  };
};

describe('the seeded retention source', () => {
  it.each(['bad JSON', '{}', '{"seed":-1,"tasks":7}', '{"seed":1.5,"tasks":7}', '{"seed":1,"tasks":2}', '{"seed":1,"tasks":20001}'])('refuses unusable configuration %s', (raw) => {
    expect(() => retentionLoad({ [RETENTION_ENV]: raw })).toThrow('unsigned 32-bit seed');
  });

  it('keeps the original E91 default and parses the explicit seeded mode', () => {
    expect(retentionLoad({})).toBeNull();
    expect(retentionLoad({ [RETENTION_ENV]: JSON.stringify(config) })).toEqual(config);
  });

  it('seeds disjoint real project histories and replayable timelines through the existing store', async () => {
    const h = source();
    try {
      for (const [index, p] of h.projects.entries()) {
        const rows = p.store.tasks();
        expect(rows.ok && rows.value.map((r) => r.id)).toEqual(Array.from({ length: config.tasks }, (_, i) => String(index * config.tasks + i + 1)));
        expect(rows.ok && rows.value.filter((r) => r.state === 'running').map((r) => r.id)).toEqual([String(index * config.tasks + 1), String(index * config.tasks + 2)]);
        expect(rows.ok && rows.value.filter((r) => r.state === 'done')).toHaveLength(config.tasks - 2);
        expectCompletionProof(p.store, String(index * config.tasks + 3));
        const timeline = p.store.events(String(index * config.tasks + 3), 100, ['worker.text']);
        expect(timeline.ok && timeline.value).toHaveLength(32);
        expect(timeline.ok && timeline.value[0]).toMatchObject({ repo: p.repo, text: `retention seed 171 task ${String(index * config.tasks + 3)} history 0\n` });
      }
    } finally { await Promise.resolve(); h.close(); }
  });

  it('visits every historical subject within each attachment and publishes both row writes in its prefix', async () => {
    const h = source();
    try {
      await Promise.resolve();
      h.events.length = 0;
      const turns = [];
      for (let turn = 0; turn < 10; turn += 1) turns.push(await h.call('eval.retention.step', { turn }));
      expect(turns.map((r) => r.ok && r.value)).toMatchObject([
        { project: 0, taskId: '1', visitTaskId: '4', emitted: 6 },
        { project: 0, taskId: '2', visitTaskId: '5', emitted: 6 },
        { project: 0, taskId: '1', visitTaskId: '6', emitted: 6 },
        { project: 0, taskId: '2', visitTaskId: '7', emitted: 6 },
        { project: 0, taskId: '1', visitTaskId: '3', emitted: 6 },
        { project: 1, taskId: '8', visitTaskId: '11', emitted: 6 },
        { project: 1, taskId: '9', visitTaskId: '12', emitted: 6 },
        { project: 1, taskId: '8', visitTaskId: '13', emitted: 6 },
        { project: 1, taskId: '9', visitTaskId: '14', emitted: 6 },
        { project: 1, taskId: '8', visitTaskId: '10', emitted: 6 },
      ]);
      expect(h.events.filter((e) => e.type === 'worker.tool')).toHaveLength(10);
      expect(h.events.filter((e) => e.type === 'worker.result')).toHaveLength(10);
      expect(h.events.filter((e) => e.type === 'worker.text')).toHaveLength(10);
      expect(h.events.filter((e) => e.type === 'task.done')).toHaveLength(10);
      expect(h.events.filter((e) => e.type === 'task.row')).toHaveLength(20);
      expect(h.events.filter((e) => e.type === 'task.row').at(-1)).toMatchObject({ repo: '/retention/b', taskId: '10', row: { state: 'done' } });
      const last = turns.at(-1);
      expect(last?.ok && last.value).toMatchObject({ prefix: { turns: 10, events: 60, through: h.events.at(-1)?.seq } });
    } finally { h.close(); }
  });

  it('repeats the same seeded payloads for attached and bare calls and refuses out-of-order steps without publishing', async () => {
    const first = source(), repeated = source(), changed = source({ ...config, seed: 172 });
    try {
      const original = await first.call('eval.retention.step', { repo: '/retention/a', turn: 0 });
      expect(original).toEqual(await repeated.call('eval.retention.step', { turn: 0 }));
      expect(original).toMatchObject({ ok: true, value: { turn: 0, taskId: '1', visitTaskId: '4', emitted: 6, prefix: { turns: 1, events: 6 } } });
      const different = await changed.call('eval.retention.step', { turn: 0 });
      const payload = z.object({ token: z.string() });
      expect(payload.parse(different.ok ? different.value : null).token).not.toEqual(payload.parse(original.ok ? original.value : null).token);
      const before = first.events.length;
      expect(await first.call('eval.retention.step', { turn: 0 })).toEqual({ ok: false, error: 'retention: expected turn 1, received 0' });
      expect(await first.call('eval.retention.step', { turn: 2 })).toEqual({ ok: false, error: 'retention: expected turn 1, received 2' });
      expect(await first.call('eval.retention.step', { turn: -1 })).toMatchObject({ ok: false });
      expect(await first.call('eval.retention.step', { turn: 1, ignored: true })).toMatchObject({ ok: false });
      for (const repo of [null, false, 1, [], {}]) {
        expect(await first.call('eval.retention.step', { repo, turn: 1 })).toEqual({ ok: false, error: 'retention step needs a nonnegative integer turn' });
      }
      expect(await first.call('eval.retention.step', { repo: '/retention/a', turn: 1, ignored: true })).toMatchObject({ ok: false });
      expect(first.events).toHaveLength(before);
      const completing = first.call('eval.retention.step', { repo: '', turn: 1 });
      expect(await first.call('eval.retention.step', { turn: 1 })).toEqual({ ok: false, error: 'retention: a step is still completing' });
      const accepted = await completing;
      expect(accepted.ok && accepted.value).toMatchObject({ prefix: { turns: 2, events: 12, through: first.events.at(-1)?.seq } });
    } finally { first.close(); repeated.close(); changed.close(); }
  });

  it('counts client retention after 134 rows and 16912 events across 152 reproducible turns', async () => {
    const o = { seed: 171, tasks: 67 };
    const first = source(o), repeated = source(o);
    const client = measuredClient(first);
    try {
      await Promise.resolve();
      first.events.length = 0;
      const initial = first.store.events('1', 10_000, ['worker.text']);
      expect(initial.ok && initial.value).toHaveLength(32);
      const turns = [];
      for (let turn = 0; turn < 152; turn += 1) {
        await client.prepare(retentionTurn(o, turn));
        const answer = await first.call('eval.retention.step', { turn });
        expect(answer).toEqual(await repeated.call('eval.retention.step', { turn }));
        const step = retentionStepSchema.parse(answer.ok ? answer.value : null);
        expect(step.prefix).toEqual({ turns: turn + 1, events: first.events.length, through: first.events.at(-1)?.seq });
        turns.push(step);
        await client.visit(step);
      }
      // Actual client owners, rather than source rows, RPC counts or the histories just generated.
      // Each open active window keeps at most four 1,000-event pages; closed owners keep none.
      // Before: this fixture on 772dcc7e1's attach, attached-reads, board-fetch, peek-fetch, timeline-fetch and
      // timeline-pages plus only count observers (readers.size, the tab counts, the ordering's drawn.size, held()).
      // Other dependencies stayed current: this isolates these owners, not whole-process heaps. That timelineEffect
      // still held every pressure subject's window, so 128 timeline pressure opens issued no read; for the before
      // run only, the journey's wait for that read was skipped. After: current code, as expected below.
      // Owner, before → after       1st saturation         2nd saturation         closed
      // boardReaders                130 → 9                132 → 9                132 → 1
      // boardEntries / Answers      9 / 9 → 9 / 9          9 / 9 → 9 / 9          1 / 1 → 1 / 1
      // boardDrawn                  0 → 0                  0 → 0                  0 → 0
      // boardReads (held diffs)     95 → 1                 94 → 1                 93 → 0
      // orderingFolders             210 → 1                292 → 1                300 → 0
      // peeks                       192 → 136              192 → 80               192 → 3
      // transcriptRows              136 → 136              80 → 80                3 → 3
      // timelineSubjects / Rows     150 / 402 → 6 / 258    102 / 228 → 4 / 130    6 / 9 → 3 / 6
      // timelineWindows / Raw       130 / 12,096 → 2 / 8,000   132 / 20,096 → 2 / 8,000   132 / 20,096 → 0 / 0
      // timelineReads / Buffered are 0 / 0, and sessions 1, savedProjects 2, tasks 201, in both at every point.
      // Peeks now follow the cards that name them, so they fall with the transcript rows. No count is unknown:
      // 772dcc7e1 has every owner counted here. Drawn entries are 0 in both, as retainedReads draws no tab.
      // Transcript rows cover conversation rows across rooms plus the ^O page; this fixture never opens ^O,
      // because the transcript effect lives only inside createEffects.
      // The historical owners fail, and the current owners pass:
      // bun --bun node_modules/vitest/vitest.mjs run --configLoader runner src/evals/e91/retention-load.test.ts -t 'counts client retention'
      const projects = { sessions: 1, savedProjects: 2, tasks: 201 };
      expect(client.counts()).toEqual({
        saturated: [
          { ...projects, boardReaders: 9, boardEntries: 9, boardAnswers: 9, boardDrawn: 0, boardReads: 1, orderingFolders: 1, peeks: 136,
            transcriptRows: 136, timelineSubjects: 6, timelineRows: 258, timelineWindows: 2, timelineRaw: 8000, timelineReads: 0, timelineBuffered: 0 },
          { ...projects, boardReaders: 9, boardEntries: 9, boardAnswers: 9, boardDrawn: 0, boardReads: 1, orderingFolders: 1, peeks: 80,
            transcriptRows: 80, timelineSubjects: 4, timelineRows: 130, timelineWindows: 2, timelineRaw: 8000, timelineReads: 0, timelineBuffered: 0 },
        ],
        closed: { ...projects, boardReaders: 1, boardEntries: 1, boardAnswers: 1, boardDrawn: 0, boardReads: 0, orderingFolders: 0, peeks: 3,
          transcriptRows: 3, timelineSubjects: 3, timelineRows: 6, timelineWindows: 0, timelineRaw: 0, timelineReads: 0, timelineBuffered: 0 },
      });
      expect(Object.keys(client.s.state().tree.tasks)).toHaveLength(67);
      expect(client.s.state().ui.cockpit.tabs.flatMap((tab) => Object.values(tab.panes)).filter((pane) => pane.subject !== null)).toEqual([]);
      expect(client.s.state().extra.boardReads).toEqual({});
      expect(client.s.state().extra.diff).toBeNull();
      for (const project of [0, 1]) {
        const visits = turns.filter((t) => t.phase === 'visits' && t.project === project);
        expect(visits).toHaveLength(64);
        expect(new Set(visits.map((t) => t.visitTaskId)).size).toBe(64);
        expect(turns.slice(project * 64, (project + 1) * 64).map((t) => t.project)).toEqual(Array<number>(64).fill(project));
        for (const active of [1, 2]) {
          const history = first.store.events(String(project * o.tasks + active), 10_000, ['worker.text']);
          expect(history.ok && history.value).toHaveLength(4070);
        }
      }
      expect(turns.filter((t) => t.phase === 'saturated')).toHaveLength(16);
      expect(turns.filter((t) => t.phase === 'saturated').map((t) => t.emitted)).toEqual(Array<number>(16).fill(1006));
      expect(turns.filter((t) => t.phase === 'switches').map((t) => t.project)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
      const rows = first.store.tasks();
      expect(rows.ok && rows.value).toHaveLength(134);
      expect(turns.at(-1)).toMatchObject({ prefix: { events: 16_912 } });
      const next = await first.call('eval.retention.step', { turn: 152 });
      const advanced = retentionStepSchema.parse(next.ok ? next.value : null);
      expect(advanced.phase).toBe('visits');
      expect(turns.filter((t) => t.phase === 'visits' && t.project === 0).map((t) => t.visitTaskId)).not.toContain(advanced.visitTaskId);
    } finally { client.close(); first.close(); repeated.close(); }
  });

  it('lists eight files, loads one lazily, and changes payloads after the subject revision advances', async () => {
    const h = source();
    try {
      const first = await h.call('task.hunks', { taskId: '1' });
      const initial = reviewAnswer.parse(first.ok ? first.value : null);
      expect(initial.files).toHaveLength(8);
      expect(initial.hunks.map((f) => f.file)).toEqual(['src/task-1/file-0.ts']);
      const lazy = await h.call('task.hunks', { taskId: '1', file: 'src/task-1/file-7.ts' });
      expect(reviewAnswer.parse(lazy.ok ? lazy.value : null).hunks.map((f) => f.file)).toEqual(['src/task-1/file-7.ts']);
      const all = await h.call('task.hunks', { taskId: '1', all: true });
      expect(reviewAnswer.parse(all.ok ? all.value : null).hunks).toHaveLength(8);
      await h.call('eval.retention.step', { turn: 0 });
      expect(await h.call('task.hunks', { taskId: '1' })).not.toEqual(first);
      expect(await h.call('task.hunks', { taskId: '15' })).toEqual({ ok: false, error: 'retention: unknown task' });
      expect(await h.call('task.hunks', { taskId: '1', file: 'missing' })).toEqual({ ok: false, error: 'retention: unknown file' });
    } finally { h.close(); }
  });

  it('keeps the default history, refuses invalid sizes and surfaces seed-store failures', () => {
    const store = opened();
    try {
      expect(() => { seed({ store }, 0, 0); }).toThrow('invalid history');
      expect(store.tasks()).toEqual({ ok: true, value: [] });
      seed({ store }, 1);
      const rows = store.tasks();
      expect(rows.ok && rows.value).toHaveLength(2000);
      expect(rows.ok && rows.value[0]?.id).toBe('2001');
      expect(rows.ok && rows.value.at(-1)?.id).toBe('4000');
      vi.spyOn(store, 'ensureTask').mockReturnValue({ ok: false, error: new Error('store unavailable') });
      expect(() => { seed({ store }, 0, 3); }).toThrow('store unavailable');
    } finally { store.close(); }
  });
});

onHost('serves seeded history, stream steps and lazy files through the existing E91 socket, then its daemon exits on close', async () => {
  const st = await stand({ rows: 0, every: 0, quiet: 0 }, config);
  try {
    expect(await st.wire.call('eval.retention.step', { turn: 0 })).toMatchObject({ ok: true, value: { taskId: '1', visitTaskId: '4' } });
    const answer = await st.wire.call('task.hunks', { taskId: '4', file: 'src/task-4/file-7.ts' });
    expect(reviewAnswer.parse(answer.ok ? answer.value : null).hunks.map((h) => h.file)).toEqual(['src/task-4/file-7.ts']);
    expect(st.wire.calls()).toBeGreaterThan(0);
    expect(st.wire.methods()).toEqual([]);
    const control = st.retention;
    if (control === undefined) throw new Error('the seeded stand did not supply its retention controls');
    const boards = control.count('board.list').answers;
    control.disconnect();
    expect(await until(() => control.connections() === 2 && control.count('board.list').answers > boards)).toBe(true);
    expect(await st.wire.call('eval.retention.step', { turn: 1 })).toMatchObject({ ok: true, value: { taskId: '2', visitTaskId: '5' } });
  } finally { await st.close(); }
  // A stopped boot still holds a handle (daemon.ts `leave`): without the exit, close waits on the process for ever.
  expect(st.daemonExit()).toBe(0);
});
