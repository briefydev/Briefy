// E90's stand: the first-run journey's two ends, joined the way `bin/briefy.js` joins them. A real daemon — a
// shared boot, the folder attached, the router on a unix socket — with scripted workers behind it, and the
// real client — `ui/client.ts` on that socket, `engine/loop.ts` on a fake terminal — booted exactly as `cli.ts
// open()` boots it: `repo.attach`, the five fetches, `runClient`. Nothing in between is a fixture: the events the
// client reduces are the ones the daemon fanned out, and the frame the checks read is the one the terminal would
// have painted. Split from `run.ts` at the 300-line cap (R6); the steps live there, the stand here.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok } from '../../core/result.js';
import type { Plan } from '../../core/goal.js';
import type { Stamped } from '../../core/events.js';
import type { Size } from '../../core/cell.js';
import type { Rung } from '../../harness/ladder.js';
import type { Client as App } from '../../engine/loop.js';
import type { FakeTerm } from '../../engine/fake.js';
import { standListening } from '../daemon-fixture.js';
import { clientOn } from '../journey.js';
import { adapterOf, NO_AUTH, reportEvent, toolEvent, type WorkerAdapter, type WorkerEvent } from '../kit.js';
import { denialOf, type PermissionRequest, type SpawnOptions } from '../../workers/adapter.js';
import { sleep } from '../../core/time.js';

export { lastRows } from '../journey.js';

/** The one question the supervisor leaves open on the first task, and the plan the planner answers a goal with.
 *  Both are the daemon's own seams (`BootOptions.supervisor`, `.planner`): the compile and the plan card run
 *  their real code over a scripted answer, so no login is needed (R22). */
export const ASKED = 'which store does the list live in?';
export const PLAN_LINES = ['add a greet function to greet.mjs', 'add a farewell function to bye.mjs'] as const;
export const LINE = 'add a hello function to hello.mjs';
/** The first task's completion notice, by its title. */
export const DONE = `${LINE} done`;
const PLAN: Plan = { tasks: [{ line: PLAN_LINES[0], mode: 'implement', depends_on: [], adapter: null }, { line: PLAN_LINES[1], mode: 'implement', depends_on: [0], adapter: null }] };
/** What the expansion would assume for it if nobody answered — and on the dial a new folder starts on nobody is asked
 *  (`spec-pins.ts settle`), so this is what the brief carries. */
export const ASSUMED = 'the default one';
/** The expansion with one thing open — the pre-start card's own source (`spec-expand.ts oneCard`) on a dial that asks. */
const ASKING = JSON.stringify({ accept: [], questions: [{ ask: ASKED, assume: ASSUMED }] });

/** A one-rung ladder that asks once: the first expansion leaves one question open and every later call — the
 *  coverage pass, the goal's tasks — adds nothing, so exactly one thing is left open in the whole journey. */
const askingOnce = (): Rung => {
  let calls = 0;
  return {
    name: 'cheapest',
    ask: () => {
      calls += 1;
      return Promise.resolve(ok(calls === 1 ? ASKING : '{}'));
    },
  };
};

/** What the worker asks leave for: a push, which reaches outward — a card on a dial that asks (`modes.ts bashRuling`),
 *  and on full-auto not done, with nobody asked (`permissions.ts parkedByTheDial`). An `npm test` inside the checkout
 *  is allowed under `auto-edits` and raises none. */
export const PUSH: PermissionRequest = { tool: 'Bash', input: { command: 'git push origin HEAD' }, what: 'git push origin HEAD', blastRadius: 'the remote', reversible: false };

/** The report, restating the assumption the brief carried: the verifier asks that of every one (`verify.ts
 *  assumptions`), of a real worker as much as of this one — a report that did not was refused three legs running
 *  when this stand was first driven. */
const restating = (): WorkerEvent => {
  const said = reportEvent('pushed the branch');
  return said.type === 'output' && said.output.kind === 'report' ? { type: 'output', output: { ...said.output, decisions: [`${ASKED} — assumed: ${ASSUMED}`] } } : said;
};

/** Leave asked for the push — the card — and the push made when it is given (E127's worker asks the same). */
export const askingToPush = async function* (o: Pick<SpawnOptions, 'onPermission'>): AsyncGenerator<WorkerEvent> {
  const decision = await o.onPermission(PUSH);
  if (denialOf(decision) === null) yield toolEvent(PUSH.tool, PUSH.input);
};

/** A worker that asks once and reports on every input: the journey's step 5 is its push, step 6 its report. It started
 *  before its spec was written (S205), and a report that comes before the spec reached it is asked again with the spec
 *  (`spec-beside.ts owed`) — a second input to the same worker, which, like a worker with a session, has pushed already
 *  and only reports. Asking again on that input drew a second card the journey never answers, and task #1 never ended. */
export const worker = (): WorkerAdapter =>
  adapterOf((o) => {
    let pushed = false;
    return async function* send(): AsyncGenerator<WorkerEvent> {
      if (!pushed) yield* askingToPush(o);
      pushed = true;
      yield restating();
    };
  });

export type Stand = {
  readonly app: App;
  readonly term: FakeTerm;
  /** Every event the daemon fanned out to this client, in order — what the wire said, beside what the screen says. */
  readonly heard: readonly Stamped[];
  /** The empty folder the client stands in, as the daemon spells it. */
  readonly folder: string;
  readonly close: () => Promise<void>;
};

/** The daemon and the client, up: the client is booted the way `cli.ts open()` boots it (`client-fixture.ts`),
 *  with the daemon's own word for the folder. */
export const stand = async (size: Size): Promise<Stand> => {
  const folder = await mkdtemp(join(tmpdir(), 'e90-fresh-'));
  // No dial is said: the folder starts on the one a new folder starts on (`shadow.ts DEFAULT_PROFILE`), as a new user's does.
  // On the old way, said off at boot: the chat kept on the plan sign-in, and the spec drafted by the supervisor's
  // rung (`askingOnce`). With own calls on, the default since the owner's decision 1 (2026-11-16), chat runs only in an
  // installed CLI — CI has none — and a boot has no rungs (E90 red on main's full CI, 2026-11-17: it stopped at boot).
  const { stood, socket } = await standListening(folder, { workers: 'cold', adapters: [worker()], supervisor: [askingOnce()], planner: () => Promise.resolve(ok(PLAN)), auth: NO_AUTH, ownCalls: 'off' }, 'b90-');
  const { app, term, wire, heard, folder: here } = await clientOn(socket.path, folder, size);
  return {
    app,
    term,
    heard,
    folder: here,
    close: async () => {
      app.quit();
      // `quit` puts the terminal back and stops the painter; the socket is the stand's to end, as `bin/briefy.js`
      // ends it on exit — and the server will not close while a connection is open.
      wire.close();
      await socket.close();
      await stood.close();
    },
  };
};

const POLL_MS = 20;
/** Long enough for git to make a repo, a worker to run and the verifier to grade it; a wait that runs out is a
 *  red check, never a hang. */
const WAIT_MS = 20_000;

/** Wait for what the wire or the screen has to deliver, or give up — never a fixed sleep. Every poll applies
 *  what arrived and paints, so `frame()` reads what a terminal would be showing. */
export const until = async (st: Pick<Stand, 'app'>, cond: () => boolean, ms = WAIT_MS): Promise<boolean> => {
  const start = Date.now();
  for (;;) {
    st.app.flush();
    if (cond()) return true;
    if (Date.now() - start > ms) return false;
    await sleep(POLL_MS);
  }
};

/** The frame as one string, painted now. */
export const screen = (st: Pick<Stand, 'app'>): string => {
  st.app.flush();
  return st.app.frame().join('\n');
};


/** The keys, as a terminal sends them. A lone Esc is only Esc once the decoder has waited out a sequence
 *  (`loop.ts ESCAPE_MS`), so the caller waits after it. */
export const KEY = { enter: '\r', esc: '\u001b' } as const;
const ESCAPE_SETTLE_MS = 80;

/** Type these bytes and let the decoder settle. */
export const type = async (st: Pick<Stand, 'app' | 'term'>, bytes: string): Promise<void> => {
  st.term.feed(bytes);
  await sleep(ESCAPE_SETTLE_MS);
  st.app.flush();
};

export const count = (st: Stand, pick: (e: Stamped) => boolean): number => st.heard.filter(pick).length;
