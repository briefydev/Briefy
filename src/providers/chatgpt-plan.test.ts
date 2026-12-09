// Briefy's own ChatGPT plan token (task row 106): kept sealed, renewed one at a time, signed out as OpenAI asks.
import { describe, expect, it } from 'vitest';
import { OPENAI_AUTH, PLAN_SCOPE, type PlanRecord } from './chatgpt-signin.js';
import { holdsPlan, keepPlan, planHost, planOf, planStatus, planToken, signOutPlan } from './chatgpt-plan.js';
import { doorsMap, fakeOpenai, planRecord } from './openai-fixture.js';

/** A store holding a plan like `over`, and OpenAI answering every call with `answer`. */
const holding = (over: Partial<PlanRecord>, answer: () => Response): { readonly s: ReturnType<typeof doorsMap> } & ReturnType<typeof fakeOpenai> => {
  const s = doorsMap();
  keepPlan(s, planRecord(over));
  return { s, ...fakeOpenai(answer) };
};
const renewed = (access: string, refresh: string, scope?: string): Response => new Response(JSON.stringify({ access_token: access, refresh_token: refresh, expires_in: 3600, ...(scope === undefined ? {} : { scope }) }));

describe('the plan Briefy holds', () => {
  it('is kept whole, said by its email alone, and asked after without being opened', () => {
    const s = doorsMap();
    expect([holdsPlan(s), planStatus(s)]).toEqual([false, { signedIn: false, email: '' }]);
    keepPlan(s, planRecord());
    expect([holdsPlan(s), planStatus(s), planOf(s)?.access_token]).toEqual([true, { signedIn: true, email: 'you@example.com' }, 'at-1']);
  });

  it('keeps one host id for good, and the account’s client and hints for the next sign-in', () => {
    const s = doorsMap();
    const first = planHost(s);
    expect(first.hostId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/u);
    expect(planHost(s).hostId).toBe(first.hostId);
    keepPlan(s, planRecord({ ext_agent_host_id: first.hostId }));
    expect(planHost(s)).toEqual({ hostId: first.hostId, clientId: 'oaiapp_x', idTokenHint: 'id.tok.en', loginHint: 'you@example.com' });
  });
});

describe('its token for the next call', () => {
  it('is the kept one while it has five minutes left', async () => {
    const { s, fetchFn, calls } = holding({}, () => new Response('{}'));
    expect(await planToken(s, fetchFn)()).toBe('at-1');
    expect(calls).toEqual([]);
  });

  it('is renewed once, however many calls ask, when it lapses soon — and the new chain is kept whole', async () => {
    const { s, fetchFn, calls } = holding({ expires_at: Date.now() + 1000 }, () => renewed('at-2', 'rt-2', `openid ${PLAN_SCOPE}`));
    const token = planToken(s, fetchFn);
    expect(await Promise.all([token(), token(), token()])).toEqual(['at-2', 'at-2', 'at-2']);
    expect(calls.map(([url, form]) => [url, Object.fromEntries(form)])).toEqual([[OPENAI_AUTH.token, { grant_type: 'refresh_token', client_id: 'oaiapp_x', refresh_token: 'rt-1', resource: 'https://api.openai.com/v1' }]]);
    expect([planOf(s)?.access_token, planOf(s)?.refresh_token]).toEqual(['at-2', 'rt-2']);
  });

  it('is renewed when OpenAI just turned it away', async () => {
    const { s, fetchFn } = holding({}, () => renewed('at-3', 'rt-3'));
    expect(await planToken(s, fetchFn)('at-1')).toBe('at-3');
  });

  // Row 125: forgotten, every Codex fell to your key without a word; kept as lapsed, nothing moves until you say.
  it('is gone when OpenAI refuses the renewal for good — the plan kept as lapsed, never tried again, until you sign in or out', async () => {
    const { s, fetchFn, calls } = holding({ expires_at: 0 }, () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    const token = planToken(s, fetchFn);
    expect(await token()).toBeNull();
    expect([holdsPlan(s), planOf(s)?.lapsed, planStatus(s).signedIn]).toEqual([true, true, false]);
    expect(await token()).toBeNull();
    expect(calls).toHaveLength(1);
    expect(await signOutPlan(s, fetchFn)).toContain('signed out of ChatGPT');
    expect(holdsPlan(s)).toBe(false);
  });
});

describe('signing out', () => {
  it('revokes the refresh token at OpenAI, then clears the tokens and keeps the host', async () => {
    const { s, fetchFn, calls } = holding({}, () => new Response('', { status: 200 }));
    expect(await signOutPlan(s, fetchFn)).toBe("signed out of ChatGPT (you@example.com) — Briefy's token revoked");
    expect(calls.map(([url, form]) => [url, Object.fromEntries(form)])).toEqual([[OPENAI_AUTH.revoke, { token: 'rt-1', token_type_hint: 'refresh_token', client_id: 'oaiapp_x' }]]);
    expect(holdsPlan(s)).toBe(false);
    expect(planHost(s).clientId).toBe('oaiapp_x');
  });

  it('says so when OpenAI did not confirm the revocation', async () => {
    const { s, fetchFn } = holding({}, () => new Response('', { status: 503 }));
    expect(await signOutPlan(s, fetchFn)).toContain('OpenAI did not confirm the revocation');
    expect(holdsPlan(s)).toBe(false);
  });
});
