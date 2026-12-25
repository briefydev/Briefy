// OpenAI's auth endpoints, faked for the tests of Briefy's own Sign in with ChatGPT (task row 106): no call leaves.
import { ok } from '../core/result.js';
import { PLAN_SCOPE, type PlanRecord } from './chatgpt-signin.js';
import { KEYS, specOf, type KeySpec } from './keys.js';
import { planHeard, USAGE_LIMIT } from './plan-limits.js';
import { ChildProcess, type execFile } from 'node:child_process';

/** A vendor status reply without starting a process or giving it access to any login. */
export const execFileReply = (answer: () => { readonly code: number; readonly stderr: string; readonly stdout?: string }) => (...args: Parameters<typeof execFile>): ChildProcess => {
  const callback = args.findLast((arg) => typeof arg === 'function');
  const { code, stderr, stdout = '' } = answer();
  if (typeof callback === 'function') callback(code === 0 ? null : Object.assign(new Error('stand-in process failed'), { code, cmd: args[0] }), stdout, stderr);
  return new ChildProcess();
};

/** A fetch call's address and form body, as strings. */
const callOf = (input: string | URL | Request, init?: RequestInit): { readonly url: string; readonly body: string } => ({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, body: typeof init?.body === 'string' ? init.body : '' });

/** OpenAI, faked: `answer` says what each address answers a form with; every call is kept, by address and form. */
export const fakeOpenai = (answer: (url: string, form: URLSearchParams) => Response): { readonly fetchFn: typeof fetch; readonly calls: (readonly [string, URLSearchParams])[] } => {
  const calls: (readonly [string, URLSearchParams])[] = [];
  const fetchFn: typeof fetch = (input, init) => {
    const call = callOf(input, init);
    const form = new URLSearchParams(call.body);
    calls.push([call.url, form]);
    return Promise.resolve(answer(call.url, form));
  };
  return { fetchFn, calls };
};

const AN_HOUR_MS = 3_600_000;

/** S206, word for word: what Codex said the evening the owner's ChatGPT connection hit its sharing limit (2026-10-17). */
export const SPENT_PLAN = 'stream disconnected before completion: The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try again after their usage limit resets or use an API key instead.';
/** The plan those words are about. */
export const SPENT_SPEC: KeySpec = specOf('openai');

/** That plan's limit heard, and every plan answering again — a plan's limit is the daemon's, so a test leaves none. */
export const planOut = (resetsAt: number | null = null): void => {
  planHeard({ adapter: SPENT_SPEC.plan.adapter, status: 'rejected', utilization: null, resetsAt, window: USAGE_LIMIT });
};
export const plansBack = (): void => {
  for (const k of KEYS) planHeard({ adapter: k.plan.adapter, status: 'allowed', utilization: null, resetsAt: null, window: USAGE_LIMIT });
};

/** A sign-in's record as the daemon keeps it, an hour left on its token. */
export const planRecord = (over: Partial<PlanRecord> = {}): PlanRecord => ({ email: 'you@example.com', subject: 'sub', client_id: 'oaiapp_x', ext_agent_host_id: 'urn:uuid:h', id_token: 'id.tok.en', access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + AN_HOUR_MS, scopes: [PLAN_SCOPE], saved_at: '2026-10-09T00:00:00Z', ...over });

/** The store's doors, as a map: sealed or not is the store's own business (`memory/store-secrets.ts`). */
export const doorsMap = (kept: Readonly<Record<string, string>> = {}): { readonly doorOf: (n: string) => string | null; readonly hasDoor: (n: string) => boolean; readonly cutLater: () => ReturnType<typeof ok<void>>; readonly keepDoor: (n: string, t: string, at: number) => ReturnType<typeof ok<void>>; readonly forgetDoor: (n: string) => ReturnType<typeof ok<boolean>>; readonly left: Map<string, string> } => {
  const left = new Map(Object.entries(kept));
  return {
    left,
    doorOf: (n) => left.get(n) ?? null,
    hasDoor: (n) => left.has(n),
    cutLater: () => ok(undefined),
    keepDoor: (n, t) => {
      left.set(n, t);
      return ok(undefined);
    },
    forgetDoor: (n) => ok(left.delete(n)),
  };
};
