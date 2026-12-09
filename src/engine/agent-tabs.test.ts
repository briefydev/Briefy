// Your own agents' tabs (task row 65, 2026-10-05): a click on an agent's row opens it on its own tab, as `▸ agents`
// does, and the tabs you had on your agents come back when a client opens again.
import { describe, expect, it } from 'vitest';
import { boardRow } from '../evals/board-fixture.js';
import { newTab, openingCockpit, selectedIn, type Cockpit } from '../ui/cockpit-tree.js';
import { agentTabsKept, agentTabsToKeep } from '../ui/agent-tabs.js';
import { restoreTree } from '../ui/tree.js';
import { taskStarted } from './loop-fixture.js';
import { clickOn, emitted, mount, settle } from './drive-fixture.js';
import { cockpitSizes, type BoardRow } from '../core/rpc.js';

const CLIS = [{ id: 'codex', models: [], name: 'Codex', mark: '⬢' }, { id: 'gemini', models: [], name: 'Gemini', mark: '◇' }];

/** An agent open here: a room's row, as the board hands it back on attach. */
const agentRow = (id: string, state: 'running' | 'done' = 'running'): BoardRow => ({ ...boardRow(Number(id) - 1, state), adapter: 'codex', room: `s${id}`, brief: `agent ${id}` });

const labels = (c: Cockpit): readonly (string | undefined)[] => c.tabs.map((t) => t.label);

describe('a click on an agent’s row', () => {
  /** Two agents open, #110 and #111, and #120, a task of Briefy's own. */
  const standing = () => {
    const m = mount({ repo: '/r/triage', answer: (method) => (method === 'room.clis' ? CLIS : null) });
    const agent = (taskId: string) => taskStarted({ taskId, workerId: `w${taskId}`, repo: '/r/triage', brief: `agent ${taskId}` }).map((e) => (e.type === 'task.started' ? { ...e, adapter: 'codex', room: true as const } : e));
    emitted(m, ...agent('110'), ...agent('111'), ...taskStarted({ taskId: '120', workerId: 'w120', repo: '/r/triage', brief: 'briefy own' }));
    return m;
  };
  const strip = (m: ReturnType<typeof mount>): string => m.frame()[0] ?? '';
  const clicked = async (m: ReturnType<typeof mount>, text: string): Promise<void> => {
    clickOn(m, text);
    await settle();
  };
  /** Standing, with #110 clicked open. */
  const onFirst = async (): Promise<ReturnType<typeof mount>> => {
    const m = standing();
    await settle();
    await clicked(m, 'triage · 110');
    return m;
  };

  it('opens each agent on a tab of its own wearing its mark, with its keys — the next one no longer replaces it', async () => {
    const m = await onFirst();
    await clicked(m, 'triage · 111');
    expect(strip(m)).toMatch(/⬢ #110 +⬢ #111/u);
    expect(m.fake.asked.filter((a) => a.method === 'task.attach').map((a) => a.params)).toEqual([{ taskId: '110' }, { taskId: '111' }]);
  });

  it('a task of Briefy’s own goes to the tab that is nobody’s — never into an agent’s tab', async () => {
    const m = await onFirst();
    await clicked(m, 'triage · 120');
    // The tab that is nobody's says what it shows, task 120, not its number (task row 105).
    expect(strip(m)).toMatch(/⬢ #110 +#120 /u);
    await clicked(m, '⬢ #110');
    expect(m.frame().join('\n')).not.toContain('briefy own');
  });

  // Task row 113: a switch carries the agent on in another CLI under its own number, in its own tab — which then wears
  // that CLI's mark, as the daemon's list says it, where it kept the one it opened with.
  it('wears the mark of the CLI its agent was switched to, in the same tab', async () => {
    const m = await onFirst();
    expect(strip(m)).toContain('⬢ #110');
    emitted(m, { type: 'task.started', taskId: '110', workerId: 'w110', adapter: 'gemini', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 99, at: 99, repo: '/r/triage' });
    await settle();
    expect(strip(m)).toContain('◇ #110');
    expect(strip(m)).not.toContain('⬢ #110');
  });

  it('a press on its lit row on the board opens it the same way', async () => {
    const m = standing();
    await settle();
    await clicked(m, 'agent 111');
    await clicked(m, 'agent 111');
    expect(strip(m)).toContain('⬢ #111');
  });
});

describe('the tabs on your agents, kept', () => {
  const tree = restoreTree([agentRow('110'), agentRow('111'), boardRow(119, 'running')]);
  const opened = (c: Cockpit, task: string, label?: string): Cockpit => ({ ...selectedIn(newTab(c, label === undefined ? {} : { label }), task), front: true });
  const shown = (c: Cockpit): readonly (string | null | undefined)[] => c.tabs.map((t) => Object.values(t.panes)[0]?.subject);

  it('keeps each labelled tab on an agent still open, in strip order — not a plain tab, nor Briefy’s task', () => {
    const c = opened(opened(opened(openingCockpit, '120'), '111', '⬢ #111'), '110', '⬢ #110');
    expect(agentTabsToKeep(c, tree)).toEqual([
      { task: '111', label: '⬢ #111' },
      { task: '110', label: '⬢ #110' },
    ]);
  });

  it('opens them again behind the Briefy tab, for the agents still open here, once each', () => {
    const c = agentTabsKept(openingCockpit, [{ task: '110', label: '⬢ #110' }, { task: '404', label: '⬢ #404' }, { task: '110', label: '⬢ #110' }], tree);
    expect([labels(c), shown(c), c.front]).toEqual([['⬢ #110'], ['110'], true]);
  });

  it('come back on a reopen, drawn on the strip — an agent no longer here does not', () => {
    const m = mount({ board: [agentRow('110'), agentRow('111', 'done')], sizes: { agents: [{ task: '110', label: '⬢ #110' }, { task: '111', label: '⬢ #111' }, { task: '999', label: '⬢ #999' }] } });
    const strip = m.frame()[0] ?? '';
    // The Briefy tab reads `briefy` alone since 2026-11-28: its folder is on the pane's own title beside it.
    expect(strip).toMatch(/briefy +⬢ #110 +⬢ #111/u);
    expect(strip).not.toContain('#999');
  });

  it('are sent to be kept as they change, and only the agents’ tabs', async () => {
    const m = mount({ repo: '/r/triage', answer: (method) => (method === 'room.clis' ? CLIS : null) });
    emitted(m, ...taskStarted({ taskId: '110', workerId: 'w110', repo: '/r/triage', brief: 'agent 110' }).map((e) => (e.type === 'task.started' ? { ...e, adapter: 'codex', room: true as const } : e)));
    await settle();
    clickOn(m, 'triage · 110');
    await settle();
    m.frame();
    await settle();
    const kept = m.fake.asked.filter((a) => a.method === 'cockpit.sizes').map((a) => cockpitSizes.parse(a.params).agents);
    expect(kept.at(-1)).toEqual([{ task: '110', label: '⬢ #110' }]);
  });
});
