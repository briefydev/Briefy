// "Run it in the browser and test it" (T5's run-mode wiring, D9): a `run` task whose brief says test or check is
// checked in the paired Chrome when its worker reports — the daemon reads the task's own port itself, the one
// its brief said a server must listen on (`env.ts freePort`), and drives a goal on it: the brief, as a test. What
// comes back is findings, each a check of the verification the report goes through: a failed one is said and
// the report holds (D9: a failed check is a finding, not a failure); nothing listening is said the same way.
// Then every visit the user recorded of this repo's app (T7, D13) is replayed on the build at the port, with no
// model asked, and what differs rides as one more check per recording.
import { connect } from 'node:net';
import type { Goals } from '../browser/goals.js';
import { replaySaid, type Replayed } from '../browser/replay.js';
import type { Check } from './verify.js';

const TESTS = /\b(test|tests|check|checks|verify)\b/iu;
const LOOPBACK = '127.0.0.1';
const PROBE_MS = 1500;
const WARNING = 'warning: ';

/** A run task that asks for a test in the browser: what its brief says. */
export const wantsBrowse = (brief: string): boolean => TESTS.test(brief);

/** Whether something answers on the port right now: one connect, `PROBE_MS` at most. */
const listening = (port: number): Promise<boolean> =>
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
  if (!wantsBrowse(o.brief)) return [];
  if (o.goals === null) return [said('browser', 'no paired Chrome on this daemon — nothing was checked in the browser; `briefy browser pair`')];
  if (!(await listening(o.port))) return [said('browser', `nothing listening on :${String(o.port)} when the report came — the app was not checked in the browser`)];
  const url = `http://${LOOPBACK}:${String(o.port)}`;
  const done = await o.goals.do(`test the app at ${url}: ${o.brief}`, url);
  const replayed = o.replay === undefined ? [] : (await o.replay(url)).map(replayedCheck);
  if (!done.ok) return [said('browser', done.error), ...replayed];
  return [...done.value.findings.map((f) => (f.ok ? { name: `browser: ${f.check}`, ok: true, evidence: 'holds' } : said(`browser: ${f.check}`, f.why ?? done.value.line))), ...replayed];
};
