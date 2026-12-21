// A run task whose worker left something answering on the task's own port (`$PORT`, `workers/env.ts`) is checked in
// the paired Chrome when it reports: the daemon drives a goal on it, the brief as a test, then replays every visit the
// user recorded of this repo's app (T7, D13) with no model asked. What answers on the port starts the check, never
// the brief's words. A failed finding is a warning, never a refusal (D9).
import { connect } from 'node:net';
import type { Goals } from '../browser/goals.js';
import { replaySaid, type Replayed } from '../browser/replay.js';
import type { Check } from './verify.js';

const LOOPBACK = '127.0.0.1';
const PROBE_MS = 1500;
const WARNING = 'warning: ';

/** Whether something answers on the port right now: one connect, `PROBE_MS` at most. */
export const serving = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: LOOPBACK, port });
    const done = (o: { readonly up: boolean }): void => {
      socket.destroy();
      resolve(o.up);
    };
    socket.setTimeout(PROBE_MS, () => { done({ up: false }); });
    socket.once('connect', () => { done({ up: true }); });
    socket.once('error', () => { done({ up: false }); });
  });

const said = (name: string, fault: string): Check => ({ name, ok: true, warning: true, evidence: `${WARNING}${fault}` });

export type BrowseRun = { readonly goals: Goals | null; readonly brief: string; readonly port: number; /** The repo's recordings replayed on the app at the origin (T7); absent — a test, a daemon with none — and none are. */ readonly replay?: (live: string) => Promise<readonly Replayed[]> };

/** A replayed recording as a check: held when every step ran and nothing differs; a warning that says the
 *  diffs, or why it could not be verified, otherwise — never a refusal (D9). */
const replayedCheck = (r: Replayed): Check => {
  const [head = '', ...diffs] = replaySaid(r);
  const name = `browser: recording ${String(r.session.id)} (${String(r.session.steps)} steps)`;
  if (r.verified && r.diffs.length === 0) return { name, ok: true, evidence: head };
  return said(name, [r.verified ? `${String(r.diffs.length)} diff${r.diffs.length === 1 ? '' : 's'}` : r.why, ...diffs.map((d) => d.trim())].join(' · '));
};

/** The browser's checks for a run task's report: one per finding, or one line saying why none was made. */
export const browseRun = async (o: BrowseRun): Promise<readonly Check[]> => {
  if (!(await serving(o.port))) return [];
  if (o.goals === null) return [said('browser', 'no paired Chrome on this daemon — nothing was checked in the browser; `briefy browser pair`')];
  const url = `http://${LOOPBACK}:${String(o.port)}`;
  const done = await o.goals.do(`test the app at ${url}: ${o.brief}`, url);
  const replayed = o.replay === undefined ? [] : (await o.replay(url)).map(replayedCheck);
  if (!done.ok) return [said('browser', done.error), ...replayed];
  return [...done.value.findings.map((f) => (f.ok ? { name: `browser: ${f.check}`, ok: true, evidence: 'holds' } : said(`browser: ${f.check}`, f.why ?? done.value.line))), ...replayed];
};
