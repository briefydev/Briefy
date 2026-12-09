// The + form reuses /model and /key. Only the worker role changes; the task draft stays in its own field.
import { shownRoles } from '../core/roles.js';
import { keyOffers } from './derive.js';
import { detach } from './keymap-cockpit.js';
import type { Command, KeyContext, Ui } from './keymap.js';
import { TASK, type NewPick } from './new-form.js';

export const taskModelPicker = (ui: Pick<Ui, 'newTask' | 'newPick' | 'picking'>): boolean => ui.newTask !== null && ui.newPick?.choosingWorker === true && ui.picking;

export const backToTask = (ui: Pick<Ui, 'newPick'>): Partial<Ui> => {
  const pick = { ...(ui.newPick ?? { on: TASK, offers: [], model: 0, effort: 0 }) };
  delete pick.choosingWorker;
  return { picking: false, pick: -1, pickFor: 0, newPick: pick };
};

/** Briefy picked with no key to run on (`capsule.ts`): the worker's picker opens over the box with the first key it offers
 *  asked for — the `/key` card the picker's own `+ <vendor> key` row opens — and the chip goes to Briefy once one is
 *  saved. Esc on each gives the box back, its line kept. */
export const openKeyFlow = (c: KeyContext, pick: NewPick): Command[] => {
  const key = c.fronts === null ? undefined : keyOffers(c.fronts)[0];
  return [
    ...(c.ui.attached === null ? [] : detach(c.ui.attached)),
    { type: 'patch', patch: { picking: true, pick: -1, pickFor: shownRoles(c.settings?.view?.tests).indexOf('worker'), newPick: { ...pick, choosingWorker: true, fallback: true } } },
    ...(key === undefined ? [] : [{ type: 'line' as const, text: `/key ${key.vendor} ${key.state === 'off' ? 'on' : 'pick'}` }]),
  ];
};
