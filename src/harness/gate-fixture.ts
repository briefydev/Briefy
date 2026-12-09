// Test-only: **one machine's permission gate**, as a daemon serving two checkouts has it (A8) — one store, one
// bus, and a gate kept per repo, so what a gate says once it remembers saying. Its own file because the session
// card's test and its eval both drive it, and two copies of a bus subscriber four lines long is a clone jscpd is
// right about (R7).
import { createBus, type Stamped } from '../core/events.js';
import type { Decision, PermissionRequest, WorkerRef } from '../workers/adapter.js';
import type { Store } from '../memory/store.js';
import { createAsker } from './ask.js';
import { freshStore } from './fixture.js';
import type { Profile } from './modes.js';
import { permissionGate } from './permissions.js';

/** A card as a client would draw it: what it says, how far it reaches, whether git takes it back. */
export type Card = { readonly tool: string; readonly what: string; readonly reach: string; readonly reversible: boolean };

export type Machine = {
  readonly ask: (repo: string, ref: WorkerRef, req: PermissionRequest) => Promise<Decision>;
  /** Every card raised, in order — which for most of these cases is none. */
  readonly cards: () => readonly Card[];
  /** Every `granted` line the room would draw: what briefy decided for you, said rather than asked. */
  readonly granted: () => readonly string[];
  readonly store: Store;
};

/** The gate's clock, fixed: a grant's own dates are read off it. */
const NOW = 1;

/** `reply` answers any card that goes up. A case whose whole point is that none does still passes one, so a
 *  regression reads as a red line and never as a wait nobody is there to end. */
export const machineGate = (profile: Profile, reply: string | null = null): Machine => {
  const bus = createBus();
  const asker = createAsker(bus);
  const store = freshStore();
  const cards: Card[] = [];
  const granted: string[] = [];
  bus.subscribe((e: Stamped) => {
    if (e.type === 'permission.request') cards.push({ tool: e.tool, what: e.what, reach: e.blastRadius, reversible: e.reversible });
    if (e.type === 'task.alert' && e.kind === 'granted') granted.push(e.detail);
    if (e.type !== 'question.asked' || reply === null) return;
    asker.answer(e.questionId, reply);
  });
  const gates = new Map<string, ReturnType<typeof permissionGate>>();
  return {
    ask: (repo, ref, req) => {
      const kept = gates.get(repo) ?? permissionGate({ store, bus, asker, profile: () => profile, repo, now: () => NOW });
      gates.set(repo, kept);
      return kept(ref, req);
    },
    cards: () => cards,
    granted: () => granted,
    store,
  };
};
