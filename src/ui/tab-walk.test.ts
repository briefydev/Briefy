// ← and → walk the tabs from Briefy's own empty line (the owner, 2026-10-05: "the tabs should also scrollable with left
// and right keyboard"), and never take an arrow from a CLI or from a line being written.
import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { emptyCockpit, newTab, selectedIn, workerOfTab, type Cockpit } from './cockpit-tree.js';
import type { Command, KeyContext } from './keymap.js';
import { firstKeys } from './keymap-stack.js';
import { emptyEditor, reduceEditor } from './editor.js';

/** The Briefy tab, then three: an agent (#141), a worker of Briefy's own (#150), and an agent whose CLI is closed (#142). */
const strip = (): Cockpit => {
  let c: Cockpit = { ...emptyCockpit, tabs: [], front: true };
  for (const id of ['141', '150', '142']) c = selectedIn(newTab(c), id);
  return { ...c, front: true };
};
const ROWS: KeyContext['rows'] = [
  { taskId: '141', adapter: 'codex', state: 'running', room: true },
  { taskId: '150', adapter: 'codex', state: 'running' },
  { taskId: '142', adapter: 'codex', state: 'running', room: true, closed: true },
];
const arrow = (way: 'left' | 'right', over: Partial<KeyContext> = {}): KeyContext =>
  keyContext({ key: { ...NO_KEYS, leftArrow: way === 'left', rightArrow: way === 'right' }, rows: ROWS, ...over, ui: { ...keyContext().ui, cockpit: strip(), ...over.ui } });

/** The cockpit and the ui fields the walk patched, folded together. */
const patched = (cmds: readonly Command[] | null): Partial<KeyContext['ui']> => (cmds ?? []).reduce<Partial<KeyContext['ui']>>((ui, c) => (c.type === 'patch' ? { ...ui, ...c.patch } : ui), {});
const calls = (cmds: readonly Command[] | null): readonly string[] => (cmds ?? []).flatMap((c) => (c.type === 'call' ? [`${c.method} ${JSON.stringify(c.params)}`] : []));

describe('← and → on Briefy’s empty line', () => {
  it('walk from the Briefy tab onto an agent, keeping Briefy’s line open over it so the next arrow walks on', () => {
    const cmds = firstKeys(arrow('right'));
    const ui = patched(cmds);
    expect([ui.cockpit?.front, ui.cockpit === undefined ? null : workerOfTab(ui.cockpit), ui.attached, ui.prompting, ui.focus]).toEqual([false, '141', '141', true, 'input']);
    expect(calls(cmds)).toEqual(['task.attach {"taskId":"141"}']);
  });

  it('walk on from an agent to Briefy’s own worker, letting the agent go', () => {
    const on = { ...strip(), front: false, at: 0 };
    const ui0 = { ...keyContext().ui, cockpit: on, attached: '141', prompting: true };
    const cmds = firstKeys(arrow('right', { ui: ui0 }));
    const ui = patched(cmds);
    expect([ui.cockpit === undefined ? null : workerOfTab(ui.cockpit), ui.attached, ui.prompting, ui.selected]).toEqual(['150', null, false, '150']);
    expect(calls(cmds)).toEqual(['task.detach {"taskId":"141"}']);
  });

  it('go round the strip: ← from the Briefy tab is the last tab, and a closed agent is only shown', () => {
    const ui = patched(firstKeys(arrow('left')));
    expect([ui.cockpit === undefined ? null : workerOfTab(ui.cockpit), ui.attached, ui.prompting]).toEqual(['142', null, false]);
  });

  it('are the line’s own while you are writing on it, and nothing walks with no tabs to walk to', () => {
    const editor = reduceEditor(emptyEditor(), { type: 'set', text: 'fix the' });
    expect(firstKeys(arrow('right', { editor }))).toBeNull();
    expect(firstKeys(arrow('right', { ui: { ...keyContext().ui, cockpit: { ...emptyCockpit, tabs: [], front: true } } }))).toBeNull();
    expect(firstKeys(keyContext({ key: { ...NO_KEYS, rightArrow: true, shift: true }, ui: { ...keyContext().ui, cockpit: strip() } }))).toBeNull();
  });

  it('never reach a CLI that holds the keys', () => {
    const ui0 = { ...keyContext().ui, cockpit: { ...strip(), front: false, at: 0 }, attached: '141' };
    const cmds = firstKeys(arrow('right', { focus: 'pty', attachedScreen: true, ui: ui0 }));
    expect(patched(cmds).cockpit).toBeUndefined();
  });
});
