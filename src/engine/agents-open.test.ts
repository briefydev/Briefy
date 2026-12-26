// `▸ agents` on the tab strip and `/drive` alone (2026-10-05): `+`'s box on your own agents — the ones open here to go
// back into, newest first, then the CLIs to start one on — and its Enter on an open one, which takes you back into it.
import { describe, expect, it } from 'vitest';
import { fakeClient } from '../evals/frame-fixture.js';
import { newTab, selectedIn, tabOf } from '../ui/cockpit-tree.js';
import { createLines, type LineDeps } from './lines.js';
import { sessionOn, taskStarted, until } from './loop-fixture.js';
import { goToRoom, openAgents, openAgentsOf } from './room-open.js';
import type { Session } from './session.js';
import { clickOn, findText, mount, settle } from './drive-fixture.js';

const CLIS = [{ id: 'codex', models: [], name: 'Codex', mark: '⬢' }];

/** A session on the demo repo with two rooms open — #110 then #111 — and a task of Briefy's own, #120; none at all
 *  where `bare`. */
const standing = (o: { readonly bare?: true } = {}) => {
  const fake = fakeClient((method) => (method === 'room.clis' ? CLIS : null));
  const s = sessionOn(fake.client, { repo: '/demo' });
  if (o.bare === true) return { s, fake };
  const room = (taskId: string, brief: string) => taskStarted({ taskId, workerId: `w${taskId}`, repo: '/demo', brief }).map((e) => (e.type === 'task.started' ? { ...e, adapter: 'codex', room: true as const } : e));
  for (const e of [...room('110', 'fix the login\nand its test'), ...room('111', ''), ...taskStarted({ taskId: '120', workerId: 'w120', repo: '/demo', brief: 'briefy’s own' })]) s.event(e);
  return { s, fake };
};

describe('the agents form, opened', () => {
  it('lists the agents open here, newest first, each with its CLI, its word and its first line — no task of Briefy’s', () => {
    const { s } = standing();
    expect(openAgentsOf(s.state().tree)).toEqual([
      { taskId: '111', cli: 'codex', word: 'running', brief: '' },
      { taskId: '110', cli: 'codex', word: 'running', brief: 'fix the login' },
    ]);
  });

  it('opens on the newest of them, fills in the CLIs as the daemon lists them, and shuts on a second press', async () => {
    const { s, fake } = standing();
    openAgents(s, () => undefined);
    expect([s.state().ui.newTask, s.state().ui.newPick?.agents, s.state().ui.newPick?.on]).toEqual(['', true, '#111']);
    await until(() => fake.calls.includes('room.clis') && (s.state().ui.newPick?.offers.length ?? 0) > 0);
    expect(s.state().ui.newPick?.on).toBe('#111');
    openAgents(s, () => undefined);
    expect(s.state().ui.newTask).toBeNull();
  });

  it('asks for the frame that draws the CLIs once they are in (task row 116)', async () => {
    const { s } = standing({ bare: true });
    const frames: string[] = [];
    openAgents(s, () => { frames.push(s.state().ui.newPick?.on ?? ''); });
    await until(() => frames.length > 0);
    expect(frames).toEqual(['codex']);
  });

  it('with none open, picks the first CLI once the daemon has listed them', async () => {
    const { s } = standing({ bare: true });
    openAgents(s, () => undefined);
    expect(s.state().ui.newPick?.on).toBe('task');
    await until(() => s.state().ui.newPick?.on === 'codex');
    expect(s.state().ui.newPick?.row).toBeUndefined();
  });

  it('is what /drive alone and /agents open — /drive <cli> still opens that CLI', () => {
    for (const line of ['/drive', '/agents']) {
      const { s, fake } = standing();
      const quiet = (): void => undefined;
      const d: LineDeps = { call: quiet, quit: quiet, answerCard: quiet, switchRepo: () => Promise.resolve(), takes: () => false, say: quiet, echo: quiet, changed: quiet, settle: quiet, addRepo: quiet, sent: quiet, dismiss: quiet };
      createLines(s, d).runLine(line);
      expect(s.state().ui.newPick?.agents).toBe(true);
      expect(fake.calls.includes('task.room')).toBe(false);
    }
  });
});

describe('going back into an open agent', () => {
  it('closes the form, brings its own tab to the front and takes its keys', () => {
    const { s } = standing();
    const withTab = selectedIn(newTab(s.state().ui.cockpit, { label: '⬢ #110' }), '110');
    s.patch({ cockpit: { ...withTab, front: true } });
    openAgents(s, () => undefined);
    let toggled = 0;
    goToRoom(s, () => { toggled += 1; }, '110');
    expect([s.state().ui.newTask, s.state().ui.cockpit.front, tabOf(s.state().ui.cockpit).label, s.state().ui.selected, toggled]).toEqual([null, false, '⬢ #110', '110', 1]);
    expect(s.state().ui.cockpit.tabs).toHaveLength(1);
  });

  it('opens a tab wearing its mark where it has none any more', async () => {
    const { s } = standing();
    openAgents(s, () => undefined);
    await until(() => (s.state().ui.newPick?.offers.length ?? 0) > 0);
    goToRoom(s, () => undefined, '111');
    expect([tabOf(s.state().ui.cockpit).label, s.state().ui.selected]).toEqual(['⬢ #111', '111']);
  });

  it('leaves the terminal you held first — and only gives the keys back where you already hold this one', () => {
    const { s } = standing();
    const toggles: (string | null)[] = [];
    const toggle = (s2: Session) => (): void => {
      toggles.push(s2.state().ui.attached);
      s2.patch({ attached: s2.state().ui.attached === null ? '110' : null });
    };
    s.patch({ attached: '111', focus: 'pty' });
    goToRoom(s, toggle(s), '110');
    expect(toggles).toEqual(['111', null]);
    s.patch({ focus: 'input' });
    goToRoom(s, toggle(s), '110');
    expect([toggles.length, s.state().ui.focus]).toEqual([2, 'pty']);
  });
});

describe('▸ agents, clicked on the real screen', () => {
  it('opens the agents form where it is drawn, and lists the CLIs to start one on', async () => {
    const m = mount({ answer: (method) => (method === 'room.clis' ? CLIS : null) });
    await settle();
    clickOn(m, '▸ agents');
    await settle();
    expect(findText(m, 'agents · triage').row).toBeGreaterThan(0);
    expect(findText(m, '⬢ Codex').row).toBeGreaterThan(0);
    expect(() => findText(m, 'Briefy  plans')).toThrow();
  });
});
