// The strip the `ctrl+q` tests stand on (task row 64; cards follow their work, 2026-10-05): the Briefy tab, `✳ #57` a
// CLI you drive, and `#59` Briefy's own task — and a key pressed on it, as the router reads it.
import { keyContext, NO_KEYS } from './kit.js';
import { routeKey, type KeyContext, type Ui } from '../ui/keymap.js';
import { newTab, openingCockpit, selectedIn, type Cockpit } from '../ui/cockpit-tree.js';

export const COCKPIT: Cockpit = selectedIn(newTab(selectedIn(newTab(openingCockpit, { label: '✳ #57' }), '57'), { label: '#59' }), '59');
export const ON_CLI: Cockpit = { ...COCKPIT, at: 0, front: false };
export const ON_TASK: Cockpit = { ...COCKPIT, at: 1, front: false };
export const BRIEFY: Cockpit = { ...COCKPIT, front: true };

const ROWS: KeyContext['rows'] = [{ taskId: '57', adapter: 'gemini', state: 'running', room: true }, { taskId: '59', adapter: 'codex', state: 'running', room: false }];
export const ctrl = (letter: string): Partial<KeyContext> => ({ input: letter, key: { ...NO_KEYS, ctrl: true } });
/** `ctrl+q`, unless `o` says another key, pressed with `ui` over the client's opening state. */
export const pressed = (ui: Partial<Ui>, o: Partial<KeyContext> = {}): readonly unknown[] => routeKey(keyContext({ ...ctrl('q'), rows: ROWS, ...o, ui: { ...keyContext().ui, ...ui } }));
/** Holding the keys of #57's CLI on its own tab. */
export const holding = { cockpit: ON_CLI, attached: '57', selected: '57', focus: 'pty' } as const;
