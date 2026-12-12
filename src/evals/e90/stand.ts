// E90's stand: the first-run journey's two ends, joined the way `bin/briefy.js` joins them. A real daemon — a
// shared boot, the folder attached, the router on a unix socket — with scripted workers behind it, and the
// real client — `ui/client.ts` on that socket, `engine/loop.ts` on a fake terminal — booted exactly as `cli.ts
// open()` boots it: `repo.attach`, the five fetches, `runClient`. Nothing in between is a fixture: the events the
// client reduces are the ones the daemon fanned out, and the frame the checks read is the one the terminal would
// have painted. Split from `run.ts` at the 300-line cap (R6); the steps live there — and, for the journey on a dial
// that asks, in `cards.ts` — the stand both journeys are driven on here.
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
import { UI } from '../../core/budgets.js';
import type { BootOptions } from '../../harness/boot.js';

export { lastRows } from '../journey.js';

/** The one question the supervisor leaves open on the first task, and the pieces the chat's `delegate` lists for a goal.
 *  The first is the daemon's own seam (`BootOptions.supervisor`); the second is filed as the tool files it
 *  (`Stand.fileGoal`): the compile and the plan card run their real code over a scripted answer, so no login is needed
 *  (R22). */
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

/** The answer typed at the pre-start card, as the assumption line the brief then carries (`spec-expand.ts settle`). */
export const ANSWER = 'the sqlite store';

/** What the worker asks leave for: a push, which reaches outward — a card on a dial that asks (`modes.ts bashRuling`),
 *  and on full-auto not done, with nobody asked (`permissions.ts parkedByTheDial`). An `npm test` inside the checkout
 *  is allowed under `auto-edits` and raises none. */
export const PUSH: PermissionRequest = { tool: 'Bash', input: { command: 'git push origin HEAD' }, what: 'git push origin HEAD', blastRadius: 'the remote', reversible: false };

/** The report, restating what the brief carried for the open question — `how`: the assumption where nobody was asked,
 *  the answer the card took on a dial that asks. The verifier asks that of every assumption the brief carried
 *  (`verify.ts assumptions`), of a real worker as much as of this one — a report that did not was refused three
 *  legs running when this stand was first driven. */
const restating = (how: string): WorkerEvent => {
  const said = reportEvent('pushed the branch');
  return said.type === 'output' && said.output.kind === 'report' ? { type: 'output', output: { ...said.output, decisions: [`${ASKED} — ${how}`] } } : said;
};

/** Leave asked for the push — the card — and the push made when it is given (E127's worker asks the same). */
export const askingToPush = async function* (o: Pick<SpawnOptions, 'onPermission'>): AsyncGenerator<WorkerEvent> {
  const decision = await o.onPermission(PUSH);
  if (denialOf(decision) === null) yield toolEvent(PUSH.tool, PUSH.input);
};

/** A worker that asks once and reports on every input: the journey's step 5 is its push — its card, on a dial that
 *  asks — and step 6 its report, restating the open question `how` the brief carried it. It started
 *  before its spec was written (S205), and a report that comes before the spec reached it is asked again with the spec
 *  (`spec-beside.ts owed`) — a second input to the same worker, which, like a worker with a session, has pushed already
 *  and only reports. Asking again on that input drew a second card the journey never answers, and task #1 never ended. */
export const worker = (how = `assumed: ${ASSUMED}`): WorkerAdapter =>
  adapterOf((o) => {
    let pushed = false;
    return async function* send(): AsyncGenerator<WorkerEvent> {
      if (!pushed) yield* askingToPush(o);
      pushed = true;
      yield restating(how);
    };
  });

export type Stand = {
  readonly app: App;
  readonly term: FakeTerm;
  /** Every event the daemon fanned out to this client, in order — what the wire said, beside what the screen says. */
  readonly heard: readonly Stamped[];
  /** The empty folder the client stands in, as the daemon spells it. */
  readonly folder: string;
  /** The goal the chat's `delegate` would file with `PLAN`'s two pieces — no chat model on CI, so the stand files them on
   *  the daemon's controls, the same call the tool ends in (`delegated.ts`): whether it was filed. */
  readonly fileGoal: (line: string) => boolean;
  readonly close: () => Promise<void>;
};

/** Where a journey's folder stands. Nothing said: the dial a new folder starts on (`shadow.ts DEFAULT_PROFILE`), on
 *  this machine's own disk, as a new user's does. The card journey says a dial that asks, a disk that asks — the git
 *  card's own case since a local disk asks nothing (the owner, 2026-11-30; `offer-init.ts ownSetup`) — and how its
 *  worker restates the answer its pre-start card took. */
type Where = Pick<BootOptions, 'dial' | 'disk'> & { readonly restates?: string };

/** The daemon and the client, up: the client is booted the way `cli.ts open()` boots it (`client-fixture.ts`),
 *  with the daemon's own word for the folder. */
export const standOn = ({ restates, ...where }: Where = {}) => async (size: Size): Promise<Stand> => {
  const folder = await mkdtemp(join(tmpdir(), 'e90-fresh-'));
  // On the old way, said off at boot: the chat kept on the plan sign-in, and the spec drafted by the supervisor's
  // rung (`askingOnce`). With own calls on, the default since the owner's decision 1 (2026-11-16), chat runs only in an
  // installed CLI — CI has none — and a boot has no rungs (E90 red on main's full CI, 2026-11-17: it stopped at boot).
  const { stood, socket } = await standListening(folder, { workers: 'cold', adapters: [worker(restates)], supervisor: [askingOnce()], auth: NO_AUTH, ownCalls: 'off', ...where }, 'b90-');
  const { app, term, wire, heard, folder: here } = await clientOn(socket.path, folder, size);
  return {
    app,
    term,
    heard,
    folder: here,
    fileGoal: (line) => stood.repos.of(here)?.tasks.plan(line, PLAN).ok === true,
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
/** How long the composer is given to name the way. Until row 10 (2026-09-16) the corner's toasts stood over the
 *  composer's row at 80 columns and this was the toast clock and a margin; a toast is a row of the dock above the
 *  composer now (`dock-above.ts`) and never covers it, and the ceiling stays what it was — a poll gives up late
 *  rather than early. */
const WAIT_MARGIN_MS = 1_000;
export const CORNER_CLEAR_MS = UI.toastMs + WAIT_MARGIN_MS;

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
