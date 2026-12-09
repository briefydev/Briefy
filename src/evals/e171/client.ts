// E171's client, in a process of its own as a person's is: the real client on a fake terminal at the owner's window,
// on E171's daemon over its socket, clicking down the sidebar's repo rows once a second, round and round, for as
// long as the run lasts. Each click is timed from the press to the frame that selected its repo (`e91/stand.ts
// inputToPaint`), on the real clock; a click whose frame never comes is a 10 s reading, never a dropped one. One
// click.ts follows repo identity when rows move. One
// JSON line per fact on stdout: ready with the boot's time, then every click. **Nothing imports this file**: its
// top level *is* the client.
import { sleep } from '../../core/time.js';
import { wireTo } from '../client-fixture.js';
import { bootClocked } from '../e91/stand.js';
import { toClick, clickOn } from './click.js';
import { failed, say } from './lines.js';

const CLICK_EVERY_MS = 1_000;
/** A frame that has not come in ten seconds is the reading: the click is counted at the ceiling, and the next goes. */
const MISSED_MS = 10_000;
const [, , socket = '', repo = ''] = process.argv;

const main = async (): Promise<void> => {
  const t0 = performance.now();
  const wire = await wireTo(socket);
  const { app, term, bootMs } = await bootClocked(wire, repo, t0);
  say({ type: 'ready', bootMs: Math.round(bootMs), pid: process.pid });
  const run = { over: false };
  process.stdin.once('end', () => {
    run.over = true;
  });
  process.stdin.resume();
  for (let k = 0; !run.over; k += 1) {
    const rows = toClick(app);
    const row = rows[k % Math.max(1, rows.length)];
    const ms = row === undefined ? null : await clickOn({ app, term }, row, MISSED_MS);
    // Before the first repo list lands there is no eligible press. No samples still fails the run in measure.ts.
    if (row !== undefined && ms !== null) say({ type: 'click', row, ms });
    await sleep(CLICK_EVERY_MS);
  }
  app.quit();
  wire.close();
};

await main().catch((e: unknown) => {
  failed('the client', e);
  process.exitCode = 1;
});
