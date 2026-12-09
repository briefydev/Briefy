// A journey through the real client on a real daemon (E90 the first run's work, E163 its dry run): the client wired
// to the daemon's socket the way `cli.ts open()` wires it, the steps in order at each window size, every claim noted
// against its case — and a step whose wait ran out stops the rest, which say where it stopped instead of timing out.
import type { Size } from '../core/cell.js';
import type { Stamped } from '../core/events.js';
import type { Client as App } from '../engine/loop.js';
import { fakeTerm, type FakeTerm } from '../engine/fake.js';
import type { Client } from '../ui/client.js';
import { openClient, wireTo } from './client-fixture.js';
import { scoreChecks, type Check, type Metrics } from './daemon-fixture.js';
import { OK_COLUMN, runEval, type EvalCase } from './kit.js';
import type { Group } from './runner.js';

/** The two windows a journey is driven at: the owner's, and the smallest herdr's captures are gated at. */
const SIZES: readonly Size[] = [
  { cols: 120, rows: 40 },
  { cols: 80, rows: 24 },
];

/** The last rows of the frame with anything on them — what a red check quotes so a failure reads without a
 *  terminal. */
const QUOTED_ROWS = 12;
export const lastRows = (st: { readonly app: App }): string =>
  st.app
    .frame()
    .map((row) => row.trimEnd())
    .filter((row) => row !== '')
    .slice(-QUOTED_ROWS)
    .join(' ⏎ ');

/** The client up on a listening daemon: every event it hears kept, in order, beside the frame it paints. */
export type Wired = { readonly app: App; readonly term: FakeTerm; readonly wire: Client; readonly heard: readonly Stamped[]; readonly folder: string };

export const clientOn = async (socket: string, folder: string, size: Size): Promise<Wired> => {
  const wire = await wireTo(socket);
  const heard: Stamped[] = [];
  wire.onEvent((e) => {
    heard.push(e);
  });
  const term = fakeTerm(size);
  const { app, folder: here } = await openClient(wire, folder, term);
  return { app, term, wire, heard, folder: here };
};

export type Note<S extends string> = (step: S, what: string, ok: boolean) => void;
export type Steps<S extends string, St> = readonly (readonly [S, (st: St, note: Note<S>) => Promise<boolean>])[];

type Journey<S extends string, St> = {
  /** The eval it is a journey of. */
  readonly id: string;
  /** The word its case ids carry after the eval's, where the eval holds a second journey (E90's `e90-cards-120x40-boot`). */
  readonly as?: string;
  readonly stand: (size: Size) => Promise<St & { readonly app: App; readonly close: () => Promise<void> }>;
  readonly steps: Steps<S, St>;
  /** Every case kind the steps note — a step may note under another's name (E90's `way-out`, said inside `card`). */
  readonly kinds: readonly S[];
  readonly candidate: string;
  readonly title: string;
};

const caseId = (j: { readonly id: string; readonly as?: string }, size: Size, step: string): string => `${[j.id, ...(j.as === undefined ? [] : [j.as])].join('-')}-${String(size.cols)}x${String(size.rows)}-${step}`;

/** One size, end to end. */
const at = async <S extends string, St>(j: Journey<S, St>, size: Size): Promise<readonly Check[]> => {
  const st = await j.stand(size);
  const checks: Check[] = [];
  const note: Note<S> = (step, what, ok) => {
    checks.push([caseId(j, size, step), ok ? what : `${what} — screen: ${lastRows(st)}`, ok]);
  };
  try {
    let stopped: S | null = null;
    for (const [step, run] of j.steps) {
      if (stopped !== null) note(step, `not reached: the journey stopped at ${stopped}`, false);
      else if (!(await run(st, note))) stopped = step;
    }
  } finally {
    await st.close();
  }
  return checks;
};

/** A journey as an eval holds it, its own step and stand types folded away: the case ids its kinds and sizes make,
 *  and its checks at every size scored as one candidate over those cases. */
type Held = { readonly ids: ReadonlySet<string>; readonly scored: (cases: readonly EvalCase[]) => Promise<readonly Group<Metrics>[]> };

export const journey = <S extends string, St>(j: Journey<S, St>): Held => {
  const ids = new Set(SIZES.flatMap((size) => j.kinds.map((kind) => caseId(j, size, kind))));
  return {
    ids,
    scored: async (cases) => {
      const results: Check[] = [];
      for (const size of SIZES) results.push(...(await at(j, size)));
      return scoreChecks({ evalId: j.id, candidate: j.candidate, title: j.title, cases: cases.filter((c) => ids.has(c.id)), results });
    },
  };
};

/** The eval: every journey it holds at every size, one candidate each (E90: the dial a new folder starts on, and a
 *  dial that asks). The set is one file, and a case is the journey's whose id it carries — one that is nobody's
 *  stops the eval, as a case no step noted always failed it. */
export const runJourneys = (o: { readonly id: string; readonly footer: string; readonly journeys: readonly Held[] }): Promise<void> =>
  runEval<Metrics>({
    id: o.id,
    casesPath: `src/evals/sets/${o.id}.jsonl`,
    defaultLimit: o.journeys.reduce((n, j) => n + j.ids.size, 0),
    columns: [OK_COLUMN, { key: 'steps', label: 'steps held', align: 'right' }],
    footer: o.footer,
    run: async (cases) => {
      const stray = cases.find((c) => !o.journeys.some((j) => j.ids.has(c.id)));
      if (stray !== undefined) throw new Error(`${o.id}: no journey holds the case ${stray.id}`);
      const groups: Group<Metrics>[] = [];
      for (const j of o.journeys) groups.push(...(await j.scored(cases)));
      return groups;
    },
  });

/** The eval of one journey. */
export const runJourney = <S extends string, St>(j: Journey<S, St> & { readonly footer: string }): Promise<void> => runJourneys({ id: j.id, footer: j.footer, journeys: [journey(j)] });
