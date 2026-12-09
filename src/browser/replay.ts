// A recording replayed against the new build (T7, D13 "tests you never write"): the user's own steps — read off
// their recording by their words (`session-read.ts`) — run through the step runner in a tab of Briefy's own on
// the app as it is now, with the tab recorded the same way meanwhile; then the two recordings are read with the
// same eye and set side by side (`session-diff.ts`): the route, the lines, the console, the network after every
// step, and the pixels where the machine can compare them (`pixels.ts`). No model is asked: the recording is
// the test and the diff is the report — a run task's report carries it as checks (D9: a diff is a finding, never
// a failure), and `/replay` says it in the room. A step whose element the page no longer has ends the replay
// with `could not verify` — a finding, not a failure — and every step after it is said not replayed; a step that
// types what the recorder masked, a password, is never replayed.
import { backendFor } from './backend.js';
import { log } from '../core/log.js';
import { err, ok, type Result } from '../core/result.js';
import { stepSaid } from '../drive/plan.js';
import type { RunStep } from '../drive/plan.js';
import type { SessionRow } from '../memory/store-sessions.js';
import type { CommandChoice } from '../core/command-options.js';
import { closeTab, openTab, type Driven, type Link } from './execute.js';
import { comparePixels, odiffOn } from './pixels.js';
import { inTurn, readable } from './read.js';
import { diffSaid, diffSessions, type Diff } from './session-diff.js';
import { pathOf, readSession, stepsOf, type Session } from './session-read.js';
import { LOCAL_APP, recorder, type Recorder } from './sessions.js';

/** What a replay came to: which recording, its steps as said, what differs, whether every step could be run —
 *  and why not, when not — and whether pixels were compared. */
export type Replayed = { readonly session: Pick<SessionRow, 'id' | 'at' | 'href' | 'steps'>; readonly steps: readonly string[]; readonly diffs: readonly Diff[]; readonly verified: boolean; readonly why: string; readonly pixels: 'compared' | 'no odiff on this machine' | 'no pictures' };

export type ReplayDeps = {
  readonly link: Link;
  readonly recorder: Pick<Recorder, 'take' | 'events' | 'sessions'>;
  /** `odiff` on this machine, or null. */
  readonly odiff: string | null;
  readonly log: (line: string) => void;
};

const IDLE: RunStep = { step: 'wait', signal: 'idle' };
const MASKED = /^\*+$/u;
const PERCENT_DIGITS = 1;

/** Why a step cannot be replayed before it is tried: a masked password, an element with no words. */
const refused = (step: RunStep, print: { readonly path: string } | null): string | null => {
  if (step.step === 'type' && MASKED.test(step.text)) return `${stepSaid(step)}: the recorder masked what was typed — a password is never recorded, so never replayed`;
  if ('name' in step && step.name === '') return `${stepSaid(step)}: the element had no words to find it by${print === null ? '' : ` (${print.path})`}`;
  return null;
};

/** The steps run one by one, each followed by a wait for the page to settle: how many ran, and why the rest did not. */
const runSteps = async (tab: Driven, recorded: Session): Promise<{ readonly ran: number; readonly why: string }> => {
  let ran = 0;
  for (const m of recorded.moments) {
    if (m.step === null) continue;
    const early = refused(m.step, m.print);
    if (early !== null) return { ran, why: `step ${String(ran + 1)} ${early}` };
    const r = await tab.run([m.step, IDLE]);
    if (!r.ok) return { ran, why: r.error };
    if (r.value.error !== '' && r.value.done === 0) return { ran, why: `step ${String(ran + 1)} ${stepSaid(m.step)}: ${r.value.error.replace(/^step \d+ \w+: /u, '')}` };
    ran += 1;
  }
  return { ran, why: '' };
};

/** The pixels after each step both sides have a picture of, compared; a share past zero is a diff. */
const pixelDiffs = async (d: ReplayDeps, name: string, recorded: Session, replayed: Session): Promise<{ readonly diffs: readonly Diff[]; readonly pixels: Replayed['pixels'] }> => {
  if (d.odiff === null) return { diffs: [], pixels: 'no odiff on this machine' };
  const pairs = recorded.moments.flatMap((m, at) => { const b = replayed.moments[at]; return m.shot !== null && b?.shot !== null && b?.shot !== undefined ? [{ at, before: m.shot, after: b.shot }] : []; });
  if (pairs.length === 0) return { diffs: [], pixels: 'no pictures' };
  const diffs: Diff[] = [];
  for (const p of pairs) {
    const c = await comparePixels({ bin: d.odiff, name, step: p.at, before: p.before, after: p.after });
    if (c.percent === null) diffs.push({ at: p.at, kind: 'pixels', before: '', after: `not compared: ${c.why}` });
    else if (c.percent > 0) diffs.push({ at: p.at, kind: 'pixels', before: 'as recorded', after: `${c.percent.toFixed(PERCENT_DIGITS)} % of the pixels differ · ${c.file}` });
  }
  return { diffs, pixels: 'compared' };
};

const notReplayed = (ran: number, steps: number): string => (ran >= steps ? '' : ` — step${steps - ran === 1 ? '' : 's'} ${String(ran + 1)}${steps - ran === 1 ? '' : `–${String(steps)}`} not replayed`);

/** One recording replayed on the app at `live` — its origin; the recorded path is kept — in the reader tab. */
/** Who a replay is on the browser (T42): a lane and a tab of its own, behind other replays. */
const REPLAY = 'replay';

const replayOnce = async (d: ReplayDeps, row: SessionRow, live: string): Promise<Result<Replayed, string>> => {
  const events = d.recorder.events(row.id);
  const session = { id: row.id, at: row.at, href: row.href, steps: row.steps };
  if (events === null) return ok({ session, steps: [], diffs: [], verified: false, why: `could not verify: recording ${String(row.id)} is not on the store any more`, pixels: 'no pictures' });
  const recorded = readSession(events);
  const steps = stepsOf(recorded).map(stepSaid);
  const tab = await openTab(d.link, new URL(pathOf(recorded.href), live).href, { caller: REPLAY });
  if (!tab.ok) return ok({ session, steps, diffs: [], verified: false, why: `could not verify: ${tab.error}`, pixels: 'no pictures' });
  // Pictures compare at one size: the tab is made the size the recording was taken at, where pixels are compared at all.
  if (d.odiff !== null && recorded.viewport.w > 0) await d.link.ask({ type: 'viewport', tabId: tab.value.tabId, width: recorded.viewport.w, height: recorded.viewport.h });
  const taken = await d.recorder.take(tab.value.tabId);
  if (!taken.ok) {
    tab.value.close();
    return ok({ session, steps, diffs: [], verified: false, why: `could not verify: ${taken.error}`, pixels: 'no pictures' });
  }
  const { ran, why } = await runSteps(tab.value, recorded);
  const replayed = readSession(await taken.value.done());
  tab.value.close();
  await closeTab(d.link, REPLAY);
  const diffs = diffSessions(recorded, replayed);
  const px = await pixelDiffs(d, String(row.id), recorded, replayed);
  const all = [...diffs, ...px.diffs];
  d.log(`browser: replayed recording ${String(row.id)} (${String(row.steps)} steps) on ${live} — ${String(ran)} ran, ${String(all.length)} diff${all.length === 1 ? '' : 's'}${why === '' ? '' : `; ${why}`}`);
  return ok({ session, steps, diffs: all, verified: why === '', why: why === '' ? '' : `could not verify: ${why}${notReplayed(ran, steps.length)}`, pixels: px.pixels });
};

/** One recording replayed; replays take their turn behind one another, beside reads and goals. */
export const replaySession = (d: ReplayDeps, row: SessionRow, live: string): Promise<Result<Replayed, string>> => inTurn(REPLAY, () => replayOnce(d, row, live));

/** Every recording of the app under `repo`, replayed on it at `live`, newest first. */
export const replayAll = async (d: ReplayDeps, o: { readonly repo: string; readonly live: string }): Promise<readonly Replayed[]> => {
  const out: Replayed[] = [];
  for (const row of d.recorder.sessions(o.live, o.repo)) {
    const r = await replaySession(d, row, o.live);
    if (r.ok) out.push(r.value);
  }
  return out;
};

/** The daemon's replay deps, from its one link and its one recorder — or null in a process with either missing. */
const depsHere = (): ReplayDeps | null => {
  const link = backendFor({ choose: null, profile: null });
  const r = recorder();
  return link === null || r === null ? null : { link, recorder: r, odiff: odiffOn(), log };
};

/** Every recording of the repo's app replayed on it at `live` (a run task's report, `browse-run.ts`): nothing
 *  in a process with no link or no recorder. */
export const replayFor = (repo: string, live: string): Promise<readonly Replayed[]> => {
  const d = depsHere();
  return d === null ? Promise.resolve([]) : replayAll(d, { repo, live });
};

/** `/replay [url]`: the repo's recordings replayed on the app at `url` — where they were recorded, when none is
 *  named — and said, one block a recording. */
export const replayWords = (rest: readonly string[]): { readonly url: string; readonly recording: string } => ({ url: rest.find((word) => word !== 'all' && !/^#\d+$/u.test(word)) ?? '', recording: rest.find((word) => /^#\d+$/u.test(word)) ?? 'all' });

export const recordingChoices = (rows: readonly SessionRow[]): readonly CommandChoice[] => rows.length === 0 ? [] : [
  { value: 'all', label: `All ${String(rows.length)} recordings`, description: 'Run each saved visit for this app.' },
  ...rows.map((r) => ({ value: `#${String(r.id)}`, label: r.href, description: `${String(r.steps)} steps · ${new Date(r.at).toLocaleString()}` })),
];

export const replayChoices = (repo: string, url: string): Result<readonly CommandChoice[], string> => {
  const d = depsHere();
  if (d === null) return err('browser: no recorder in this process');
  return ok(recordingChoices(d.recorder.sessions(url || LOCAL_APP, repo)));
};

export const replaySaidFor = async (rest: readonly string[], repo: string): Promise<string> => {
  const d = depsHere();
  if (d === null) return 'browser: no recorder in this process';
  const words = replayWords(rest);
  const named = words.url === '' ? null : readable(words.url);
  if (named !== null && !named.ok) return named.error;
  const first = named === null ? d.recorder.sessions(LOCAL_APP, repo)[0]?.href : named.value;
  if (first === undefined) return 'no recordings for this repo · /record <url> records every visit to your app as a test';
  const live = new URL(first).origin;
  if (words.recording !== 'all') return replaySelected(d, { repo, live, recording: words.recording });
  const all = await replayAll(d, { repo, live });
  return all.length === 0 ? `no recordings of ${live} for this repo · /record ${live} records every visit as a test` : all.flatMap(replaySaid).join('\n');
};

export const replaySelected = async (d: ReplayDeps, o: { readonly repo: string; readonly live: string; readonly recording: string }): Promise<string> => {
    const selected = d.recorder.sessions(o.live, o.repo).find((r) => `#${String(r.id)}` === o.recording);
    if (selected === undefined) return `recording ${o.recording} is no longer available for this app`;
    const result = await replaySession(d, selected, o.live);
    return result.ok ? replaySaid(result.value).join('\n') : result.error;
};

/** A replay, said: one line, then a line a diff — what `/replay` prints and a report's check carries. */
export const replaySaid = (r: Replayed): readonly string[] => {
  const head = `recording ${String(r.session.id)} · ${String(r.session.steps)} steps · ${r.verified ? (r.diffs.length === 0 ? 'no diffs' : `${String(r.diffs.length)} diff${r.diffs.length === 1 ? '' : 's'}`) : r.why}${r.pixels === 'compared' ? '' : ` · pixels: ${r.pixels}`}`;
  return [head, ...r.diffs.map((d) => `  ${diffSaid(d)}`)];
};
