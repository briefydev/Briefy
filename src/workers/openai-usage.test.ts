// Your plan's usage spent, heard in the vendor's own answer as the forwarder carries it (task row 126): the code the vendor
// names for it, in a single call's answer or a stream's failure, cut anywhere between chunks — and, after it, an answer
// that went well. Stand-ins only: no vendor is called.
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { maskedRoom, portOf } from './mask-fixture.js';
import { usageReader } from './openai-usage.js';
import { onHost } from './jail-fixture.js';

const CODE = 'subscription_sharing_usage_limit_exceeded';
const SPENT_BODY = JSON.stringify({ error: { message: 'Usage limit reached.', type: 'usage_limit', code: CODE } });
const FAILED_STREAM = `event: response.created\ndata: {"type":"response.created"}\n\nevent: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"${CODE}"}}}\n\n`;

/** One answer read whole, cut into `pieces` chunks: what the reader said of it, and what it told. */
const read = (reader: ReturnType<typeof usageReader>, statusCode: number, body: string, pieces = 1): string | null => {
  const hearing = reader({ statusCode, headers: {} });
  const bytes = Buffer.from(body);
  const size = Math.ceil(bytes.length / pieces);
  for (let at = 0; at < bytes.length; at += size) hearing?.chunk(bytes.subarray(at, at + size));
  return hearing?.end() ?? null;
};

/** A reader, and what it told. */
const listening = (): { readonly told: string[]; readonly reader: ReturnType<typeof usageReader> } => {
  const told: string[] = [];
  return { told, reader: usageReader((s) => told.push(s)) };
};

describe('the plan’s usage, read in each answer', () => {
  it('is spent where the vendor’s code says so — a single call’s answer, or a stream’s failure cut anywhere', () => {
    for (const [status, body] of [[429, SPENT_BODY], [200, FAILED_STREAM]] as const) {
      for (const pieces of [1, 7, FAILED_STREAM.length]) {
        const told: string[] = [];
        expect(read(usageReader((s) => told.push(s)), status, body, pieces)).toBe('usage limit reached');
        expect(told).toEqual(['rejected']);
      }
    }
  });

  it('is answered again at the first call that goes well after it, and said once', () => {
    const { told, reader } = listening();
    read(reader, 200, 'data: {"type":"response.completed"}\n\n');
    read(reader, 429, SPENT_BODY);
    read(reader, 500, 'stand-in');
    read(reader, 200, 'data: {"type":"response.completed"}\n\n');
    read(reader, 200, 'data: {"type":"response.completed"}\n\n');
    expect(told).toEqual(['rejected', 'allowed']);
  });

  it('is never another throttle or error', () => {
    const { told, reader } = listening();
    expect(read(reader, 429, '{"error":{"code":"rate_limit_exceeded"}}')).toBeNull();
    expect(read(reader, 503, '{"error":{"code":"subscription_sharing_usage_unavailable"}}')).toBeNull();
    expect(told).toEqual([]);
  });
});

describe('the forwarder', () => {
  onHost('hears it in the answer it carries, and carries the answer untouched', async () => {
    const port = await portOf(createServer((req, res) => {
      req.resume();
      req.on('end', () => res.writeHead(429, { 'content-type': 'application/json' }).end(SPENT_BODY));
    }));
    const told: string[] = [];
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port, secure: false }, carriers: ['authorization'], paths: { allow: ['/v1/responses'] }, quota: 'openai', usage: (s) => told.push(s) }, 'the-real-token');
    const res = await fetch(`${m.url}/v1/responses`, { method: 'POST', headers: { authorization: `Bearer ${m.placeholder}` }, body: '{}' });
    expect([res.status, await res.text()]).toEqual([429, SPENT_BODY]);
    expect(told).toEqual(['rejected']);
  });
});
