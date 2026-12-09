// The egress thread (scale step 2): the jail's proxy and the login forwarders (`egress-engine.ts`), off the daemon's
// loop, so a held loop holds no worker's model traffic. `egress-link.ts` is the daemon's half. Its port stays open for
// the daemon's life: the proxy's and the forwarders' listeners hold nothing on their own (`server.unref()`), and a
// thread with nothing held would end as soon as it had answered (seen in the S6 rerun, 2026-10-22).
import { parentPort } from 'node:worker_threads';
import { PTY } from '../core/budgets.js';
import { egressEngine, type FromEngine } from './egress-engine.js';
import type { ToEgress } from './egress-hub.js';
import { tellDoorBlock } from './env.js';

/** The daemon's seat at this thread: every message it sends names it, and every one sent back does. */
let seat = 0;
const tell = (m: FromEngine): void => {
  parentPort?.postMessage({ k: seat, ...m });
};
const engine = egressEngine(tell, { tokenMs: PTY.maskTokenMs });
// A full block of doors is the daemon's to say and to hold starts on, never this thread's alone.
tellDoorBlock((holders) => { tell({ t: 'doors', holders }); });
parentPort?.on('message', (m: ToEgress) => {
  seat = m.k;
  engine.handle(m);
});
