// Exclusive test blocks: one marker socket per block, held until the file finishes. Only host tests bind.
import { createServer, type Server } from 'node:net';
import { afterAll } from 'vitest';

const BLOCK = { first: 32768, stride: 257, count: 127, size: 256 } as const;
/** A server listening at `port` on 127.0.0.1, or null where the kernel will not give it the port right now. */
export const holding = (port: number): Promise<Server | null> =>
  new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => { resolve(null); });
    s.listen(port, '127.0.0.1', () => { resolve(s); });
  });

export const closed = (s: Server): Promise<void> => new Promise((resolve) => { s.close(() => { resolve(); }); });

/** Keep a marker outside the 256 doors under test. Concurrent files/runs claim different blocks by kernel bind,
 *  rather than PID arithmetic alone. The jail's unit cases only simulate binds; their host cases stay skipped. */
export const testDoorBlock = async (): Promise<void> => {
  // Socket helpers are also imported before process mocks; load host fixtures only when allocating a test block.
  const { insideJail } = await import('./jail-fixture.js');
  const before = process.env['BRIEFY_TEST_DOORS'];
  let marker: Server | null = null;
  let first = BLOCK.first + 1;
  if (!insideJail()) {
    for (let i = 0; i < BLOCK.count && marker === null; i += 1) {
      const port = BLOCK.first + ((process.pid + i) % BLOCK.count) * BLOCK.stride;
      marker = await holding(port);
      first = port + 1;
    }
    if (marker === null) throw new Error('No isolated test door block is available');
    marker.unref();
  }
  process.env['BRIEFY_TEST_DOORS'] = `${String(first)}:${String(first + BLOCK.size - 1)}`;
  afterAll(async () => {
    if (before === undefined) delete process.env['BRIEFY_TEST_DOORS'];
    else process.env['BRIEFY_TEST_DOORS'] = before;
    if (marker !== null) await closed(marker);
  });
};
