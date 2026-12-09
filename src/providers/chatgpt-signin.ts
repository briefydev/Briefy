// **Sign in with ChatGPT, for Briefy** (task row 106, 2026-10-09): OpenAI's own flow for "open-source and locally hosted
// apps" that use a person's ChatGPT plan (developers.openai.com/siwc/token-sharing-open-source). Briefy read Codex's
// `auth.json`, copied it into every room and met it at a door of its own with a certificate of its own; OpenAI's pages
// say "treat `~/.codex/auth.json` like a password … Don't … share it" and "Your app should read its own token file and
// supply the access token to the child process". So Briefy asks for a token of its own, once, in your browser — OpenAI
// shows what Briefy may do and you consent — and keeps it sealed like every other key it holds (`chatgpt-plan.ts`).
//
// The steps are OpenAI's, in its words (…/token-sharing-open-source/sign-in, read 2026-10-09): a stable host id chosen
// before the first sign-in; `client_id=dynamic_agent_client` with `agent_name_hint` for the first registration, the
// issued `client_id` after; a loopback callback on 127.0.0.1 at `/auth/callback`; fresh state, nonce and PKCE each try;
// the code exchanged with the issued client id, no secret; the ID token's signature checked against OpenAI's published
// keys, its issuer, audience, expiry and nonce; and the plan scope `chatgpt.tokens.use.direct` required before any use.
// The endpoints were read from https://auth.openai.com/.well-known/openid-configuration that day.
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { z } from 'zod';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { listenLocal } from '../workers/env.js';

export const OPENAI_AUTH = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
} as const;

/** The plan's own API: where its token may be used, and the resource it is asked for. */
export const PLAN_RESOURCE = 'https://api.openai.com/v1';
/** The scope that is the plan itself: "A valid ID token alone does not authorize ChatGPT plan usage". */
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const DYNAMIC = 'dynamic_agent_client';
/** "Your app's actual name … used consistently across installations"; the codex app-server's `clientInfo.name` matches. */
/** The name OpenAI is told, at sign-in and by Codex's app-server alike: OpenAI says the two "should match" (task row 125). */
export const AGENT_NAME = 'Briefy';

/** Where you see and limit what Briefy spends of your plan (developers.openai.com/siwc/ui-ux-guidelines: "Include a **Manage
 *  usage** link to ChatGPT usage settings"). */
export const MANAGE_USAGE = 'https://chatgpt.com/settings/usage';
const CALLBACK = '/auth/callback';
/** A person has this long to finish in the browser. */
const WAIT_MS = 600_000;
const MS_PER_S = 1000;

/** What Briefy keeps of one sign-in: OpenAI's credential record, as its page lays it out, the expiry made a time. */
export const planRecord = z.object({
  email: z.string(),
  subject: z.string(),
  client_id: z.string(),
  ext_agent_host_id: z.string(),
  id_token: z.string(),
  access_token: z.string(),
  refresh_token: z.string(),
  expires_at: z.number(),
  scopes: z.array(z.string()),
  saved_at: z.string(),
  /** OpenAI refused its renewal (task row 125): kept, so nothing falls to your key unasked, until you sign in again or out. */
  lapsed: z.boolean().optional(),
});
export type PlanRecord = z.infer<typeof planRecord>;

/** What a sign-in starts from: this host's id, and — signing in again — the account's issued client and its hints. */
export type PlanHost = { readonly hostId: string; readonly clientId?: string; readonly idTokenHint?: string; readonly loginHint?: string };

const hostShape = z.object({ hostId: z.string().min(1), clientId: z.string().optional(), idTokenHint: z.string().optional(), loginHint: z.string().optional() });

/** A host as the daemon hands it over the socket, read in its shape — or null. */
export const planHostOf = (value: unknown): PlanHost | null => {
  const read = hostShape.safeParse(value);
  if (!read.success) return null;
  const { hostId, clientId, idTokenHint, loginHint } = read.data;
  return { hostId, ...(clientId === undefined ? {} : { clientId }), ...(idTokenHint === undefined ? {} : { idTokenHint }), ...(loginHint === undefined ? {} : { loginHint }) };
};

const base64url = (b: Buffer): string => b.toString('base64url');
/** A random value's size: 256 bits, for each state, nonce and PKCE verifier. */
const RANDOM_BYTES = 32;
const fresh = (): string => base64url(randomBytes(RANDOM_BYTES));

/** A PKCE pair: the verifier kept, its S256 challenge sent. */
export const pkce = (): { readonly verifier: string; readonly challenge: string } => {
  const verifier = fresh();
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
};

/** The authorize URL, every value URL-encoded, the first registration's two words only on a first sign-in. */
export const authorizeUrl = (o: { readonly host: PlanHost; readonly redirect: string; readonly state: string; readonly nonce: string; readonly challenge: string }): string => {
  const first = o.host.clientId === undefined;
  const q = new URLSearchParams({
    client_id: o.host.clientId ?? DYNAMIC,
    ...(first ? { agent_name_hint: AGENT_NAME } : {}),
    ext_agent_host_id: o.host.hostId,
    ...(first || o.host.idTokenHint === undefined ? {} : { id_token_hint: o.host.idTokenHint }),
    ...(first || o.host.loginHint === undefined ? {} : { login_hint: o.host.loginHint }),
    response_type: 'code',
    redirect_uri: o.redirect,
    scope: SCOPES,
    resource: PLAN_RESOURCE,
    state: o.state,
    nonce: o.nonce,
    code_challenge_method: 'S256',
    code_challenge: o.challenge,
  });
  return `${OPENAI_AUTH.authorize}?${q.toString()}`;
};

const tokenAnswer = z.object({ access_token: z.string(), refresh_token: z.string(), id_token: z.string().optional(), expires_in: z.number(), scope: z.string().optional() });
export type TokenAnswer = z.infer<typeof tokenAnswer>;
/** OpenAI's own words where it says no: `{ error }`. */
const refusal = z.object({ error: z.unknown() });

/** One form POST to OpenAI's token endpoint, read as its token answer — or its own words where it said no. */
export const tokenCall = async (form: Readonly<Record<string, string>>, fetchFn: typeof fetch = fetch): Promise<Result<TokenAnswer, string>> => {
  const res = await tryCatch(() => fetchFn(OPENAI_AUTH.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }));
  if (!res.ok) return err(`OpenAI could not be reached: ${res.error.message}`);
  const body: Result<unknown, Error> = await tryCatch(() => res.value.json());
  const answer = body.ok ? tokenAnswer.safeParse(body.value) : null;
  if (res.value.ok && answer?.success === true) return ok(answer.data);
  const said = body.ok ? refusal.safeParse(body.value) : null;
  return err(said?.success === true ? String(said.data.error) : `HTTP ${String(res.value.status)}`);
};

const idClaims = z.object({ iss: z.string(), aud: z.union([z.string(), z.array(z.string())]), exp: z.number(), nonce: z.string().optional(), sub: z.string(), email: z.string().optional() });
type IdClaims = z.infer<typeof idClaims>;
const idHeader = z.object({ alg: z.string(), kid: z.string().optional() });
const jwk = z.looseObject({ kid: z.string().optional(), kty: z.string() });
const jwks = z.object({ keys: z.array(jwk) });

const jsonOf = (part: string): Result<unknown, Error> => attempt((): unknown => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));

/** A JWT's three parts read: its header, its claims, and what its signature covers — or why it does not read. */
const readJwt = (token: string): Result<{ readonly kid: string | undefined; readonly claims: IdClaims; readonly signed: Buffer; readonly sig: Buffer }, string> => {
  const [head = '', body = '', sig] = token.split('.');
  if (sig === undefined) return err('the ID token is not a JWT');
  const header = parsedPart(head, idHeader);
  const claims = parsedPart(body, idClaims);
  if (header === null || claims === null) return err('the ID token does not read');
  if (header.alg !== 'RS256') return err(`the ID token is signed ${header.alg}, not RS256`);
  return ok({ kid: header.kid, claims, signed: Buffer.from(`${head}.${body}`), sig: Buffer.from(sig, 'base64url') });
};

/** One part of a JWT, read in its shape, or null. */
const parsedPart = <T>(part: string, shape: z.ZodType<T>): T | null => {
  const json = jsonOf(part);
  const read = json.ok ? shape.safeParse(json.value) : null;
  return read?.success === true ? read.data : null;
};

/** Whether OpenAI's published key named by `kid` signed it. */
const signedByOpenAi = async (t: { readonly kid: string | undefined; readonly signed: Buffer; readonly sig: Buffer }, fetchFn: typeof fetch): Promise<Result<true, string>> => {
  const keys = await tryCatch(async () => jwks.parse(await (await fetchFn(OPENAI_AUTH.jwks)).json()));
  if (!keys.ok) return err(`OpenAI's keys could not be read: ${keys.error.message}`);
  const key = keys.value.keys.find((k) => k.kid === t.kid) ?? (keys.value.keys.length === 1 ? keys.value.keys[0] : undefined);
  if (key === undefined) return err('no OpenAI key signs this ID token');
  const verified = attempt(() => verify('RSA-SHA256', t.signed, createPublicKey({ key, format: 'jwk' }), t.sig));
  return verified.ok && verified.value ? ok(true) : err("the ID token's signature is not OpenAI's");
};

/** Why its claims are not this attempt's, or null where they are. */
const claimsRefused = (c: IdClaims, o: { readonly clientId: string; readonly nonce: string; readonly now: number }): string | null => {
  if (c.iss !== OPENAI_AUTH.issuer) return `the ID token was issued by ${c.iss}`;
  if (!(Array.isArray(c.aud) ? c.aud : [c.aud]).includes(o.clientId)) return 'the ID token was not issued to this client';
  if (c.exp * MS_PER_S <= o.now) return 'the ID token has expired';
  return c.nonce === o.nonce ? null : "the ID token's nonce is not this attempt's";
};

/** **The ID token checked as OpenAI says** — "Verify its signature against OpenAI's published JWKS. Check the issuer,
 *  audience against the issued client ID, expiration, and the nonce saved for this attempt" — its claims, or why not. */
export const checkedIdToken = async (token: string, o: { readonly clientId: string; readonly nonce: string; readonly now?: number }, fetchFn: typeof fetch = fetch): Promise<Result<IdClaims, string>> => {
  const t = readJwt(token);
  if (!t.ok) return t;
  const signed = await signedByOpenAi(t.value, fetchFn);
  if (!signed.ok) return signed;
  const refused = claimsRefused(t.value.claims, { clientId: o.clientId, nonce: o.nonce, now: o.now ?? Date.now() });
  return refused === null ? ok(t.value.claims) : err(refused);
};

const page = (words: string): string => `<!doctype html><meta charset="utf-8"><title>Briefy</title><body style="font-family:system-ui;margin:3em">${words}</body>`;
/** What the browser is shown **once the sign-in has ended**, never before: the page that says Briefy has the plan was
 *  sent the moment the browser came back, and stood there while OpenAI turned the code down (seen live, 2026-11-29). */
const PAGE_DONE = page('Briefy has your ChatGPT plan now. You can close this tab.');
const PAGE_NOT = page('Briefy was not signed in. It says why where you started the sign-in. You can close this tab.');
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_NOT_FOUND = 404;

/** The browser back on the loopback: what it brought — null where it never came — and its answer, **held** until
 *  Briefy knows how the sign-in ended: a page that says so, or the way on to OpenAI's page for one more try. */
type Back = { readonly q: URLSearchParams | null; readonly answer: (to: { readonly page: string } | { readonly go: string }) => void };

/** The loopback's door: each call waits for the browser's next request on the callback path, or `waitMs`. Any other
 *  path, and a request nobody waits for, is not found. */
const backs = (server: Server): ((waitMs: number) => Promise<Back>) => {
  let waiting: ((back: Back) => void) | null = null;
  server.on('request', (req, res) => {
    // A request line that does not read as a URL is not found either: thrown here, it took the whole command down.
    const read = attempt(() => new URL(req.url ?? '/', 'http://127.0.0.1'));
    const take = waiting;
    if (!read.ok || read.value.pathname !== CALLBACK || take === null) {
      res.writeHead(HTTP_NOT_FOUND).end();
      return;
    }
    waiting = null;
    // The last page closes its connection: the command that ran the sign-in ends with it, not seconds after.
    take({ q: read.value.searchParams, answer: (to) => { if ('go' in to) res.writeHead(HTTP_FOUND, { location: to.go }).end(); else res.writeHead(HTTP_OK, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }).end(to.page); } });
  });
  return (waitMs) =>
    new Promise((resolve) => {
      const clock = setTimeout(() => { waiting = null; resolve({ q: null, answer: () => undefined }); }, waitMs);
      clock.unref();
      waiting = (back) => { clearTimeout(clock); resolve(back); };
    });
};

/** What the browser brought back, checked: this attempt's, consented, with a code and the client it is for. */
const DECLINED = 'you declined — Briefy has no ChatGPT plan, nothing kept';
/** Why the browser's answer is not one to use: none in time, another attempt's, or a refusal. Null where it is this one's. */
const answerRefused = (q: URLSearchParams | null, state: string): string | null => {
  if (q === null) return 'no answer from the browser in time — nothing kept';
  if (q.get('state') !== state) return 'the answer was not for this sign-in — nothing kept';
  if (!q.has('error')) return null;
  return q.get('error') === 'access_denied' ? DECLINED : `OpenAI said ${q.get('error') ?? ''}`;
};

const codeIn = (q: URLSearchParams | null, o: { readonly state: string; readonly host: PlanHost }): Result<{ readonly code: string; readonly issued: string }, string> => {
  const refused = answerRefused(q, o.state);
  if (refused !== null || q === null) return err(refused ?? 'no answer from the browser in time — nothing kept');
  const sent = q.get('client_id');
  if (o.host.clientId !== undefined && sent !== null && sent !== o.host.clientId) return err('OpenAI answered for another client — nothing kept');
  const code = q.get('code');
  const issued = o.host.clientId ?? sent;
  return code === null || issued === null ? err('OpenAI sent no code or client — the registration is not complete') : ok({ code, issued });
};

/** How a code not exchanged is said, and — in OpenAI's own word — the one refusal that is asked for once more
 *  (`signInWithChatGpt`): one place for both, so the words cannot part from the check. */
const NOT_EXCHANGED = 'the code was not exchanged: ';
const GRANT_REFUSED = `${NOT_EXCHANGED}invalid_grant`;

/** The code exchanged and what came back checked — the plan scope, the ID token — into the record to keep. */
const exchanged = async (a: { readonly code: string; readonly issued: string; readonly verifier: string; readonly redirect: string; readonly nonce: string; readonly host: PlanHost }, fetchFn: typeof fetch): Promise<Result<PlanRecord, string>> => {
  const tokens = await tokenCall({ grant_type: 'authorization_code', client_id: a.issued, code: a.code, code_verifier: a.verifier, redirect_uri: a.redirect, resource: PLAN_RESOURCE }, fetchFn);
  if (!tokens.ok) return err(`${NOT_EXCHANGED}${tokens.error}`);
  const scopes = (tokens.value.scope ?? '').split(/\s+/u).filter((s) => s !== '');
  if (!scopes.includes(PLAN_SCOPE)) return err('your ChatGPT plan was not granted to Briefy — nothing kept');
  const id = tokens.value.id_token;
  if (id === undefined) return err('OpenAI sent no ID token — nothing kept');
  const claims = await checkedIdToken(id, { clientId: a.issued, nonce: a.nonce }, fetchFn);
  if (!claims.ok) return err(`${claims.error} — nothing kept`);
  return ok({ email: claims.value.email ?? '', subject: claims.value.sub, client_id: a.issued, ext_agent_host_id: a.host.hostId, id_token: id, access_token: tokens.value.access_token, refresh_token: tokens.value.refresh_token, expires_at: Date.now() + tokens.value.expires_in * MS_PER_S, scopes, saved_at: new Date().toISOString() });
};


/** Why a sign-in asked twice still kept nothing. OpenAI's page is where the reason is said: with a plan apps may not
 *  use, the first page lets you continue, the code is then turned down with that one word, and only the second page
 *  says "A required permission is unavailable" (seen live on a Free plan, 2026-11-29). */
const refusedTwice = (why: string): string =>
  // Asked again, "declined" is not yours to have done: on that page OpenAI's own Continue is greyed out, and Cancel is the one way on.
  `OpenAI turned the sign-in’s code down (invalid_grant); asked once more, as its page for apps says to: ${why === DECLINED ? 'the sign-in was ended on OpenAI’s page — nothing kept' : why}. Where that page said a permission is unavailable, this ChatGPT account’s plan is not one an app may use`;

/** A sign-in that ended well is one whose record is kept: issued by OpenAI and then not kept is not signed in. */
const keptToo = async (record: Result<PlanRecord, string>, keep: ((record: PlanRecord) => Promise<Result<unknown, string>>) | undefined): Promise<Result<PlanRecord, string>> => {
  if (!record.ok || keep === undefined) return record;
  const kept = await tryCatch(() => keep(record.value));
  if (kept.ok && kept.value.ok) return record;
  return err(`signed in, but the daemon did not keep it: ${kept.ok ? (kept.value.ok ? '' : kept.value.error) : kept.error.message}`);
};

/** **One sign-in, start to end**: the browser opened on OpenAI's page, its answer taken on this machine's loopback, the
 *  code exchanged, the ID token and the plan scope checked — the record to keep, or why there is none.
 *
 *  **A code turned down is asked for once more**, as OpenAI says: "If code exchange returns `invalid_grant`, discard
 *  that code and start a fresh authorization with the issued client ID retained for this attempt". The browser is sent
 *  on from the loopback to that fresh authorization — new state, nonce and PKCE, the same callback — and what its page
 *  then says is the reason, where one word from the token endpoint was none. Once, never a loop. */
export const signInWithChatGpt = async (o: { readonly host: PlanHost; readonly open: (url: string) => void; readonly say: (line: string) => void; /** The record kept, where it is kept elsewhere — the daemon's store: the browser is told Briefy has the plan only once this says so. */ readonly keep?: (record: PlanRecord) => Promise<Result<unknown, string>>; readonly fetchFn?: typeof fetch; readonly waitMs?: number }): Promise<Result<PlanRecord, string>> => {
  const server = createServer();
  const port = await listenLocal(server);
  if (port === 0) return err('no port on 127.0.0.1 for the browser to come back to');
  const redirect = `http://127.0.0.1:${String(port)}${CALLBACK}`;
  const next = backs(server);
  /** One authorization: the browser led to its page, its way back, and the code it brought exchanged. */
  const tried = async (host: PlanHost, lead: (url: string) => void): Promise<{ readonly back: Back; readonly issued: string | null; readonly record: Result<PlanRecord, string> }> => {
    const state = fresh();
    const nonce = fresh();
    const { verifier, challenge } = pkce();
    const coming = next(o.waitMs ?? WAIT_MS);
    lead(authorizeUrl({ host, redirect, state, nonce, challenge }));
    const back = await coming;
    const code = codeIn(back.q, { state, host });
    if (!code.ok) return { back, issued: null, record: code };
    return { back, issued: code.value.issued, record: await exchanged({ ...code.value, verifier, redirect, nonce, host }, o.fetchFn ?? fetch) };
  };
  const first = await tried(o.host, (url) => {
    o.say(`Continue with ChatGPT in your browser — if it did not open: ${url}`);
    o.open(url);
  });
  const issued = !first.record.ok && first.record.error === GRANT_REFUSED ? first.issued : null;
  const last = issued === null ? first : await tried({ ...o.host, clientId: issued }, (url) => {
    o.say('OpenAI turned that answer down — asking once more in the same tab; if it cannot go on, its page says why');
    first.back.answer({ go: url });
  });
  const ended = await keptToo(issued !== null && !last.record.ok ? err(refusedTwice(last.record.error)) : last.record, o.keep);
  last.back.answer({ page: ended.ok ? PAGE_DONE : PAGE_NOT });
  server.close();
  return ended;
};
