// An app on a phone, driven (T22): the device's hands (`drive/hands.ts`) — the app brought to the front and
// left until its screen is still, read as a tree and as words, handed a program to run act by act (`run.ts`),
// sent to a URL. Every read of the tree is also the facts (`facts.ts`): what moved since the read before is
// pushed to the ledger the validator reads, and a `screen` fact makes every ref from before it stale
// (`tree.ts`), never guessed at; what the app logs to Metro, when Metro is up, is a fact too (`metro.ts`). The
// app stays in front when the hands close — a phone keeps its apps open.
import { refOfLine } from '../browser/frames.js';
import { pictureInto } from '../browser/pixels.js';
import { GOAL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { countedCalls } from '../drive/clock.js';
import type { ActingHands, FullLook } from '../drive/hands.js';
import { phoneActs } from './act.js';
import { createTrees, fingerprint, linesOf, type Snapshot } from '../drive/tree.js';
import type { Eye } from './eye.js';
import { factsBetween, factSaid, screenOf, type Screen } from './facts.js';
import { listenMetro } from './metro.js';
import type { Platform } from './platform.js';
import { IDLE_MS, type Device, type DeviceFact } from './protocol.js';
import { runSteps } from './run.js';
import { createRefs, wordsOf, type Refs } from './tree.js';

/** One read: the screen, its refs as of now as a snapshot, its fingerprint, when it began and when it was done. */
export type Read = Screen & { readonly snapshot: Snapshot; readonly fingerprint: string; readonly at: number; readonly done: number };

/** What the runner works on: a fresh read, the refs, the platform, the eye, and the ledger. */
export type Reader = {
  readonly device: Device;
  readonly app: string;
  readonly platform: Platform;
  readonly refs: Refs;
  readonly eye: Eye;
  /** The screen as it is now, kept as a file and said. */
  readonly picture: () => Promise<Result<string, string>>;
  readonly heard: readonly DeviceFact[];
  readonly push: (f: DeviceFact) => void;
  readonly read: () => Promise<Result<Read, string>>;
  /** The last read, when it is fresh — younger than `IDLE_MS` and nothing done to the screen since — else a new one. */
  readonly fresh: () => Promise<Result<Read, string>>;
  /** The last read, whatever came since. */
  readonly latest: () => Read | null;
  /** The screen was acted on: the last read is no longer what it shows. */
  readonly touched: () => void;
  /** Until the screen has been the same for `IDLE_MS`, or `ms` pass: true when it went still; a crash is the error. */
  readonly settled: (ms: number) => Promise<Result<boolean, string>>;
};

export type OpenDeps = { readonly device: Device; readonly platform: Platform; readonly app: string; readonly eye: Eye; /** Where the pictures this caller's goals take are kept. */ readonly pictures?: string | undefined; /** The caller's stop: no step starts after it. */ readonly signal?: AbortSignal | undefined; readonly log: (line: string) => void };

const ID = 1;

const readerOn = (d: OpenDeps, began: number): Reader => {
  const refs = createRefs();
  const heard: DeviceFact[] = [];
  let last: Screen | null = null;
  const push = (f: DeviceFact): void => {
    heard.push(f);
  };
  const crashed = async (): Promise<string | null> => {
    const up = await d.platform.running(d.app);
    if (up.ok && up.value) return null;
    const line = (await d.platform.crash(d.app, began)) ?? 'the app is no longer running';
    push({ kind: 'crash', data: { app: d.app, text: line } });
    return line;
  };
  let latest: Read | null = null, isTouched = false;
  const read = async (): Promise<Result<Read, string>> => {
    const at = Date.now();
    const nodes = await d.platform.tree();
    if (!nodes.ok) return nodes;
    const screen = screenOf(nodes.value);
    const facts = factsBetween(last, screen);
    if (last !== null && screen.app !== last.app) {
      const crash = await crashed();
      if (crash !== null) return err(crash);
    }
    if (facts.some((f) => f.kind === 'screen')) refs.moved();
    for (const f of facts) push(f);
    last = screen;
    const snapshot = refs.snapshot(nodes.value);
    latest = { ...screen, snapshot, fingerprint: fingerprint(linesOf(snapshot.text)), at, done: Date.now() };
    isTouched = false;
    return ok(latest);
  };
  const fresh = (): Promise<Result<Read, string>> => (latest !== null && !isTouched && Date.now() - latest.done < IDLE_MS ? Promise.resolve(ok(latest)) : read());
  const touched = (): void => {
    isTouched = true;
  };
  const settled = async (ms: number): Promise<Result<boolean, string>> => {
    const until = Date.now() + ms;
    let first: Read | null = null;
    while (Date.now() < until) {
      const now = await read();
      if (!now.ok) return now;
      // A tree with no application in it is a launch still under way — the splash, a window not yet up — and
      // not a screen that is still.
      if (now.value.app === '' || now.value.fingerprint !== first?.fingerprint) {
        first = now.value.app === '' ? null : now.value;
        continue;
      }
      // The same tree at the first read's start and the second's end: still for that long, two reads.
      if (now.value.done - first.at >= IDLE_MS) {
        push({ kind: 'idle', data: { ms: now.value.done - first.at } });
        return ok(true);
      }
    }
    return ok(false);
  };
  const picture = async (): Promise<Result<string, string>> => {
    const kept = await pictureInto(d.pictures, async () => { const shot = await d.platform.screenshot(); return shot.ok ? ok({ mediaType: 'image/png', data: shot.value.toString('base64') }) : shot; });
    if (kept.ok) push({ kind: 'picture', data: { path: kept.value } });
    return kept;
  };
  return { device: d.device, app: d.app, platform: d.platform, refs, eye: d.eye, picture, heard, push, read, fresh, latest: () => latest, touched, settled };
};

/** The launched app still, and in front: a screen can be still and another app's — the launcher's, for the
 *  moment before the app's window is up and the tree says so — so the front is asked once the screen is still,
 *  and read again while it is someone else's, `GOAL.settleMs` in all. */
const inFront = async (d: OpenDeps, r: Reader): Promise<Result<boolean, string>> => {
  const until = Date.now() + GOAL.settleMs;
  while (Date.now() < until) {
    const still = await r.settled(until - Date.now());
    if (!still.ok || !still.value) return still;
    const front = await d.platform.front();
    if (front.ok && front.value === d.app) return ok(true);
  }
  return ok(false);
};

/** The hands on the app: brought to the front, then the first still screen — or `GOAL.settleMs`, said. */
export const openApp = async (o: OpenDeps): Promise<Result<ActingHands, string>> => {
  const began = Date.now();
  // Every call to the device counted (T49): the platform's every method is one.
  let made = 0, touches = 0;
  const counted = countedCalls(o.platform, () => { made += 1; });
  /** The calls that put input on the screen, counted: whether an act that broke off had begun. */
  const touching = <A extends readonly unknown[], R>(call: (...a: A) => R) => (...a: A): R => { touches += 1; return call(...a); };
  const d: OpenDeps = { ...o, platform: { ...counted, tap: touching(counted.tap), swipe: touching(counted.swipe), text: touching(counted.text), key: touching(counted.key), clear: touching(counted.clear), button: touching(counted.button) } };
  const launched = await d.platform.launch(d.app);
  if (!launched.ok) return err(`device: ${d.app} did not launch — ${launched.error}`);
  const r = readerOn(d, began);
  const trees = createTrees();
  const quiet = await listenMetro(r.push);
  const still = await inFront(d, r);
  if (!still.ok) return still;
  if (!still.value) d.log(`device: ${d.app} never went still in front; read as it stands`);
  const read = async (): Promise<Result<FullLook, string>> => {
    const heardBefore = r.heard.length;
    const now = await r.read();
    if (!now.ok) return now;
    for (const f of r.heard.slice(heardBefore)) if (f.kind === 'screen') trees.routed(ID);
    const took = trees.took(ID, now.value.snapshot);
    return ok({ all: took.kept.lines, fields: took.kept.refs.flatMap(({ ref, role, name, value }) => (value === undefined ? [] : [{ ref, role, name, value }])), kept: took.kept, diff: took.diff, text: wordsOf(now.value.nodes), title: now.value.view, where: `${d.app} · ${now.value.view}` });
  };
  const look: ActingHands['look'] = async ({ find } = {}) => {
    const now = await read(), sought = find?.trim().toLowerCase();
    if (!now.ok || sought === undefined) return now;
    const lines = now.value.kept.lines.filter((l) => l.toLowerCase().includes(sought)), refs = new Set(lines.map(refOfLine));
    return ok({ ...now.value, kept: { ...now.value.kept, lines, refs: now.value.kept.refs.filter((x) => refs.has(x.ref)) } });
  };
  const navigate = async (url: string): Promise<Result<boolean, string>> => {
    const went = await d.platform.openUrl(url);
    return went.ok ? r.settled(GOAL.settleMs) : went;
  };
  const pictures = (): readonly string[] => r.heard.flatMap((f) => (f.kind === 'picture' ? [f.data.path] : []));
  const act = phoneActs({
    look: read, navigate, pictures, heard: r.heard, settled: r.settled,
    now: () => r.latest() ?? { app: '', nodes: [] },
    send: async (steps) => {
      const before = touches, ran = await runSteps(r, steps, d.signal);
      if (ran.ok) return ok({ error: ran.value.error, sent: touches > before });
      return touches > before ? ran : ok({ error: ran.error, sent: false });
    },
    text: async (value, timeoutMs) => {
      const ran = await runSteps(r, [{ step: 'wait', signal: 'text', value, timeoutMs }], d.signal);
      return ran.ok ? ok(ran.value.error) : ran;
    },
  });
  return ok({
    act,
    where: () => d.app,
    navigate,
    look,
    run: (steps) => runSteps(r, steps, d.signal),
    facts: () => r.heard.map(factSaid),
    pictures,
    calls: () => made,
    close: quiet,
  });
};
