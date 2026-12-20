// What a worker's own terminal hears besides its keys (rooms task row 2): a paste the way its terminal would send
// it, and focus in and out when its pane gains and loses the keys — only to a program that asked (1004).
import { describe, expect, it } from 'vitest';
import type { ScreenView } from '../core/rpc.js';
import { focusReports, paste, pasted, type Holding } from './pty-input.js';
import { stand } from './loop-fixture.js';
import { emptyEditor, expandPastes } from '../ui/editor.js';
import { draftOf, type NewPick } from '../ui/new-form.js';
import { BOARD_PANE, focusPane, tabOf } from '../ui/cockpit-tree.js';
import { boardHasKeys } from '../ui/keymap-board.js';
import { DOCK_ID } from '../ui/screens/cockpit-dock.js';

const TASK = '7';
const E = '\u001b';
const SCREEN: ScreenView = { rows: [], size: { cols: 5, rows: 1 }, cursor: { row: 0, col: 0, visible: true }, last: '', retired: 0, title: '', mouse: { tracking: 0, sgr: false }, clip: null, keys: { flags: 1, paste: true, focus: true }, pictures: [] };

/** The pane on task 7 holding the keys (or not), its program asking for `keys`, the window focused (or not). */
const at = (o: { readonly holding: boolean; readonly focused?: boolean; readonly keys?: Partial<ScreenView['keys']> }): Holding => ({
  ui: { focus: o.holding ? 'pty' : 'input', attached: TASK, focused: o.focused ?? true },
  extra: { screens: { [TASK]: { ...SCREEN, keys: { ...SCREEN.keys, ...o.keys } } } },
});

describe('a paste while a worker’s terminal holds the keys', () => {
  it('goes to the program bracketed, and no end marker inside it can end it early', () => {
    expect(pasted(at({ holding: true }), `one\n${E}[201~two`)).toEqual({ taskId: TASK, bytes: `${E}[200~one\ntwo${E}[201~` });
  });

  it('sends its line breaks as returns to a program that did not ask for brackets', () => {
    expect(pasted(at({ holding: true, keys: { paste: false } }), 'one\r\ntwo\nthree')).toEqual({ taskId: TASK, bytes: 'one\rtwo\rthree' });
  });

  it('is the composer’s while Briefy holds the keys', () => {
    expect(pasted(at({ holding: false }), 'text')).toBeNull();
  });
});

describe('focus reports to the program that asked', () => {
  const reporting = (): { readonly sent: string[]; readonly run: (st: Holding) => void } => {
    const sent: string[] = [];
    let st = at({ holding: false });
    const effect = focusReports({ state: () => st, send: (k) => sent.push(`${k.taskId}:${k.bytes}`) });
    return { sent, run: (next) => { st = next; effect(); } };
  };

  it('says in when its pane takes the keys, out and in with the window, out when the keys go back', () => {
    const r = reporting();
    r.run(at({ holding: true }));
    r.run(at({ holding: true }));
    r.run(at({ holding: true, focused: false }));
    r.run(at({ holding: true, focused: true }));
    r.run(at({ holding: false }));
    expect(r.sent).toEqual([`${TASK}:${E}[I`, `${TASK}:${E}[O`, `${TASK}:${E}[I`, `${TASK}:${E}[O`]);
  });

  it('tells a program that never asked, or stopped asking, nothing', () => {
    const r = reporting();
    r.run(at({ holding: true, keys: { focus: false } }));
    r.run(at({ holding: true }));
    r.run(at({ holding: true, keys: { focus: false } }));
    r.run(at({ holding: false, keys: { focus: false } }));
    expect(r.sent).toEqual([`${TASK}:${E}[I`]);
  });
});

describe('a paste while a dialog is up (2026-10-01)', () => {
  const pastes = (ui: Parameters<ReturnType<typeof stand>['s']['patch']>[0], text: string) => {
    const { s } = stand();
    s.setExtra((x) => ({ ...x, screens: { [TASK]: SCREEN } }));
    s.patch(ui);
    const calls: string[] = [];
    paste(s, text, { call: (method) => calls.push(method), insertDrop: () => false });
    return { ui: s.state().ui, draft: s.state().editor.text, calls };
  };

  it('goes into the + box\'s line — not into the draft behind it, nor the room under it', () => {
    const into = pastes({ newTask: 'fix ' }, 'the login');
    expect([into.ui.newTask, into.draft, into.calls]).toEqual(['fix the login', '', []]);
    expect(pastes({ newTask: '', focus: 'pty', attached: TASK }, 'x').calls).toEqual([]);
  });

  it('pastes at the form caret and keeps the original text behind a compact label', () => {
    const text = 'fix login';
    const editor = { ...emptyEditor(), text, cursor: 4 };
    const pasted = '  details\n'.repeat(150);
    const into = pastes({ newTask: text, newDraft: editor }, pasted);
    expect(into.ui.newTask).toContain('fix [Pasted text #1');
    expect(expandPastes(draftOf(into.ui))).toBe(`fix ${pasted}login`);
    expect(into.draft).toBe('');
  });

  it('keeps a pasted key masked and worker searches separate from the draft', () => {
    const pick: NewPick = { on: 'gemini', offers: [{ id: 'gemini', models: [], login: 'key' }], model: 0, effort: 0 };
    const secret = pastes({ newTask: 'my task', newPick: pick }, 'test- key\n');
    expect(secret.ui.newPick?.key).toBe('test-key');
    expect(secret.ui.newTask).toBe('my task');
    expect(secret.ui.newDraft).toBeNull();
    const search = pastes({ newTask: 'my task', newPick: { ...pick, panel: { filter: '', at: 0 } } }, 'gemini');
    expect(search.ui.newPick?.panel?.filter).toBe('gemini');
    expect(search.ui.newTask).toBe('my task');
    expect(pastes({ newTask: 'waiting', newPick: { ...pick, opening: true } }, 'ignored').ui.newTask).toBe('waiting');
  });

  it('goes nowhere while another dialog is up over the room you hold — the program hears nothing', () => {
    const over = pastes({ dial: true, focus: 'pty', attached: TASK }, 'rm -rf');
    expect([over.ui.dial, over.draft, over.calls]).toEqual([true, '', []]);
  });

  it('still goes to the program when nothing is open over it', () => {
    expect(pastes({ focus: 'pty', attached: TASK }, 'ls').calls).toEqual(['task.keys']);
  });
});

// The owner, 2026-12-16: Enter opened an old task on the board while a pasted text stood in the box. The paste had
// gone into the draft and left the keys with the board, where a typed letter gives them back.
describe('a paste while the board holds the keys', () => {
  it('lands in the draft and brings the keys with it, so the next Enter is the draft\'s', () => {
    const { s } = stand();
    s.patch({ cockpit: focusPane({ ...s.state().ui.cockpit, front: true }, BOARD_PANE) });
    expect(boardHasKeys(s.state())).toBe(true);
    paste(s, 'follow it.\rWhere', { call: () => undefined, insertDrop: () => false });
    expect(s.state().editor.text).toBe('follow it.\nWhere');
    expect(boardHasKeys(s.state())).toBe(false);
    expect(tabOf(s.state().ui.cockpit).focused).toBe(DOCK_ID);
  });
});
