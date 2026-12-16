import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { downloadOnto } from './resumed-download.js';

const WHOLE = Buffer.from(Array.from({ length: 4000 }, (_, i) => i % 251));
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

/** A server of `answer`'s, the range each request asked for, and a file to download onto. */
const served = async (answer: (req: IncomingMessage, res: ServerResponse, nth: number) => void) => {
  const ranges: (string | undefined)[] = [];
  const server = createServer((req, res) => { ranges.push(req.headers.range); answer(req, res, ranges.length); });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const at = server.address();
  if (at === null || typeof at === 'string') throw new Error('the server has no port');
  closers.push(() => { server.closeAllConnections(); server.close(); });
  return { ranges, file: join(await tempDir(), 'part'), url: `http://127.0.0.1:${String(at.port)}/briefy` };
};

const fromOf = (req: IncomingMessage): number => Number(/^bytes=(\d+)-$/u.exec(req.headers.range ?? '')?.[1] ?? 0);
/** The file from the byte asked for, `count` bytes of it: the rest never comes, and the line stays open. */
const some = (req: IncomingMessage, res: ServerResponse, count: number): void => {
  const from = fromOf(req);
  res.writeHead(from === 0 ? 200 : 206, { 'content-length': WHOLE.length - from });
  res.write(WHOLE.subarray(from, from + count));
  if (from + count >= WHOLE.length) res.end();
};

describe('a download over a line that breaks (2026-12-16)', () => {
  onHost('goes on from the byte it stopped at each time no more comes, and says each percent once', async () => {
    const s = await served((req, res) => { some(req, res, 1500); });
    const percents: number[] = [];
    expect(await downloadOnto({ ...s, stallMs: 200, againMs: 1, percent: (p) => percents.push(p) })).toBe(true);
    expect(s.ranges).toEqual([undefined, 'bytes=1500-', 'bytes=3000-']);
    expect(readFileSync(s.file).equals(WHOLE)).toBe(true);
    expect([percents.at(-1), new Set(percents).size]).toEqual([100, percents.length]);
  });

  onHost('starts over where the server sends the whole file whatever it was asked', async () => {
    const s = await served((_req, res) => { res.writeHead(200, { 'content-length': WHOLE.length }); res.end(WHOLE); });
    writeFileSync(s.file, 'left by another try');
    expect([await downloadOnto(s), readFileSync(s.file).equals(WHOLE)]).toEqual([true, true]);
  });

  onHost('takes a file that is already whole, and ends at once on one the server has not got', async () => {
    const whole = await served((_req, res) => { res.writeHead(416).end(); });
    writeFileSync(whole.file, WHOLE);
    expect([await downloadOnto(whole), readFileSync(whole.file).equals(WHOLE)]).toEqual([true, true]);
    const none = await served((_req, res) => { res.writeHead(404).end(); });
    expect([await downloadOnto(none), none.ranges.length]).toEqual([false, 1]);
  });

  onHost('gives up after five connections in a row that bring nothing, and keeps what came before them', async () => {
    const s = await served((req, res, nth) => { if (nth === 1) some(req, res, 1500); else res.writeHead(503).end(); });
    expect(await downloadOnto({ ...s, stallMs: 200, againMs: 1 })).toBe(false);
    expect([s.ranges.length, readFileSync(s.file).length]).toEqual([6, 1500]);
  });
});
