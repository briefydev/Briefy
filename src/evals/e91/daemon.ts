// E91's daemon, in a process of its own: the real thing is two processes on one socket, and a stand that ran both
// in one would charge the client's clock with the daemon's every synchronous step — an attachment's boot, a
// verifier's git — and call it a stall of the client's (the first run of this stand did exactly that: 166 ms of
// lag in `client.log` with nothing of the client's running). Stood up here the way `daemon-fixture.ts` stands one
// up for E90, with the streaming worker behind it and the daemon's own loop watch running, as `daemon.ts` runs it;
// the socket's path goes to the parent on stdout as one JSON line, and the process ends when its stdin does or its
// parent goes — booted or not, closed or not (2026-10-28: nine of these lived on under launchd for an hour, their
// worktree gone, holding 28 of Briefy's 256 doors each, until no door was left for a worker's jail).
// **Nothing imports this file**: its top level *is* the daemon, and an import for a constant once stood a second
// daemon up inside the eval's own process (the stand's numbers live in `stand.ts`).
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from '../../core/paths.js';
import { sleep } from '../../core/time.js';
import { leave } from '../e171/lines.js';
import type { WorkerAdapter, WorkerEvent } from '../kit.js';
import { parentEnded } from '../parent-ended.js';

const TOOL_EVERY = 4;
/** How long the daemon gets to close once its stand has ended, before the process goes anyway: a close that never
 *  let go, or a boot still waiting for a door (`listenDoor` waits on a full block), never outlives the stand. */
const CLOSE_GRACE_MS = 5000;
/** A line long enough to wrap once in the pane, so every row costs the pane a wrap and not only an append. */
const FILLER = 'the worker prints a line of output that wraps a little past the pane, as a test runner does';

// Armed before the daemon's graph loads (`parent-ended.ts`): a stand that ends while this one still boots is heard
// then, not once a boot that can outlast the stand on a loaded machine is done (g217's goal check, 2026-10-29).
const ended = parentEnded();
let stood = false;
void ended.then(() => {
  // Ended before it stood: nothing of it is anyone's yet, so it goes now rather than finish a boot nobody waits on.
  if (!stood) process.exit(0);
  setTimeout(() => {
    process.stderr.write(`the E91 daemon still held ${String(CLOSE_GRACE_MS)} ms after its stand ended: leaving anyway\n`);
    process.exit(1);
  }, CLOSE_GRACE_MS).unref();
});

const [{ watchLoop }, { tempRepo }, { standUp, listen }, { adapterOf, NO_AUTH, reportEvent, toolEvent }, { STREAM_DONE, streamOf }, { retentionLoad, retentionSource }] = await Promise.all([
  import('../../harness/serve.js'), import('../../workers/fixture.js'), import('../daemon-fixture.js'), import('../kit.js'), import('./stand.js'), import('./retention-load.js'),
]);

/** A worker that prints its rows, one every `every` ms, a tool call every fourth — then holds still for `quiet`
 *  ms, running and saying nothing (the soak's idle with work on the board), and reports. E91 itself streams
 *  `STREAM_ROWS` at a frame apart and holds nothing; the soak (`soak.ts`) sets all three. */
const streamer = (): WorkerAdapter => {
  const { rows, every, quiet } = streamOf(process.env);
  return adapterOf(() =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      for (let i = 0; i < rows; i += 1) {
        yield i % TOOL_EVERY === 0 ? toolEvent('Read', { path: `src/file-${String(i)}.ts` }) : { type: 'text', text: `row ${String(i)}: ${FILLER}\n` };
        await sleep(every);
      }
      yield { type: 'text', text: STREAM_DONE };
      await sleep(quiet);
      yield reportEvent('streamed every row');
    });
};

/** What the parent reads off the first line of stdout. */
export type Standing = { readonly socket: string; readonly repo: string; readonly other: string };

const main = async (): Promise<void> => {
  const repo = await tempRepo();
  const other = await tempRepo();
  // The store on disk under the eval's home, as the daemon's is — an in-memory one would hide what the ledger's
  // writes cost the fan-out (R16), which is one of the suspects this stand exists to measure.
  await mkdir(paths.home, { recursive: true });
  const home = await mkdtemp(join(paths.home, 'e91-'));
  const load = retentionLoad(process.env);
  const daemon = await standUp(repo, { workers: 'cold', adapters: [streamer()], supervisor: [], auth: NO_AUTH, db: join(home, 'briefy.sqlite') });
  await daemon.repos.all()[0]?.tasks.setReviewMode('off');
  const routes = new Map(daemon.routes);
  if (load !== null) {
    const attached = await Promise.all([repo, other].map((cwd) => daemon.repos.attach(cwd)));
    const projects = attached.map((r) => {
      if (!r.ok) throw new Error(r.error);
      return r.value;
    });
    for (const [method, route] of retentionSource(projects, load)) routes.set(method, route);
  }
  const socket = await listen({ ...daemon, routes }, 'b91-');
  const loop = watchLoop('the daemon');
  const standing: Standing = { socket: socket.path, repo, other };
  stood = true;
  process.stdout.write(`${JSON.stringify(standing)}\n`);
  await ended;
  loop.stop();
  await socket.close();
  await daemon.close();
};

await main();
// **It ends here, whatever its stand left open** (part 16, 2026-10-28): nine of these lived on an hour after the eval
// that started them, under launchd and 28 door ports apiece. What the close leaves behind — a door, a pool's timer,
// a stopped boot's handle (E171 hit it first) — never holds the process past its stand: the end is said, not hoped for.
await leave();
