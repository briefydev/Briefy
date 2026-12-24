// Test-only: the door a harness's own tools reach Briefy through, faked once for both paths' tests (R7). It refuses
// every command, forbids anything naming `.env`, and writes down each call, each row and each answer it is told.
import type { OwnCall, OwnDoor } from './types.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { watchedCtx } from '../tools/fixture.js';
import { createOwnDoor } from '../harness/own-door.js';

/** A real checkout boundary and a dial that allows everything: the policy itself must still refuse edits. */
export const checkoutDoor = (): ReturnType<typeof watchedCtx> & { readonly door: OwnDoor } => {
  const watched = watchedCtx('native-checkout');
  mkdirSync(join(watched.dir, '.git'));
  return { ...watched, door: createOwnDoor({ permits: () => Promise.resolve('allow'), context: () => watched.ctx }) };
};

export type Heard = { readonly permitted: OwnCall[]; readonly seen: string[]; readonly said: string[] };

export const heardDoor = (): { readonly h: Heard; readonly door: OwnDoor } => {
  const h: Heard = { permitted: [], seen: [], said: [] };
  const door: OwnDoor = {
    permit: (call) => {
      h.permitted.push(call);
      return Promise.resolve(call.kind === 'shell' ? 'denied by user: shell' : null);
    },
    forbid: (_tool, input) => (JSON.stringify(input).includes('.env') ? 'never read .env' : null),
    seen: (id, call, shown) => h.seen.push(`${id} ${call.kind} ${shown.name} ${JSON.stringify(shown.input)}`),
    said: (id, output, failed, refused) => h.said.push(`${id} ${JSON.stringify(output)} ${String(failed)}${refused === true ? ' refused' : ''}`),
  };
  return { h, door };
};
