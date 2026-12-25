// A phone picks who answers and who works (the owner, 2026-11-23: "for workers there is a switch, but it is hidden and
// limited; for chat the Mac does not allow it from a phone"). `front.list` is the desk's `/model` list and `role.set`
// its pick, so a phone chooses as the desk does. One thing stays at the machine: a row billed to an API key. Choosing
// it starts spending money per token, and that consent is the owner's at the terminal, as fast mode's is
// (`front-commands.ts phoneRefusal`). Adding a model or a key was never a phone's and is not here.
import { notFromAPhone } from '../core/relay.js';
import { err } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { Route } from './serve.js';

const KEY_BILLED = 'API key';

/** How the row `id` names in a `front.list` answer is paid for (`providers/index.ts frontPaid`); null for no such row. */
const paidOf = (listed: unknown, id: string): string | null => {
  const fronts: readonly unknown[] = isObject(listed) && Array.isArray(listed['fronts']) ? listed['fronts'] : [];
  const row = fronts.find((f) => isObject(f) && f['id'] === id);
  return isObject(row) && typeof row['paid'] === 'string' ? row['paid'] : null;
};

/** The daemon's router, for a phone: a pick of a key-billed row is refused before it reaches `role.set`; a list that
 *  cannot be read, or does not show the row, refuses the pick too: nothing then says the row is free of a key. */
export const phoneModels = (route: Route): Route => (method, params) => {
  if (method !== 'role.set') return route(method, params);
  const id = isObject(params) && typeof params['id'] === 'string' ? params['id'] : '';
  const pick = route(method, params), list = route('front.list', params);
  if (pick === null || id === '') return pick;
  return async (p, ...caller) => {
    const listed = list === null ? err('the model list could not be read') : await list(p);
    if (!listed.ok) return listed;
    // Only a row the list shows: an id it does not name could be a key's route spelled another way.
    const paid = paidOf(listed.value, id);
    if (paid === null) return err('that model is not in the list this Mac shows');
    return paid === KEY_BILLED ? err(notFromAPhone('choosing a model billed to an API key')) : pick(p, ...caller);
  };
};
