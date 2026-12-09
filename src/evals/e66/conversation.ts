// Driving the real client with a real event stream, and reading back what a developer would actually see.
// Separate from run.ts so the recorder can import it without running the eval — a module whose import has a
// side effect cannot be reused, and the recorder must not be a second copy of this.
import { runClient } from '../../engine/loop.js';
import { fakeTerm } from '../../engine/fake.js';
import { fakeClient, settle } from '../frame-fixture.js';
import { STREAMS } from './turns.js';

const WINDOW = 200_000;
const PROFILE = 'manual';
/** A small terminal, so the golden reads as a screen rather than a scroll: the room fills what it is given. */
const COLS = 100;
const ROWS = 32;
/** The wall clock in a turn's bracket. Real, and therefore different every minute: normalised so the snapshot
 *  gates the row and its column rather than the time the eval happened to run. */
const CLOCK = /\b\d{2}:\d{2}\b/gu;
/** The strip's elapsed column: real wall-clock, so it differs every run. Normalised the way the turn clock is —
 *  the snapshot pins the row and the column, never the time the eval happened to take. */
const ELAPSED = /\b\d+h\d{2}m\b|\b\d+m\d{2}s\b/gu;
/** The worker label's age, `quiet 119m`: real wall-clock too, since the events are stamped two hours back, so it
 *  reads 120m on a slow run. Every unit `live-fact.ts quietWord` prints — seconds under a minute, whole minutes past. */
const QUIET = /\bquiet \d+[sm]\b/gu;

/** The frame's rows, the clocks held still, the blank rows under the hint bar dropped: the room ends where it ends. */
const normalised = (rows: readonly string[]): readonly string[] => {
  const kept = rows.map((l) => l.replace(CLOCK, 'hh:mm').replace(ELAPSED, 'MMmSSs').replace(QUIET, 'quiet NNNu').replace(/\s+$/u, ''));
  while (kept.length > 0 && kept.at(-1) === '') kept.pop();
  return kept;
};

/** One named event stream, played into the running client, as rows. Historical chat streams have no board
 *  or task.created events: unresolved references must use the same missing-title fallback as the real client. */
export const conversationOf = async (name: string): Promise<readonly string[]> => {
  const stream = STREAMS[name] ?? [];
  const { client, emit } = fakeClient(() => null);
  const term = fakeTerm({ cols: COLS, rows: ROWS });
  const app = runClient(
    {
      client,
      candidate: 'fake:model',
      repo: 'demo',
      pending: [],
      fronts: null,
      board: [],
      profile: PROFILE,
      adapters: ['raw-openai'],
      tail: [],
      windowTokens: WINDOW,
      caps: { depth: 'mono', mouse: false, links: false, notify: false, reader: false, ascii: true, images: 'none', pointer: false, theme: 'clay' },
    },
    term,
  );
  await settle();
  for (const e of stream) emit(e);
  app.flush();
  const frame = normalised(app.frame());
  app.quit();
  return frame;
};
