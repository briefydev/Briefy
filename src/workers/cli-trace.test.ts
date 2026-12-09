// A trace on fakes (keyless rooms, task row 26, P6): a stand-in CLI — Bun, as Amp and OpenCode are — run through the
// trace's two passes. The hosts it names are written down, its calls are met at the door and answered 401, and the
// draft binds its login to the host the fake rode to and to nothing else. Nothing it sends goes anywhere: its hosts
// are `.test` names no resolver knows.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { draftOf, rodeIn, trace } from './cli-trace.js';
import { tempDir } from './fixture.js';

// Both trace passes must reach their own proxies, outside the jail's production-door denies.
await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());

const RUN_MS = 20_000;
const FAKES = { STAND_KEY: 'sk-briefytrace-0123', OTHER_KEY: 'ot-briefytrace-4567' };

/** A CLI that calls its API with its key, its telemetry with none, and prints what it was answered. */
const STAND = `
const key = process.env.STAND_KEY;
const a = await fetch('https://api.stand.test/v1/chat?mode=fast', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: '{}' }).then((r) => r.status, (e) => e.message);
const b = await fetch('https://log.stand.test/log').then((r) => r.status, (e) => e.message);
console.log('answered', a, b);
`;

/** The stand-in traced: told the authority as a trace tells it, or by none of `trust`. */
const traced = async (trust?: readonly string[]): ReturnType<typeof trace> => {
  const script = join(await tempDir(), 'stand.mjs');
  writeFileSync(script, STAND);
  return trace({ file: process.execPath, args: [script], logins: {}, ms: RUN_MS, ...(trust === undefined ? {} : { trust }) }, FAKES);
};

describe('a trace on fakes', () => {
  it('names the hosts, meets the calls at the door with a 401, and binds the login only where a fake rode', { timeout: RUN_MS * 2 }, async () => {
    const seen = await traced();
    expect(seen.named).toEqual(['api.stand.test', 'log.stand.test']);
    expect(seen.said).toContain('answered 401 401');
    expect(seen.calls).toContainEqual({ host: 'api.stand.test', method: 'POST', path: '/v1/chat', rode: [['STAND_KEY', 'header:authorization']] });
    expect(seen.calls).toContainEqual({ host: 'log.stand.test', method: 'GET', path: '/log', rode: [] });
    const draft = draftOf(seen);
    expect(draft).toContain('{ host: /^api\\.stand\\.test$/u, paths: { allow: ["/v1/chat"] } },');
    expect(draft).toContain('permitted: ["stand.test"],');
    expect(draft).toContain('carriers: ["authorization"],');
    expect(draft).toContain('FLAGGED: api.stand.test');
    expect(draft).toContain('no login, no binding: log.stand.test GET /log');
  });

  it('says a host its CLI never met over TLS: one that did not trust the authority', { timeout: RUN_MS * 2 }, async () => {
    const seen = await traced([]);
    expect(seen.calls).toEqual([]);
    expect(draftOf(seen)).toContain('never met over TLS: api.stand.test');
  });

  it('finds a fake in a header, a query, a body, and a Basic login', () => {
    const basic = Buffer.from(`user:${FAKES.OTHER_KEY}`).toString('base64');
    const req = { url: `/x?key=${FAKES.STAND_KEY}`, headers: { authorization: `Basic ${basic}`, 'x-other': 'none' } };
    expect(rodeIn(req, `{"k":"${FAKES.STAND_KEY}"}`, FAKES)).toEqual([
      ['OTHER_KEY', 'header:authorization'],
      ['STAND_KEY', 'query:key'],
      ['STAND_KEY', 'body'],
    ]);
  });
});
