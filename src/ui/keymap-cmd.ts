// The two commands every key table builds, in one place (R7). Three files were writing the same two lines —
// the router, the Esc ladder and the dialogs — and a fourth would have been a clone the gate refuses.
import type { Command, KeyContext, KeyFlags, Ui } from './keymap.js';
import type { Profile } from '../harness/modes.js';
import { UI } from '../core/budgets.js';
import { keyToAction, type EditorAction } from './editor.js';

export type Patch = Extract<Command, { readonly type: 'patch' }>;
export const patch = (p: Partial<Ui>): Patch => ({ type: 'patch', patch: p });

export const call = (method: string, params?: unknown): Command => (params === undefined ? { type: 'call', method } : { type: 'call', method, params });

/** Terminal fields share line ends, visible selection, and forward Delete even without a printable byte. */
export const fieldEdit = (input: string, key: KeyFlags): EditorAction | null => {
  const end = key.home ? 'home' : key.end ? 'end' : null;
  if (end !== null) return key.shift ? { type: 'extend', move: end } : { type: end };
  if (key.delete && !key.backspace && !key.meta) return { type: 'delete' };
  return keyToAction(input, key);
};

/** Stops the turn on show, by its id (front-door E2): a press stops what the person saw, never a line that began since —
 *  on 2026-10-27 ten presses each stopped whichever waiting line had just started. */
export const stopShown = (c: { readonly turn?: string | null }): Command => call('turn.cancel', c.turn === undefined || c.turn === null ? undefined : { turnId: c.turn });

/** The dial moved to `profile`: the bar at once, and the daemon's own call — what ⇧⇥, the dial dialog and the settings
 *  dialog's mode row all send, so the three can never move it two ways. */
export const dialTo = (profile: Profile): Command[] => [patch({ profile }), call('profile.set', { profile })];

/** Two presses of the same key inside this are the double: `Esc Esc`. The quitting chords hold for as long as their ask
 *  stands (`QUIT_ASK_MS`). */
export const DOUBLE_MS = 1000;

/** **Enter on an empty line sends what waits, now**: the answer stops, and your waiting lines go next. Only a press of its
 *  own: `lastEnter` moves with every Enter and every line queued, so the one that queued a line, the second of a double and
 *  a held key stop nothing. A card up keeps Enter for itself. */
export const sendNow = (c: Pick<KeyContext, 'busy' | 'turn' | 'queued' | 'question' | 'login' | 'now' | 'ui'>): Command[] | null => {
  const running = c.busy && typeof c.turn === 'string';
  if (!running || c.queued === 0 || c.question !== null || c.login !== null) return null;
  return c.now - (c.ui.lastEnter ?? 0) < DOUBLE_MS ? null : [{ type: 'send-now' }, stopShown(c)];
};

/** **How long the next `^C` or `^D` quits: as long as its ask stands in the corner** (walk 5). The ask said "press ^C
 *  again to quit" for five seconds while only the first counted, and a press made after reading it asked again — the
 *  ask is meant to be read first, since it names the agents that keep running (`parting.ts`). */
const QUIT_ASK_MS = UI.toastMs;

/** The quitting chord's second press: inside its ask (`asked`, 0 before any), with nothing typed since — a line begun
 *  under the ask is the key's to clear first, never one a quit takes with it. */
export const quitArmed = (c: Pick<KeyContext, 'now' | 'editor'>, asked: number): boolean => asked > 0 && c.editor.text === '' && c.now - asked < QUIT_ASK_MS;
