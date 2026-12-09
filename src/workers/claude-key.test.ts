// Claude Code on your key, through the daemon's forwarder (task row 126): your key put in where the CLI's placeholder rides,
// on the model calls alone, and no call that carries a sign-in carried at all. A stand-in answers; no vendor is called.
import { createServer } from 'node:http';
import { describe, expect } from 'vitest';
import { onHost } from './jail-fixture.js';
import { claudeKeyProfile } from './claude-key.js';
import type { Masked } from './login-mask.js';
import { maskedRoom, portOf } from './mask-fixture.js';

const KEY = 'sk-ant-api03-the-real-key-0123456789';

/** A stand-in for the vendor's API: what it was sent, and an answer. */
const standIn = async (): Promise<{ readonly port: number; readonly heard: { readonly path: string; readonly key: string; readonly signIn: boolean }[] }> => {
  const heard: { readonly path: string; readonly key: string; readonly signIn: boolean }[] = [];
  const port = await portOf(createServer((req, res) => {
    heard.push({ path: req.url ?? '', key: String(req.headers['x-api-key'] ?? ''), signIn: req.headers.authorization !== undefined });
    req.resume();
    req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'));
  }));
  return { port, heard };
};

/** The forwarder, as the daemon makes it, pointed at a stand-in: the stand-in, and the masked login a worker would hold. */
const forwarded = async (): Promise<{ readonly vendor: Awaited<ReturnType<typeof standIn>>; readonly m: Masked }> => {
  const vendor = await standIn();
  return { vendor, m: await maskedRoom({ ...claudeKeyProfile(), upstream: { host: '127.0.0.1', port: vendor.port, secure: false } }, KEY) };
};

describe('the forwarder for Claude Code on your key', () => {
  onHost('puts your key in for the model calls, as the CLI makes them', async () => {
    const { vendor, m } = await forwarded();
    const res = await fetch(`${m.url}/v1/messages?beta=true`, { method: 'POST', headers: { 'x-api-key': m.placeholder }, body: '{}' });
    expect(res.status).toBe(200);
    expect(vendor.heard).toEqual([{ path: '/v1/messages?beta=true', key: KEY, signIn: false }]);
  });

  onHost('carries no call with a sign-in on it, nor one for anything but the model', async () => {
    const { vendor, m } = await forwarded();
    const signedIn = await fetch(`${m.url}/v1/messages`, { method: 'POST', headers: { 'x-api-key': m.placeholder, authorization: 'Bearer a-sign-in' }, body: '{}' });
    const elsewhere = await fetch(`${m.url}/v1/organizations/keys`, { headers: { 'x-api-key': m.placeholder } });
    expect([signedIn.status, elsewhere.status]).toEqual([403, 403]);
    expect(vendor.heard).toEqual([]);
  });
});
