import { afterEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { keyPaste } from './key-paste.js';
import { KEYS, specOf } from './keys.js';

const FULL_KEY = 'sk-ant-api03-' + 'aB_9-'.repeat(20) + 'AA';
const PERSONAL_KEY = 'sk-ant-usr-' + 'synthetic_personal-key-'.repeat(5);
const OPENAI_KEY = 'sk-proj-' + 'xY_7-'.repeat(20);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a full API key copied into the card', () => {
  it('sends a synthetic personal key through the installed SDK as the request’s only credential', async () => {
    // The client is made as the providers make it, on the key alone (`anthropic.ts`, `discover.ts`): a sign-in token
    // in the environment is not Briefy's to send beside the key or in its place.
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'synthetic-sign-in-token');
    const sent: Headers[] = [];
    const client = new Anthropic({ apiKey: PERSONAL_KEY, baseURL: 'https://api.example.test', fetch: (_url, init) => {
      sent.push(new Headers(init?.headers));
      return Promise.resolve(new Response(JSON.stringify({ data: [], has_more: false, first_id: null, last_id: null }), { headers: { 'content-type': 'application/json' } }));
    } });
    await client.models.list();
    expect(sent).toHaveLength(1);
    // The pinned SDK sends an API key whole as `Authorization: Bearer` (1.8.0 `client.js` apiKeyAuth, read 2026-11-16),
    // where 0.x sent it as `x-api-key`: one header, the key itself. A release that moves the key to another header, or
    // sends the environment's token, turns this red for a person to read before it ships.
    expect(sent[0]?.get('authorization')).toBe(`Bearer ${PERSONAL_KEY}`);
    expect(sent[0]?.has('x-api-key')).toBe(false);
  });

  it.each([
    PERSONAL_KEY,
    `“${PERSONAL_KEY}”`,
    `export ANTHROPIC_API_KEY="${PERSONAL_KEY}"`,
    `${PERSONAL_KEY.slice(0, 40)}\r\n${PERSONAL_KEY.slice(40)}`,
  ])('accepts the personal API-key format without changing characters (case %#)', (pasted) => {
    expect(keyPaste(specOf('anthropic'), pasted)).toEqual({ ok: true, value: PERSONAL_KEY });
    expect(keyPaste(specOf('openai'), pasted).ok).toBe(false);
  });

  it.each(KEYS)('normalizes copy formatting for $name without changing key characters', (spec) => {
    const key = spec.vendor === 'anthropic' ? FULL_KEY : OPENAI_KEY;
    const forms = [
      key,
      ` \t${key}\r\n`,
      `"${key}"`,
      `'${key}'`,
      `\`${key}\``,
      `“${key}”`,
      `‘${key}’`,
      `${spec.env}=${key}`,
      `export ${spec.env} = "${key}"`,
      `export ${spec.env}='${key}'`,
      `${key.slice(0, 40)}\r\n ${key.slice(40)}`,
      `\ufeff${key.slice(0, 30)}\u200b${key.slice(30)}\u2060`,
    ];
    for (const pasted of forms) expect(keyPaste(spec, pasted)).toEqual({ ok: true, value: key });
  });

  it.each([
    '',
    'not a key',
    `Here is my key: ${FULL_KEY}`,
    `"${FULL_KEY}'`,
    `${FULL_KEY}\n${FULL_KEY}`,
    `export OPENAI_API_KEY="${FULL_KEY}"`,
    OPENAI_KEY,
    'sk-ant-oat01-' + 'fake-subscription-token'.repeat(4),
    'x'.repeat(4097),
  ])('refuses unsupported or ambiguous input without echoing the paste (case %#)', (pasted) => {
    const result = keyPaste(specOf('anthropic'), pasted);
    expect(result.ok).toBe(false);
    if (!result.ok && pasted !== '') expect(result.error).not.toContain(pasted);
  });

  it('explains that subscription sign-in belongs to the vendor CLI', () => {
    const result = keyPaste(specOf('anthropic'), 'sk-ant-oat01-' + 'fake-subscription-token'.repeat(4));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('subscription tokens belong in');
  });

  it('rejects the other vendor’s credentials even when its general key shape would match', () => {
    expect(keyPaste(specOf('openai'), FULL_KEY).ok).toBe(false);
    expect(keyPaste(specOf('openai'), 'sk-ant-oat01-' + 'fake-subscription-token'.repeat(4)).ok).toBe(false);
    expect(keyPaste(specOf('anthropic'), OPENAI_KEY).ok).toBe(false);
  });

  it.each(KEYS)('preserves a short key-like body fragment across copied wraps for $name', (spec) => {
    const key = spec.vendor === 'anthropic' ? FULL_KEY : OPENAI_KEY;
    expect(keyPaste(spec, `${key}\nsk-tail`)).toEqual({ ok: true, value: `${key}sk-tail` });
    expect(keyPaste(spec, `${key}\n  sk-tail\n  _End`)).toEqual({ ok: true, value: `${key}sk-tail_End` });
  });

  it.each(KEYS)('refuses two complete keys, including wrapped or mixed-vendor keys, for $name', (spec) => {
    for (const pasted of [
      `${FULL_KEY}\n${OPENAI_KEY}`,
      `${FULL_KEY.slice(0, 40)}\n${FULL_KEY.slice(40)}\n${FULL_KEY}`,
      `${OPENAI_KEY}\t${OPENAI_KEY}`,
      `${PERSONAL_KEY}\n${PERSONAL_KEY}`,
      `${PERSONAL_KEY}\n${FULL_KEY}`,
    ]) {
      const result = keyPaste(spec, pasted);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('multiple keys pasted');
    }
  });
});
