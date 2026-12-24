// **The daemon's half of Sign in with ChatGPT** (task row 106, 2026-10-09). The sign-in itself runs where you are —
// `briefy login chatgpt`, whose browser comes back to its own loopback (`providers/chatgpt-signin.ts`) — and hands the
// daemon the record to keep, sealed, beside every key it holds (`providers/chatgpt-plan.ts`). Only the email and whether
// a plan is held ever come back out; the tokens stay in the daemon.
import { z } from 'zod';
import { ok } from '../core/result.js';
import { taking, type Handler } from './taking.js';
import type { Store } from '../memory/store.js';
import { planRecord } from '../providers/chatgpt-signin.js';
import { keepPlan, planHost, planStatus, signOutPlan } from '../providers/chatgpt-plan.js';


const keepParams = z.object({ record: planRecord });

export const chatgptHandlers = (store: Pick<Store, 'doorOf' | 'keepDoor' | 'forgetDoor'>): readonly (readonly [string, Handler])[] => [
  // What a sign-in starts from: this host's id, and, signing in again, the account's client and its hints.
  ['chatgpt.host', () => Promise.resolve(ok(planHost(store)))],
  ['chatgpt.keep', taking(keepParams, 'chatgpt.keep needs {record}', ({ record }) => { keepPlan(store, record); return ok(planStatus(store)); })],
  ['chatgpt.signOut', async () => ok(await signOutPlan(store))],
];
