// **Briefy's own ChatGPT plan token, kept and renewed by Briefy** (task row 106, 2026-10-09). The token Sign in with
// ChatGPT issues to Briefy (`chatgpt-signin.ts`) is Briefy's to hold — "Your app should read its own token file" — so it
// is sealed in the store like every key you give Briefy (`memory/store-secrets.ts`, AES-256-GCM under this machine's own
// key, mode 0600), never written into a room, a worker or a log. OpenAI's rules for it, read 2026-10-09
// (…/token-sharing-open-source/profiles-and-sessions, …/token-reference): access tokens live an hour and refresh tokens
// thirty days, each refresh hands a new one; "serialize refreshes for the same session so two processes do not race a
// rotating token"; on sign-out revoke the refresh token at the revocation endpoint, then clear the tokens, and keep the
// account's client and this host's id for the next sign-in.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { log } from '../core/log.js';
import { attempt } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { OPENAI_AUTH, PLAN_RESOURCE, PLAN_SCOPE, planRecord, tokenCall, type PlanHost, type PlanRecord } from './chatgpt-signin.js';

type Doors = Pick<Store, 'doorOf' | 'keepDoor' | 'forgetDoor'>;

/** The sealed record of the sign-in, and the host's own: its id, and the account's client, kept across a sign-out. */
const PLAN_DOOR = 'chatgpt-plan';
const HOST_DOOR = 'chatgpt-host';
/** Renewed this long before it lapses, so no call goes out on a token about to. */
const EARLY_MS = 300_000;
const MS_PER_S = 1000;

/** The host's own record: its id, and the account's client and email once one signed in. */
const hostRecord = z.object({ hostId: z.string().min(1), clientId: z.string().optional(), loginHint: z.string().min(1).optional() });

const parsed = (text: string | null): PlanRecord | null => {
  if (text === null) return null;
  const json = attempt((): unknown => JSON.parse(text));
  const record = json.ok ? planRecord.safeParse(json.value) : null;
  return record?.success === true ? record.data : null;
};

/** The sign-in kept, or null. */
export const planOf = (store: Pick<Store, 'doorOf'>): PlanRecord | null => parsed(store.doorOf(PLAN_DOOR));

/** Whether Briefy holds a ChatGPT plan, **without opening it**: what a surface that only says connected asks (settings). */
export const holdsPlan = (store: Pick<Store, 'hasDoor'>): boolean => store.hasDoor(PLAN_DOOR);

/** Whether Briefy holds a ChatGPT plan, and whose — the email alone, never a token. */
export const planStatus = (store: Pick<Store, 'doorOf'>): { readonly signedIn: boolean; readonly email: string } => {
  const plan = planOf(store);
  return { signedIn: plan !== null && plan.lapsed !== true, email: plan?.email ?? '' };
};

/** This host's id, made once and kept ("Choose and persist this host's `ext_agent_host_id` before its first sign-in"), and
 *  — signing in again — the account's issued client and its hints. A UUIDv4 URN, one of OpenAI's three forms. */
export const planHost = (store: Doors): PlanHost => {
  const read = attempt((): unknown => JSON.parse(store.doorOf(HOST_DOOR) ?? 'null'));
  const kept = read.ok ? hostRecord.safeParse(read.value) : null;
  const host = kept?.success === true ? kept.data : { hostId: `urn:uuid:${randomUUID()}` };
  if (kept?.success !== true) store.keepDoor(HOST_DOOR, JSON.stringify(host), Date.now());
  const plan = planOf(store);
  return { hostId: host.hostId, ...(host.clientId === undefined ? {} : { clientId: host.clientId }), ...(host.loginHint === undefined ? {} : { loginHint: host.loginHint }), ...(plan === null ? {} : { idTokenHint: plan.id_token }) };
};

/** A sign-in kept: its record sealed, its client and email remembered for the next. */
export const keepPlan = (store: Doors, record: PlanRecord): void => {
  store.keepDoor(PLAN_DOOR, JSON.stringify(record), Date.now());
  store.keepDoor(HOST_DOOR, JSON.stringify({ hostId: record.ext_agent_host_id, clientId: record.client_id, loginHint: record.email }), Date.now());
};

/** **Signed out as OpenAI asks**: the refresh token revoked first ("An empty HTTP 200 is the revocation success
 *  response"), then the tokens cleared — said when the revocation was not confirmed, as the page says to. */
export const signOutPlan = async (store: Doors, fetchFn: typeof fetch = fetch): Promise<string> => {
  const plan = planOf(store);
  if (plan === null) return 'Briefy holds no ChatGPT plan';
  const revoked = await fetchFn(OPENAI_AUTH.revoke, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: plan.refresh_token, token_type_hint: 'refresh_token', client_id: plan.client_id }).toString() }).then(
    (r) => r.ok,
    () => false,
  );
  store.forgetDoor(PLAN_DOOR);
  return revoked ? `signed out of ChatGPT (${plan.email}) — Briefy's token revoked` : `signed out of ChatGPT (${plan.email}) here — OpenAI did not confirm the revocation; disconnect Briefy in ChatGPT settings to be sure`;
};

/** **The token for the next call**, renewed when it lapses within five minutes or was just turned away — one renewal at a
 *  time, however many calls ask (OpenAI: serialize them). Null where Briefy holds no plan, or OpenAI refused the renewal:
 *  the plan is gone then, said once in the daemon's log, and a sign-in brings it back. */
export const planToken = (store: Doors, fetchFn: typeof fetch = fetch): ((turnedAway?: string) => Promise<string | null>) => {
  let renewing: Promise<string | null> | null = null;
  const renew = async (plan: PlanRecord): Promise<string | null> => {
    const answer = await tokenCall({ grant_type: 'refresh_token', client_id: plan.client_id, refresh_token: plan.refresh_token, resource: PLAN_RESOURCE }, fetchFn);
    if (!answer.ok) {
      log(`chatgpt plan: the renewal was refused (${answer.error}) — sign in again: briefy login chatgpt`);
      // A refresh token OpenAI no longer takes is spent: marked lapsed and never tried again, but kept (task row 125) — gone,
      // every Codex fell to your key without a word, and OpenAI asks to "stop … and ask the user to sign in again".
      if (/invalid_grant|unauthorized|revoked/iu.test(answer.error)) store.keepDoor(PLAN_DOOR, JSON.stringify({ ...plan, lapsed: true }), Date.now());
      return null;
    }
    const scopes = answer.value.scope === undefined ? plan.scopes : answer.value.scope.split(/\s+/u).filter((s) => s !== '');
    if (!scopes.includes(PLAN_SCOPE)) return null;
    keepPlan(store, { ...plan, access_token: answer.value.access_token, refresh_token: answer.value.refresh_token, ...(answer.value.id_token === undefined ? {} : { id_token: answer.value.id_token }), expires_at: Date.now() + answer.value.expires_in * MS_PER_S, scopes, saved_at: new Date().toISOString() });
    return answer.value.access_token;
  };
  return (turnedAway) => {
    const plan = planOf(store);
    if (plan === null || plan.lapsed === true) return Promise.resolve(null);
    if (plan.access_token !== turnedAway && plan.expires_at - Date.now() > EARLY_MS) return Promise.resolve(plan.access_token);
    renewing ??= renew(plan).finally(() => {
      renewing = null;
    });
    return renewing;
  };
};

/** The plan as Codex's token source takes it (`workers/openai-plan.ts useOpenaiToken`): its token, and whether it is held. */
export const planOn = (store: Doors & Pick<Store, 'hasDoor'>): { readonly token: ReturnType<typeof planToken>; readonly held: () => boolean; readonly lapsed: () => boolean } => ({ token: planToken(store), held: () => holdsPlan(store), lapsed: () => planOf(store)?.lapsed === true });
