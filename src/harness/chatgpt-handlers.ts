// The daemon's half of Sign in with ChatGPT: the sign-in runs where the user is (`providers/chatgpt-signin.ts`) and hands
// its record here to keep, sealed. Only the email and whether a plan is held come back out; the tokens stay in the daemon.
import { z } from 'zod';
import { ok } from '../core/result.js';
import { taking, type Handler } from './taking.js';
import type { Store } from '../memory/store.js';
import { planRecord } from '../providers/chatgpt-signin.js';
import { keepPlan, planHost, planStatus, signOutPlan } from '../providers/chatgpt-plan.js';


const keepParams = z.object({ record: planRecord });

/** `changed`: a sign-in kept or signed out changes what pays for work, so held and open work is looked at again. */
export const chatgptHandlers = (store: Pick<Store, 'doorOf' | 'keepDoor' | 'forgetDoor'>, changed: () => void): readonly (readonly [string, Handler])[] => [
  // What a sign-in starts from: this host's id, and, signing in again, the account's client and its hints.
  ['chatgpt.host', () => Promise.resolve(ok(planHost(store)))],
  ['chatgpt.keep', taking(keepParams, 'chatgpt.keep needs {record}', ({ record }) => { keepPlan(store, record); changed(); return ok(planStatus(store)); })],
  ['chatgpt.signOut', async () => { const said = await signOutPlan(store); changed(); return ok(said); }],
];
