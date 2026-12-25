// **Codex on a token Briefy holds** (task row 106, 2026-10-09): Briefy's own Sign in with ChatGPT token
// (`providers/chatgpt-plan.ts`) or your `OPENAI_API_KEY`, never Codex's `auth.json`. Every Codex Briefy starts — the chat's
// app-server, a worker, a room's terminal — is configured the way OpenAI's page for app-server shows (developers.openai
// .com/siwc/token-sharing-open-source/codex-app-server, read that day): a `responses` provider whose key comes from an
// environment variable, `requires_openai_auth = false`, no WebSockets. Measured on Codex 0.160 against a stand-in: it asked
// for no sign-in, sent `POST /v1/responses` with `store: false, stream: true`, the variable as its Bearer.
//
// What the variable holds is a placeholder: the provider's base URL is the daemon's forwarder on loopback (`login-mask.ts`,
// the one every masked key already goes through), which puts the real token in and carries the call to api.openai.com.
// So no process Briefy starts ever holds the token, a renewal needs no restart, and nothing reaches ChatGPT's backend —
// OpenAI: "do not point it at ChatGPT's `backend-api` endpoints".
import { isObject } from '../core/schema.js';
import { keyNow, planBack, specOf } from '../providers/keys.js';
import { CHATGPT_PLAN, onPlanOf } from '../providers/logins.js';
import { planHeard, USAGE_LIMIT } from '../providers/plan-limits.js';
import { createLoginMask, staleTokens } from './egress-link.js';
import { SESSION_NAMES } from './jail-prefix.js';
import type { CliNames } from './terminal-env.js';
import type { RealToken } from './login-mask.js';

/** What the forwarder tells a Codex it holds no token for — no OK on your plan, no key (task row 113) — which Codex prints in
 *  its own error line; it read "Unknown error" before. Its room reads it as signed out (`NO_PLAN_SEEN`, `codex-room.ts`). */
const NO_PLAN = `${onPlanOf('Codex', CHATGPT_PLAN)}: it needs your OK once (/chatgpt sign in) or an OpenAI key (/key openai)`;
/** …and where your sign-in lapsed (task row 125): the way back, or the way to your key — never your key unasked. */
const LAPSED = `${onPlanOf('Codex', CHATGPT_PLAN)}: your sign-in lapsed — /chatgpt sign in again, or /chatgpt sign out to use your OpenAI key`;
/** Those words on a room's screen, wherever its lines wrap them. */
export const NO_PLAN_SEEN = /needs\s+your\s+OK\s+once|sign-in\s+lapsed/u;

/** The plan's usage spent, or answered again, as OpenAI said it to any Codex on it (`openai-usage.ts`): said where every
 *  plan's limit is (`providers/plan-limits.ts`), for the quota to pause Codex and the chat to ask what you want (task row 126). */
const usageHeard = (status: 'rejected' | 'allowed'): void => {
  if (status === 'allowed') planBack(specOf('openai'));
  else planHeard({ adapter: specOf('openai').plan.adapter, status, utilization: null, resetsAt: null, window: USAGE_LIMIT });
};

/** The daemon's one forwarder for OpenAI's API: the token in `authorization`, the plan's two paths (…/models-and-inference),
 *  and each answer heard for the plan's usage spent. */
export const openaiMasks = createLoginMask({ upstream: { host: 'api.openai.com', port: 443, secure: true }, carriers: ['authorization'], paths: { allow: ['/v1/responses', '/v1/models'] }, unsigned: () => (lapsedPlan() ? LAPSED : NO_PLAN), quota: 'openai', usage: usageHeard });

/** Where the token comes from, set once at boot (`harness/boot.ts`): Briefy's plan, else your key. Before that, your key. */
let source: RealToken = () => Promise.resolve(yourKey());
/** Your key as the ring has it now (task row 109, `providers/keys.ts`): your shell's, else the one you gave Briefy — none
 *  where you switched it off. Read at each call, so a key you give Briefy reaches every Codex on its next call. */
const yourKey = (): string | null => keyNow('openai');

/** Whether Briefy holds the plan now, asked without opening it (`chatgpt-plan.ts planStatus`); set with the source. */
let holdsPlan = (): boolean => false;
/** Whether the plan Briefy holds lapsed (task row 125). */
let lapsedPlan = (): boolean => false;

/** Your plan where Briefy holds one — you consented to Briefy using it — else your key. Never the key while a plan is held
 *  (task row 125): a renewal refused, or a token not had, fell to your key without a word. OpenAI: "If an app can't use
 *  your plan or credits, it won't automatically switch to another paid option." */
export const useOpenaiToken = (plan: { readonly token: RealToken; readonly held: () => boolean; readonly lapsed: () => boolean; readonly authoritative?: true } | null): void => {
  holdsPlan = plan?.held ?? ((): boolean => false);
  lapsedPlan = plan?.lapsed ?? ((): boolean => false);
  source = async (turnedAway) => (plan?.authoritative === true || plan?.held() === true ? plan.token(turnedAway) : yourKey());
  staleTokens();
};

/** Whether a Codex can run here now: on Briefy's plan, or your key. */
export const openaiPlanState = (): { held: boolean; lapsed: boolean } => ({ held: holdsPlan(), lapsed: lapsedPlan() });

export const hasOpenaiToken = (): boolean => holdsPlan() || yourKey() !== null;

/** Only the billing kind leaves the existing connection lookup; no credential is exposed as telemetry. */
export const codexBilling = (): 'plan' | 'api' | undefined => holdsPlan() ? 'plan' : yourKey() === null ? undefined : 'api';

export const openaiToken: RealToken = (turnedAway) => source(turnedAway);

const PROVIDER = 'briefy_openai';
/** The variable Codex reads its key from: the placeholder, never a token. */
const TOKEN_ENV = 'BRIEFY_OPENAI_TOKEN';
/** Codex takes a login, an address or its home from `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `CODEX_HOME` and
 *  the `OPENAI_IDENTITY_*` of a federated sign-in, in 0.166.0. A terminal's are left out, so a Codex with no token runs
 *  nothing; the certificate its connections are checked against is neither, and stays. */
export const CODEX_NAMES: CliNames = { leftOut: { names: [], prefixes: ['OPENAI_', 'CODEX_'] }, kept: ['CODEX_CA_CERTIFICATE'], sets: [TOKEN_ENV, 'CODEX_HOME', ...SESSION_NAMES] };

/** What a Codex is started with to run on that token: its provider config (for `--config`, or a thread's `config`), the
 *  placeholder in its environment, and what lets the placeholder go. */
export type CodexOnToken = { readonly config: Readonly<Record<string, unknown>>; readonly env: Readonly<Record<string, string>>; readonly forget: () => void };

/** Where the forwarder is not listening: no provider, no placeholder — a Codex with no token, which runs nothing (closed). */
const NO_TOKEN: CodexOnToken = { config: {}, env: {}, forget: () => undefined };

/** Codex pointed at the forwarder for `who` — or, where the forwarder is not listening, at nothing: closed. */
export const codexOnToken = (who: string, own: string | null = null): CodexOnToken => {
  const masked = openaiMasks.mask(own === null ? openaiToken : () => Promise.resolve(own), { who, source: own === null ? 'Briefy’s ChatGPT plan, or your OPENAI_API_KEY' : 'the key you gave it here' });
  if (masked === null) return NO_TOKEN;
  const provider = { name: 'OpenAI', base_url: `${masked.url}/v1`, env_key: TOKEN_ENV, wire_api: 'responses', requires_openai_auth: false, supports_websockets: false };
  return { config: { model_provider: PROVIDER, model_providers: { [PROVIDER]: provider } }, env: { [TOKEN_ENV]: masked.placeholder }, forget: masked.forget };
};

/** The same config as flags, for a Codex started on a command line (the chat's app-server, a room). Its features go
 *  as `--enable`/`--disable`, which take every feature the CLI lists, where `-c` refuses the newer ones. */
export const configFlags = (config: Readonly<Record<string, unknown>>, prefix = ''): readonly string[] =>
  Object.entries(config).flatMap(([key, value]) => {
    const name = prefix === '' ? key : `${prefix}.${key}`;
    if (name === 'features' && isObject(value)) return Object.entries(value).flatMap(([feature, on]) => typeof on === 'boolean' ? [on ? '--enable' : '--disable', feature] : configFlags({ [feature]: on }, name));
    if (isObject(value)) return configFlags(value, name);
    return ['-c', `${name}=${JSON.stringify(value)}`];
  });
