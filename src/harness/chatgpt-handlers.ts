// The daemon's half of Sign in with ChatGPT: the sign-in runs where the user is (`providers/chatgpt-signin.ts`) and hands
// its record here to keep, sealed. Only the email and whether a plan is held come back out; the tokens stay in the daemon.
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { taking, type Handler } from './taking.js';
import type { Store } from '../memory/store.js';
import { planRecord } from '../providers/chatgpt-signin.js';
import { holdsPlan, keepPlan, planHost, planStatus, signOutPlan } from '../providers/chatgpt-plan.js';


const keepParams = z.object({ record: planRecord });

type Deps = { readonly bus: Pick<EventBus, 'emit'>; readonly store: Pick<Store, 'doorOf' | 'hasDoor' | 'keepDoor' | 'forgetDoor'> };

export const chatgptHandlers = ({ bus, store }: Deps): readonly (readonly [string, Handler])[] => [
  // What a sign-in starts from: this host's id, and, signing in again, the account's client and its hints.
  ['chatgpt.host', () => Promise.resolve(ok(planHost(store)))],
  ['chatgpt.keep', taking(keepParams, 'chatgpt.keep needs {record}', ({ record }) => {
    keepPlan(store, record);
    const now = planStatus(store);
    if (now.signedIn) bus.emit({ type: 'settings.changed', what: '/chatgpt' });
    return ok(now);
  })],
  ['chatgpt.signOut', async () => {
    const held = holdsPlan(store), said = await signOutPlan(store);
    if (held && !holdsPlan(store)) bus.emit({ type: 'settings.changed', what: '/chatgpt' });
    return ok(said);
  }],
];
