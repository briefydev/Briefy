// Sign in with ChatGPT for Briefy (task row 106): OpenAI's steps, checked against fakes of OpenAI — no call leaves.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authorizeUrl, checkedIdToken, OPENAI_AUTH, PLAN_SCOPE, pkce, signInWithChatGpt } from './chatgpt-signin.js';
import { fakeOpenai } from './openai-fixture.js';

const ISSUED = 'oaiapp_test_client';
const KID = 'test-key';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
/** An ID token as OpenAI would sign it — by `key`, with these claims. */
const idToken = (claims: Readonly<Record<string, unknown>>, o: { readonly key?: typeof privateKey; readonly alg?: string } = {}): string => {
  const head = b64({ alg: o.alg ?? 'RS256', kid: KID, typ: 'JWT' });
  const body = b64(claims);
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), o.key ?? privateKey).toString('base64url')}`;
};
const NOW = Date.now();
const good = (nonce: string): Record<string, unknown> => ({ iss: OPENAI_AUTH.issuer, aud: ISSUED, exp: Math.floor(NOW / 1000) + 3600, nonce, sub: 'user-sub', email: 'you@example.com' });

/** OpenAI, faked: its keys, and its token endpoint answering `tokens` (the forms it was sent are kept). */
const openai = (tokens: (form: URLSearchParams) => unknown, status = 200): { readonly fetchFn: typeof fetch; readonly forms: () => readonly URLSearchParams[] } => {
  const fake = fakeOpenai((url, form) => {
    if (url === OPENAI_AUTH.jwks) return new Response(JSON.stringify({ keys: [JWK] }));
    return url === OPENAI_AUTH.token ? new Response(JSON.stringify(tokens(form)), { status }) : new Response('not faked', { status: 404 });
  });
  return { fetchFn: fake.fetchFn, forms: () => fake.calls.filter(([url]) => url === OPENAI_AUTH.token).map(([, form]) => form) };
};

describe('the authorize request', () => {
  it('registers Briefy on a first sign-in, with this host’s id, the plan scope and PKCE', () => {
    const q = new URL(authorizeUrl({ host: { hostId: 'urn:uuid:host-1' }, redirect: 'http://127.0.0.1:21455/auth/callback', state: 's', nonce: 'n', challenge: 'c' })).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ client_id: 'dynamic_agent_client', agent_name_hint: 'Briefy', ext_agent_host_id: 'urn:uuid:host-1', response_type: 'code', redirect_uri: 'http://127.0.0.1:21455/auth/callback', resource: 'https://api.openai.com/v1', state: 's', nonce: 'n', code_challenge_method: 'S256', code_challenge: 'c' });
    expect(q.get('scope')?.split(' ')).toEqual(['openid', 'profile', 'email', 'offline_access', 'resource.invoke', PLAN_SCOPE]);
  });

  it('signs in again on the issued client, with its hints and no registration words', () => {
    const q = new URL(authorizeUrl({ host: { hostId: 'urn:uuid:host-1', clientId: ISSUED, idTokenHint: 'old.id.token', loginHint: 'you@example.com' }, redirect: 'http://127.0.0.1:1/auth/callback', state: 's', nonce: 'n', challenge: 'c' })).searchParams;
    expect([q.get('client_id'), q.get('agent_name_hint'), q.get('id_token_hint'), q.get('login_hint')]).toEqual([ISSUED, null, 'old.id.token', 'you@example.com']);
  });

  it('sends the S256 challenge of a fresh verifier each time', () => {
    const a = pkce();
    const b = pkce();
    expect(a.challenge).toBe(createHash('sha256').update(a.verifier).digest('base64url'));
    expect(a.verifier).not.toBe(b.verifier);
  });
});

describe('the ID token, checked as OpenAI says', () => {
  const { fetchFn } = openai(() => ({}));
  it('passes signed by OpenAI’s key, for this client, unexpired, with this attempt’s nonce', async () => {
    const r = await checkedIdToken(idToken(good('n1')), { clientId: ISSUED, nonce: 'n1', now: NOW }, fetchFn);
    expect(r.ok && r.value.sub).toBe('user-sub');
  });

  it.each([
    ['another key’s signature', idToken(good('n1'), { key: other }), "the ID token's signature is not OpenAI's"],
    ['no signature at all', idToken(good('n1'), { alg: 'none' }), 'the ID token is signed none, not RS256'],
    ['another client', idToken({ ...good('n1'), aud: 'someone-else' }), 'the ID token was not issued to this client'],
    ['another issuer', idToken({ ...good('n1'), iss: 'https://evil.example' }), 'the ID token was issued by https://evil.example'],
    ['an old attempt’s nonce', idToken(good('n0')), "the ID token's nonce is not this attempt's"],
    ['an expiry gone by', idToken({ ...good('n1'), exp: Math.floor(NOW / 1000) - 1 }), 'the ID token has expired'],
  ])('refuses %s', async (_what, token, why) => {
    expect(await checkedIdToken(token, { clientId: ISSUED, nonce: 'n1', now: NOW }, fetchFn)).toEqual({ ok: false, error: why });
  });
});

type Sent = (q: URLSearchParams) => Readonly<Record<string, string>>;
/** The browser, faked: it goes to the page and comes back to the loopback with what `answers` say OpenAI sent — the
 *  first for the first page, the next for a page it is sent on to. It follows no redirect by itself: where the loopback
 *  sends it on, the next answer is played here, so no call leaves this machine. `pages` is what it was shown, in order;
 *  `asked` the query of each authorization it was led to. A page past the last answer is one it never comes back from. */
const browser = (...answers: readonly Sent[]) => {
  const pages: string[] = [];
  const asked: URLSearchParams[] = [];
  const go = async (to: string, n: number): Promise<void> => {
    const q = new URL(to).searchParams;
    asked.push(q);
    const sent = answers[n];
    // A page with no answer is one it never comes back from: the tab closed there.
    if (sent === undefined) return;
    const back = new URL(q.get('redirect_uri') ?? '');
    for (const [k, v] of Object.entries(sent(q))) back.searchParams.set(k, v);
    const res = await fetch(back, { redirect: 'manual' });
    const on = res.headers.get('location');
    pages.push(on === null ? (await res.text()).replace(/<[^>]+>/gu, '') : 'sent on');
    if (on !== null) await go(on, n + 1);
  };
  return { pages, asked, open: (url: string): void => { void go(url, 0); } };
};
const DONE = 'BriefyBriefy has your ChatGPT plan now. You can close this tab.';
const NOT = 'BriefyBriefy was not signed in. It says why where you started the sign-in. You can close this tab.';
/** Until the browser has been answered: the sign-in returns once it has written the page. */
const shown = async (b: { readonly pages: readonly string[] }, n: number): Promise<readonly string[]> => {
  for (let i = 0; i < 200 && b.pages.length < n; i += 1) await new Promise((r) => { setTimeout(r, 5); });
  return b.pages;
};

describe('one sign-in, start to end', () => {
  it('keeps what OpenAI issued: the code exchanged on the issued client with the verifier, the ID token checked', async () => {
    let nonce = '';
    let seenAtExchange: readonly string[] | null = null;
    const { fetchFn, forms } = openai(() => { seenAtExchange = [...b.pages]; return { access_token: 'at-1', refresh_token: 'rt-1', id_token: idToken(good(nonce)), expires_in: 3600, scope: `openid email ${PLAN_SCOPE}` }; });
    const said: string[] = [];
    const b = browser((q) => {
      nonce = q.get('nonce') ?? '';
      return { code: 'the-code', state: q.get('state') ?? '', client_id: ISSUED, scope: `openid ${PLAN_SCOPE}` };
    });
    const r = await signInWithChatGpt({
      host: { hostId: 'urn:uuid:host-1' },
      say: (line) => said.push(line),
      fetchFn,
      open: b.open,
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.value).toMatchObject({ email: 'you@example.com', subject: 'user-sub', client_id: ISSUED, ext_agent_host_id: 'urn:uuid:host-1', access_token: 'at-1', refresh_token: 'rt-1' });
    const [form] = forms();
    expect(Object.fromEntries(form ?? [])).toMatchObject({ grant_type: 'authorization_code', client_id: ISSUED, code: 'the-code', resource: 'https://api.openai.com/v1' });
    expect(form?.get('code_verifier')?.length).toBeGreaterThan(40);
    expect(said[0]).toMatch(/^Continue with ChatGPT in your browser/u);
    // The browser is told so only now: one page, and none while the code was still to be exchanged.
    expect([seenAtExchange, await shown(b, 1)]).toEqual([[], [DONE]]);
  });

  it('keeps nothing when you decline, when the answer is not this attempt’s, or when the plan was not granted', async () => {
    const { fetchFn } = openai(() => ({ access_token: 'at', refresh_token: 'rt', id_token: 'x', expires_in: 3600, scope: 'openid email' }));
    const tries = [
      browser((q) => ({ error: 'access_denied', state: q.get('state') ?? '' })),
      browser(() => ({ code: 'c', state: 'not-this-one', client_id: ISSUED })),
      browser((q) => ({ code: 'c', state: q.get('state') ?? '', client_id: ISSUED })),
    ];
    const ended: unknown[] = [];
    for (const b of tries) ended.push(await signInWithChatGpt({ host: { hostId: 'h' }, say: () => undefined, fetchFn, open: b.open }));
    expect(ended).toEqual([
      { ok: false, error: 'you declined — Briefy has no ChatGPT plan, nothing kept' },
      { ok: false, error: 'the answer was not for this sign-in — nothing kept' },
      { ok: false, error: 'your ChatGPT plan was not granted to Briefy — nothing kept' },
    ]);
    // Each of them left the browser on the page that says so: an answer for another sign-in was told it had worked.
    expect(await Promise.all(tries.map((b) => shown(b, 1)))).toEqual([[NOT], [NOT], [NOT]]);
  });

  // Seen live, 2026-11-29, three times in a row on a ChatGPT account whose plan apps may not use: the first page let
  // the sign-in go on, the token endpoint answered `invalid_grant` and nothing else, and Briefy stopped on that word
  // with "Briefy has your ChatGPT plan now" standing in the browser. OpenAI's page for apps: "If code exchange returns
  // invalid_grant, discard that code and start a fresh authorization with the issued client ID retained for this attempt."
  describe('a code OpenAI turns down', () => {
    /** OpenAI's token endpoint turning the first `refusals` codes down, then issuing; the browser answering each page. */
    const turnedDown = async (refusals: number, second: Sent | null, o: { readonly host?: { readonly hostId: string; readonly clientId?: string }; readonly waitMs?: number } = {}) => {
      let nonce = '';
      const calls = { n: 0 };
      const fake = fakeOpenai((url) => {
        if (url === OPENAI_AUTH.jwks) return new Response(JSON.stringify({ keys: [JWK] }));
        calls.n += 1;
        return calls.n <= refusals
          ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
          : new Response(JSON.stringify({ access_token: 'at-2', refresh_token: 'rt-2', id_token: idToken(good(nonce)), expires_in: 3600, scope: `openid ${PLAN_SCOPE}` }));
      });
      const b = browser(
        (q) => ({ code: 'code-1', state: q.get('state') ?? '', client_id: ISSUED }),
        ...(second === null ? [] : [(q: URLSearchParams) => { nonce = q.get('nonce') ?? ''; return second(q); }]),
      );
      const said: string[] = [];
      const r = await signInWithChatGpt({ host: o.host ?? { hostId: 'urn:uuid:host-1' }, say: (line) => said.push(line), fetchFn: fake.fetchFn, open: b.open, ...(o.waitMs === undefined ? {} : { waitMs: o.waitMs }) });
      const forms = fake.calls.filter(([url]) => url === OPENAI_AUTH.token).map(([, form]) => [form.get('client_id'), form.get('code')]);
      return { r, b, said, forms };
    };

    it('is asked for once more on the issued client, in the same tab, and that answer is kept', async () => {
      // On a second authorization OpenAI may leave the client id out: the one retained for this attempt is used.
      const t = await turnedDown(1, (q) => ({ code: 'code-2', state: q.get('state') ?? '' }));
      if (!t.r.ok) throw new Error(t.r.error);
      expect(t.r.value).toMatchObject({ client_id: ISSUED, access_token: 'at-2', refresh_token: 'rt-2' });
      expect(t.forms).toEqual([[ISSUED, 'code-1'], [ISSUED, 'code-2']]);
      const [first, again] = t.b.asked;
      if (first === undefined || again === undefined) throw new Error('the browser was led to two authorizations');
      // The first registers Briefy; the second is a fresh authorization on the issued client, with nothing reused.
      expect(['client_id', 'agent_name_hint'].flatMap((key) => [first.get(key), again.get(key)])).toEqual(['dynamic_agent_client', ISSUED, 'Briefy', null]);
      expect(again.get('redirect_uri')).toBe(first.get('redirect_uri'));
      for (const fresh of ['state', 'nonce', 'code_challenge']) expect(again.get(fresh), fresh).not.toBe(first.get(fresh));
      expect([await shown(t.b, 2), t.said[1]]).toEqual([['sent on', DONE], 'OpenAI turned that answer down — asking once more in the same tab; if it cannot go on, its page says why']);
    });

    it('says what the second page ended on, and that a plan apps may not use ends there', async () => {
      const t = await turnedDown(1, (q) => ({ error: 'access_denied', state: q.get('state') ?? '' }));
      expect(t.r).toEqual({ ok: false, error: 'OpenAI turned the sign-in’s code down (invalid_grant); asked once more, as its page for apps says to: the sign-in was ended on OpenAI’s page — nothing kept. Where that page said a permission is unavailable, this ChatGPT account’s plan is not one an app may use' });
      expect([await shown(t.b, 2), t.forms]).toEqual([['sent on', NOT], [[ISSUED, 'code-1']]]);
    });

    it('is asked for once more on the client a returning host already has, never as a new registration', async () => {
      const t = await turnedDown(1, (q) => ({ code: 'code-2', state: q.get('state') ?? '' }), { host: { hostId: 'urn:uuid:host-1', clientId: ISSUED } });
      expect(t.r.ok).toBe(true);
      expect(t.b.asked.map((q) => [q.get('client_id'), q.get('agent_name_hint')])).toEqual([[ISSUED, null], [ISSUED, null]]);
    });

    it('gives up where the tab is closed on the second page, and says both things', async () => {
      const t = await turnedDown(1, null, { waitMs: 60 });
      expect(t.r).toEqual({ ok: false, error: 'OpenAI turned the sign-in’s code down (invalid_grant); asked once more, as its page for apps says to: no answer from the browser in time — nothing kept. Where that page said a permission is unavailable, this ChatGPT account’s plan is not one an app may use' });
      expect([t.b.asked.length, await shown(t.b, 1)]).toEqual([2, ['sent on']]);
    });

    it('is asked for once more and no more', async () => {
      const t = await turnedDown(2, (q) => ({ code: 'code-2', state: q.get('state') ?? '' }));
      expect(!t.r.ok && t.r.error.startsWith('OpenAI turned the sign-in’s code down (invalid_grant); asked once more, as its page for apps says to: the code was not exchanged: invalid_grant.')).toBe(true);
      expect([t.b.asked.length, t.forms.length, await shown(t.b, 2)]).toEqual([2, 2, ['sent on', NOT]]);
    });
  });

  // The independent read of this change, 2026-11-29: the page that says Briefy has the plan went out before the daemon
  // had kept the record, so a record the daemon did not keep left the same untrue page.
  it('tells the browser it worked only once the record is kept, and that it did not where the keeping failed', async () => {
    let nonce = '';
    const { fetchFn } = openai(() => ({ access_token: 'at', refresh_token: 'rt', id_token: idToken(good(nonce)), expires_in: 3600, scope: `openid ${PLAN_SCOPE}` }));
    const signIn = async (keep: (b: { readonly pages: readonly string[] }) => Promise<{ ok: true; value: null } | { ok: false; error: string }>) => {
      const b = browser((q) => { nonce = q.get('nonce') ?? ''; return { code: 'c', state: q.get('state') ?? '', client_id: ISSUED }; });
      const r = await signInWithChatGpt({ host: { hostId: 'h' }, say: () => undefined, fetchFn, open: b.open, keep: () => keep(b) });
      return { r, pages: await shown(b, 1) };
    };
    let whileKeeping: readonly string[] | null = null;
    const kept = await signIn((b) => { whileKeeping = [...b.pages]; return Promise.resolve({ ok: true, value: null }); });
    expect([kept.r.ok, whileKeeping, kept.pages]).toEqual([true, [], [DONE]]);
    const lost = await signIn(() => Promise.resolve({ ok: false, error: 'the store is closed' }));
    expect([lost.r, lost.pages]).toEqual([{ ok: false, error: 'signed in, but the daemon did not keep it: the store is closed' }, [NOT]]);
    const thrown = await signIn(() => Promise.reject(new Error('the socket closed')));
    expect([thrown.r, thrown.pages]).toEqual([{ ok: false, error: 'signed in, but the daemon did not keep it: the socket closed' }, [NOT]]);
  });

  it('gives up when the browser never comes back', async () => {
    const { fetchFn } = openai(() => ({}));
    expect(await signInWithChatGpt({ host: { hostId: 'h' }, say: () => undefined, fetchFn, open: () => undefined, waitMs: 50 })).toEqual({ ok: false, error: 'no answer from the browser in time — nothing kept' });
  });
});
