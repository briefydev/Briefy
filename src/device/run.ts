// A step program on a phone (T22, D5 "ship the plan"): the daemon runs it act by act over the channel — one
// `idb`/`adb` call a step — and stops at the first failure with how many steps were done and why, the way the
// in-page runner does. Every act names its element by ref or by words; a tap lands on the element's centre. A
// `wait` is the tree read again until the signal — the screen moved, the screen still for `IDLE_MS`, words on
// it — for `timeoutMs` at most, never a sleep; an `expect` reads a fact off the screen now. On a screen with no
// named element the eye is asked for the point, once (`eye.ts`). A crash is not a failed step but the end: the
// run answers with the crash line, and the goal stops there with it as the why.
import { err, ok, type Result } from '../core/result.js';
import type { Ran } from '../drive/hands.js';
import type { RunStep } from '../drive/plan.js';
import { WAIT_DEFAULT_MS } from '../drive/steps.js';
import { NO_EYE } from './eye.js';
import type { Read, Reader } from './hands.js';
import type { Ref } from '../browser/protocol.js';
import type { Point } from './platform.js';
import type { DeviceStep } from './protocol.js';
import { centre, findNamed, treeless } from './tree.js';

type Target = { readonly ref?: string | undefined; readonly name?: string | undefined; readonly role?: string | undefined };
type Found = { readonly point: Point; readonly value: string };
type Wait = Extract<DeviceStep, { step: 'wait' }>;
type Expect = Extract<DeviceStep, { step: 'expect' }>;
type Act = Exclude<DeviceStep, Wait | Expect | { step: 'picture' }>;
/** How far a swipe goes across the screen: a third of it, the thumb's stroke. */
const STROKE = 3;
const HALF = 2;
/** A text typed, read back, and typed once more at most. */
const TYPE_TRIES = 2;

/** By ref, off the last read: gone after the screen moved during this run is stale; gone otherwise is not there. */
const byRef = (r: Reader, ref: string, from: number): Result<Found, string> => {
  const found = r.refs.boxOf(ref);
  if (found !== null) return ok({ point: centre(found.box), value: found.value ?? '' });
  return err(r.heard.slice(from).some((f) => f.kind === 'screen') ? `${ref} is stale: the screen moved since` : `no element ${ref} on this screen`);
};

/** The element by its words once the keyboard is put away, or null: the keyboard covered it, or it is not there. */
const uncovered = async (r: Reader, name: string, role: string | undefined): Promise<Ref | null> => {
  if (!(await r.platform.hideKeyboard()).ok) return null;
  const again = await r.read();
  return again.ok ? findNamed(r.refs.last(), name, role) : null;
};

/** By the words, off the last read — and off a read with the keyboard put away when it was up and hid the
 *  element, the way a person dismisses it to reach what it covers; on a screen with no named element, by the
 *  eye — once. */
const byWords = async (r: Reader, now: Read, name: string, role: string | undefined): Promise<Result<Found, string>> => {
  const named = findNamed(r.refs.last(), name, role) ?? (now.keyboard ? await uncovered(r, name, role) : null);
  if (named !== null) return ok({ point: centre(named.box), value: named.value ?? '' });
  if (!treeless(now.nodes)) return err(`no element called "${name}" on this screen`);
  const shot = await r.platform.screenshot();
  if (!shot.ok) return shot;
  const seen = await r.eye(name, { png: shot.value, screen: r.device.screen });
  return seen === null ? err(NO_EYE) : ok({ point: seen, value: '' });
};

/** The element a step names, as a point, with what a field holds — for a `type` that replaces it: by its ref
 *  while the screen has it, else by its words when the step carries them (a step the ladder patched, D8's
 *  text match), else the ref's own error. */
const find = (r: Reader, now: Read, t: Target, from: number): Promise<Result<Found, string>> => {
  const byTheRef = t.ref === undefined ? null : byRef(r, t.ref, from);
  if (byTheRef?.ok === true) return Promise.resolve(byTheRef);
  if (t.name !== undefined) return byWords(r, now, t.name, t.role);
  return Promise.resolve(byTheRef ?? err('no element named'));
};

/** Where a swipe ends: a third of the screen from where it starts, in the direction. */
const stroke = (from: Point, screen: { readonly w: number; readonly h: number }, dir: 'up' | 'down' | 'left' | 'right'): Point => {
  const dx = Math.round(screen.w / STROKE);
  const dy = Math.round(screen.h / STROKE);
  const moved: Record<typeof dir, Point> = { up: { x: from.x, y: from.y - dy }, down: { x: from.x, y: from.y + dy }, left: { x: from.x - dx, y: from.y }, right: { x: from.x + dx, y: from.y } };
  return moved[dir];
};

const has = (words: string, value: string): boolean => words.toLowerCase().includes(value.toLowerCase());
const countOf = (now: Read, name: string): number => now.nodes.filter((n) => n.name.toLowerCase() === name.toLowerCase()).length;
const textOn = (now: Read, value: string): boolean => now.nodes.some((n) => has(n.name, value) || has(n.value ?? '', value));

const dialogHolds = (now: Read, value: string): boolean => (value === 'closed' ? now.dialog === null : now.dialog !== null && (value === 'open' || has(now.dialog, value)));

/** Whether a fact holds on the screen as read. */
const holds = (r: Reader, now: Read, e: Expect): boolean => {
  switch (e.fact) {
    case 'screen':
      return has(`${now.app} ${now.view}`, e.value);
    case 'text':
      return textOn(now, e.value);
    case 'dialog':
      return dialogHolds(now, e.value);
    case 'count': {
      const n = countOf(now, e.value);
      r.push({ kind: 'count', data: { name: e.value, n } });
      return e.n === undefined ? n > 0 : n === e.n;
    }
    case 'keyboard':
      return now.keyboard === (e.value !== 'down');
  }
};

/** Whether a wait's signal has come: a screen moved to since the act, or the words on the screen now. */
const came = (r: Reader, now: Read, w: Wait, since: number): boolean => {
  const value = w.value ?? '';
  if (w.signal === 'screen') return r.heard.slice(since).some((f) => f.kind === 'screen' && has(`${f.data.app} ${f.data.view}`, value));
  return textOn(now, value);
};

/** Until the signal, reading the screen again each time — or `ms` pass. `since` is where the facts stood
 *  before the last act: a screen the act moved to counts for the wait after it. */
const wait = async (r: Reader, w: Wait, since: number): Promise<string | null> => {
  const ms = w.timeoutMs ?? WAIT_DEFAULT_MS;
  const said = `${w.signal}${w.value === undefined ? '' : ` ${w.value}`} did not come within ${String(ms)} ms`;
  if (w.signal === 'idle') {
    const still = await r.settled(ms);
    return still.ok ? (still.value ? null : said) : still.error;
  }
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const now = await r.read();
    if (!now.ok) return now.error;
    if (came(r, now.value, w, since)) return null;
  }
  return said;
};

/** One step's standing: the reader, the screen as read for it, and where the facts stood when the run began. */
type On = { readonly r: Reader; readonly now: Read; readonly from: number };

/** What the field holds once the words have landed: read again until it holds the text — a keyboard's text
 *  arrives a moment after it is sent — or `TEXT_LANDS_MS` pass; the last value read, either way. */
const TEXT_LANDS_MS = 1500;
const holdsNow = async (r: Reader, t: Target, from: number, text: string): Promise<string> => {
  const until = Date.now() + TEXT_LANDS_MS;
  let held = '';
  while (Date.now() < until) {
    const now = await r.read();
    const again = now.ok ? await find(r, now.value, t, from) : null;
    held = again?.ok === true ? again.value.value : '';
    if (held.toLowerCase() === text.toLowerCase()) break;
  }
  return held;
};

/** A field's words replaced: the field tapped, what it holds struck out, the text typed — then read back, and
 *  typed once more when a key was lost on the way (a field's first render on focus drops keys; the second
 *  try lands on a warm one). Case is the app's own: a field that capitalises a sentence still holds the words. */
const typed = async (o: On, t: Target, found: Found, text: string): Promise<Result<string, string>> => {
  const r = o.r;
  const tapped = await r.platform.tap(found.point);
  if (!tapped.ok) return tapped;
  let held = found.value;
  for (let attempt = 0; attempt < TYPE_TRIES; attempt += 1) {
    if (held !== '') {
      const cleared = await r.platform.clear(held.length);
      if (!cleared.ok) return cleared;
    }
    const wrote = await r.platform.text(text);
    if (!wrote.ok) return wrote;
    held = await holdsNow(r, t, o.from, text);
    if (held.toLowerCase() === text.toLowerCase()) return ok('');
  }
  return err(`typed "${text}", the field holds "${held}"`);
};

const swiped = async (o: On, s: Extract<Act, { step: 'swipe' }>): Promise<Result<string, string>> => {
  const screen = o.r.device.screen;
  const start = s.ref === undefined && s.name === undefined ? ok<Found>({ point: { x: Math.round(screen.w / HALF), y: Math.round(screen.h / HALF) }, value: '' }) : await find(o.r, o.now, s, o.from);
  return start.ok ? o.r.platform.swipe(start.value.point, stroke(start.value.point, screen, s.dir ?? 'up')) : start;
};

/** One act on the platform, by its verb. */
const ACTS: { readonly [K in Act['step']]: (o: On, s: Extract<Act, { step: K }>) => Promise<Result<string, string>> } = {
  tap: async (o, s) => {
    const found = await find(o.r, o.now, s, o.from);
    return found.ok ? o.r.platform.tap(found.value.point) : found;
  },
  type: async (o, s) => {
    const found = await find(o.r, o.now, s, o.from);
    return found.ok ? typed(o, s, found.value, s.text) : found;
  },
  key: (o, s) => o.r.platform.key(s.text),
  swipe: swiped,
};

const acted = async (o: On, s: Act): Promise<string | null> => {
  const done = await (s.step === 'tap' ? ACTS.tap(o, s) : s.step === 'type' ? ACTS.type(o, s) : s.step === 'key' ? ACTS.key(o, s) : ACTS.swipe(o, s));
  return done.ok ? null : done.error;
};

/** The phone's own steps, and none of the page's: a `click` is what a planner told the page's words would say. */
const PAGE_ONLY: ReadonlySet<string> = new Set(['click', 'scroll', 'select', 'route', 'quiet', 'selector']);
const isDeviceStep = (s: RunStep): s is DeviceStep => !PAGE_ONLY.has(s.step) && !(s.step === 'wait' && PAGE_ONLY.has(s.signal)) && !(s.step === 'expect' && PAGE_ONLY.has(s.fact));

const CRASH = /^the app crashed|^the app is no longer running/u;

/** One step: what went wrong, or null. An act or a check reads the screen as it is now — the last read when
 *  it is fresh, so a check right after a wait costs no read — and an act marks the screen touched. */
const oneStep = async (r: Reader, s: Exclude<DeviceStep, { step: 'picture' }>, since: number, from: number): Promise<string | null> => {
  if (s.step === 'wait') return wait(r, s, since);
  const now = await r.fresh();
  if (!now.ok) return now.error;
  if (s.step === 'expect') return holds(r, now.value, s) ? null : `expected ${s.fact} ${s.value}${s.n === undefined ? '' : ` ×${String(s.n)}`}, and it does not hold`;
  r.touched();
  return acted({ r, now: now.value, from }, s);
};

const stopped = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/** The program, act by act, to its end or its first failure — or the crash, which is the run's own error. A stop ends it
 *  before the next step, which is then not one that may have run. */
export const runSteps = async (r: Reader, steps: readonly RunStep[], signal?: AbortSignal): Promise<Result<Ran, string>> => {
  let done = 0;
  const from = r.heard.length;
  let since = from;
  for (const s of steps) {
    if (stopped(signal)) return ok({ done, error: `step ${String(done + 1)} ${s.step}: the goal was stopped before it`, needsObservation: true });
    if (s.step === 'picture') {
      const taken = await r.picture();
      // A picture is what was asked for, not a way to it: no other plan makes up for one, so the goal ends here.
      if (!taken.ok) return err(`picture: ${taken.error}`);
      done += 1;
      continue;
    }
    const failed = isDeviceStep(s) ? await oneStep(r, s, since, from) : 'not a step a phone runs';
    if (failed !== null) return CRASH.test(failed) ? err(failed) : ok({ done, error: `step ${String(done + 1)} ${s.step}: ${failed}` });
    if (s.step !== 'wait' && s.step !== 'expect') since = r.heard.length;
    done += 1;
  }
  return ok({ done, error: '' });
};
