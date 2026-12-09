import { describe, expect, it, vi } from 'vitest';
import { stand } from '../../engine/loop-fixture.js';
import { createEffects } from '../../engine/effects.js';
import { notify } from '../../ui/notify.js';
import { CHAT_TURN, fakeClient, turnEvents } from '../frame-fixture.js';
import { boardRow } from '../board-fixture.js';
import { BOARD_TABS, boardLocalTo, gotoTab, newTab, tabOf } from '../../ui/cockpit-tree.js';
import { timelineParams } from '../../core/rpc.js';
import { retentionWire } from './retention-wire.js';
import { retentionRace, retentionVisit, type Journey, type TranscriptRace } from './retention-journey.js';
import { retentionTurn } from './retention-load.js';
import { retentionOwnership } from './retention.js';
import { asStamped } from '../../core/events.js';

const PROJECTS = ['/retention/a', '/retention/b'] as const;
const fixture = (tasks = 4) => {
  const board = Array.from({ length: tasks }, (_, at) => boardRow(at, at < 2 ? 'running' : 'done'));
  const files = [{ file: 'first.ts', added: 1, removed: 0 }, { file: 'lazy.ts', added: 1, removed: 0 }];
  const fake = fakeClient((method, params) => {
    if (method === 'transcript.tail') return CHAT_TURN;
    if (method === 'task.timeline') {
      const { taskId } = timelineParams.parse(params);
      return turnEvents({ taskId, workerId: `w${String(Number(taskId) - 1)}`, at: 1 }).tool('history', 'Read', { path: 'first.ts' }, ['history']);
    }
    if (method === 'task.hunks') {
      const file = typeof params === 'object' && params !== null && 'file' in params ? params.file : 'first.ts';
      return { files, hunks: files.filter((f) => f.file === file).map((f) => ({ ...f, index: files.indexOf(f), at: 1, lines: [`+${f.file}`] })) };
    }
    if (method === 'repo.state') return { branch: 'main', dirty: [], moreDirty: 0, commits: [], ahead: 0 };
    return ['repos.list', 'repo.files', 'prs.list', 'task.checks'].includes(method) ? [] : null;
  });
  const wire = retentionWire(fake.client, () => Promise.resolve(fake.client));
  const { s } = stand({ size: { cols: 160, rows: 44 }, props: { client: wire.current(), repo: PROJECTS[0], board } });
  const fx = createEffects(s, { bell: notify(() => undefined), changed: () => undefined,
    setMouse: () => undefined, copy: () => undefined, say: () => undefined });
  // Unit tests count work/rows rather than clock intervals; no server, process or real timer is needed.
  const settle: Journey['settle'] = async (ready) => {
    for (let pass = 0; pass < 100; pass += 1) {
      fx.run();
      await Promise.resolve();
      if (ready()) return;
    }
    throw new Error(`journey did not settle: ${JSON.stringify({ selected: s.state().ui.selected, diff: s.state().extra.diff, pages: s.state().watched.pages, asked: fake.asked })}`);
  };
  const moveAway = (): Promise<void> => {
    s.reattach({ repo: PROJECTS[1], candidate: 'fake:model', pending: [], fronts: null, board,
      profile: 'auto-edits', adapters: [], tail: [] });
    return Promise.resolve();
  };
  return { s, fx, settle, wire, moveAway, fake };
};

describe('the many-task retention session journey', () => {
  it('visits N subjects on one attachment, every inner tab and lazy files, then releases each closed tab payload', async () => {
    const o = fixture(26);
    try {
      const visits = [];
      const attachment = o.s.state().attached_seq;
      for (let turn = 0; turn < 24; turn += 1) {
        visits.push(await retentionVisit(o, retentionTurn({ seed: 171, tasks: 26 }, turn), turn + 1));
      }
      expect(new Set(visits.map((v) => v.taskId)).size).toBe(24);
      expect(visits.map((v) => v.tabs)).toEqual(Array<number>(24).fill(BOARD_TABS.length));
      expect(visits.map((v) => v.lazyFile)).toEqual(Array<string>(24).fill('lazy.ts'));
      expect(visits[0]?.closedTab).not.toBe(visits[1]?.closedTab);
      expect(o.s.state().ui.cockpit.tabs.map((t) => t.id)).not.toContain(visits[0]?.closedTab);
      expect(o.s.state().ui.cockpit.tabs.map((t) => t.id)).not.toContain(visits[1]?.closedTab);
      expect(o.s.state().ui.cockpit.tabs).toHaveLength(0);
      expect(visits.map((v) => v.closedPayload)).toEqual(Array<boolean>(24).fill(false));
      // The Briefy tab may own its selected board reading; all transient tab payloads must be gone.
      expect(Math.max(...visits.map((v) => v.ownership.owners['boardReads'] ?? 0))).toBeLessThanOrEqual(1);
      expect(o.s.state().attached_seq).toBe(attachment);
      expect(o.fake.asked.filter((a) => a.method === 'task.hunks').map((a) => a.params)).toEqual(expect.arrayContaining([
        expect.objectContaining({ taskId: '3', file: 'lazy.ts' }),
        expect.objectContaining({ taskId: '4', file: 'lazy.ts' }),
      ]));
      expect(Object.keys(o.s.state().watched.through ?? {})).toEqual(expect.arrayContaining(['3', '4']));
    } finally { o.wire.close(); }
  });

  it.each<TranscriptRace>(['close', 'reopen', 'project-switch'])('keeps only the owned page after the held %s answer lands', async (race) => {
    const o = fixture();
    try {
      const observation = await retentionRace(o, race);
      expect(observation).toMatchObject({ race, origin: PROJECTS[0], landed: PROJECTS[race === 'project-switch' ? 1 : 0],
        calls: race === 'reopen' ? 2 : 1, answers: race === 'reopen' ? 2 : 1, pageInstalled: race === 'reopen' });
      if (race === 'reopen') expect(observation.pageRows).toBeGreaterThan(0);
      else expect(observation.pageRows).toBe(0);
      expect(o.s.state().paged).toBeNull();
      expect(o.s.state().ui.focus).toBe('input');
    } finally { o.wire.close(); }
  });

  it('revisits a fully loaded subject and returns to the prior tab with its selection and scroll', async () => {
    const o = fixture();
    try {
      const turn = { turn: 0, project: 0, phase: 'visits' as const, taskId: '1', visitTaskId: '3', token: 'seeded' };
      await retentionVisit(o, turn);
      const reads = o.wire.count('task.hunks').calls;
      o.s.patch({ cockpit: newTab(o.s.state().ui.cockpit) });
      o.s.patch({ selected: '1' });
      o.s.patch({ cockpit: boardLocalTo(o.s.state().ui.cockpit, { selected: 'first.ts', top: 9 }) });
      const original = tabOf(o.s.state().ui.cockpit);
      o.s.patch({ cockpit: newTab(o.s.state().ui.cockpit) });
      o.s.patch({ selected: '2' });
      o.s.patch({ cockpit: gotoTab(o.s.state().ui.cockpit, 1), selected: '1' });
      await o.settle(() => o.s.state().extra.diff?.taskId === '1');
      const before = o.wire.count('task.hunks').calls;
      const revisit = await retentionVisit(o, turn);
      expect(revisit.lazyFile).toBe('lazy.ts');
      expect(o.wire.count('task.hunks').calls).toBe(before);
      expect(reads).toBe(2);
      expect(o.s.state().ui.selected).toBe('1');
      expect(tabOf(o.s.state().ui.cockpit).id).toBe(original.id);
      expect(tabOf(o.s.state().ui.cockpit).boardLocal).toEqual(original.boardLocal);
      expect(o.s.state().ui.cockpit.tabs).toHaveLength(2);
    } finally { o.wire.close(); }
  });

  it('counts pending reads through repeated diff invalidation and timeline closure without restoring closed payloads', async () => {
    const o = fixture(26);
    try {
      const attachment = o.s.state().attached_seq;
      // 48 visits precede the first saturation turn in this seeded contract.
      const visit = await retentionVisit(o, retentionTurn({ seed: 171, tasks: 26 }, 48));
      expect(visit.pressure.map(({ method, held, pending, closedPayloads, settledPending }) =>
        ({ method, held, pending, closedPayloads, settledPending }))).toEqual([
        { method: 'task.hunks', held: 8, pending: 8, closedPayloads: 0, settledPending: 0 },
        { method: 'task.timeline', held: 8, pending: 8, closedPayloads: 0, settledPending: 0 },
      ]);
      expect(Math.max(...visit.pressure.map((p) => p.settled.owners['boardReads'] ?? 0))).toBeLessThanOrEqual(1);
      expect(o.s.state().ui.cockpit.tabs).toHaveLength(0);
      expect(o.s.state().size).toEqual({ cols: 160, rows: 44 });
      expect(o.s.state().attached_seq).toBe(attachment);
    } finally { o.wire.close(); }
  });

  it('retires N completed card peeks by their remaining transcript owners on one attachment', async () => {
    const o = fixture(26);
    try {
      const attachment = o.s.state().attached_seq;
      for (let task = 3; task <= 26; task += 1) {
        o.s.event(asStamped({ type: 'task.done', taskId: String(task), workerId: `w${String(task - 1)}`, summary: `done ${String(task)}`,
          confidence: null, branch: `task/${String(task)}` }, { seq: task, at: task, repo: PROJECTS[0] }));
        await o.settle(() => Object.keys(o.s.state().extra.peeks).length === task - 2);
      }
      expect(retentionOwnership(o.s.state()).owners['peeks']).toBe(24);
      const before = retentionOwnership(o.s.state());
      o.s.set({ screen: { ...o.s.state().screen, lines: [] } });
      await o.settle(() => Object.keys(o.s.state().extra.peeks).length === 0);
      const after = retentionOwnership(o.s.state());
      expect(o.s.state().attached_seq).toBe(attachment);
      expect(after.owners['peeks']).toBe(0);
      expect(after.payloadObjects).toBeLessThan(before.payloadObjects);
      expect(after.payloadUtf8Bytes).toBeLessThan(before.payloadUtf8Bytes);
    } finally { o.wire.close(); }
  });

  it('releases held answers and restores the session when project transitions or read pressure fail', async () => {
    const o = fixture();
    const moveAway = vi.fn(() => Promise.reject(new Error('attach refused')));
    try {
      await expect(retentionRace({ ...o, moveAway }, 'project-switch')).rejects.toThrow('attach refused');
      await o.settle(() => o.wire.count('transcript.tail').answers === o.wire.count('transcript.tail').calls);
      expect(o.wire.count('transcript.tail')).toEqual({ calls: 1, answers: 1 });
      expect(o.s.state().ui.focus).toBe('input');
      expect(moveAway).toHaveBeenCalledOnce();
      const settle: Journey['settle'] = async (ready) => {
        if (o.s.state().size.cols !== 160) throw new Error('pressure refused');
        await o.settle(ready);
      };
      await expect(retentionVisit({ ...o, settle }, retentionTurn({ seed: 171, tasks: 4 }, 4))).rejects.toThrow('pressure refused');
      await o.settle(() => o.wire.count('task.hunks').answers === o.wire.count('task.hunks').calls);
      expect(o.s.state().ui.cockpit.tabs).toHaveLength(0);
      expect(o.s.state().size.cols).toBe(160);
      expect(() => o.wire.hold('task.hunks')).not.toThrow();
    } finally { o.wire.close(); }
  });

  it.each([
    { width: 1, subject: 'missing', error: 'absent from the attached project' },
    ...[0, -1, 1.5, 33, Number.NaN].map((width) => ({ width, subject: '3', error: 'tab width must be 1–32' })),
  ])('refuses subject $subject at width $width before allocating or reading', async ({ width, subject, error }) => {
    const o = fixture();
    const before = o.s.state().ui.cockpit;
    try {
      await expect(retentionVisit(o, { turn: 0, project: 0, phase: 'visits', taskId: '1', visitTaskId: subject, token: 'seeded' }, width)).rejects.toThrow(error);
      expect(o.s.state().ui.cockpit).toBe(before);
      expect(o.fake.calls).toEqual([]);
    } finally { o.wire.close(); }
  });
});
