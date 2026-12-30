// One tab, driven (T5): the browser's hands (`drive/hands.ts`) — opened on a URL in Briefy's own window and
// left until it has loaded (T45: the `loaded` fact, not the quiet after it), read as a tree and as words, handed a batch of steps to run in-page, sent on to
// another URL. What the driver (`drive/drive.ts`) touches the paired Chrome through, and nothing else does:
// every call goes out on the link under an id, the facts the tab pushes are kept in order for the validator,
// and the tree is kept per route so a stale ref is refused before it is sent (`drive/tree.ts`). Every read is
// also a look (T6): what the eye already knows of this site names the refs the page left nameless before the
// planner reads them, and the rest is looked at in the background from here — `named` is where a driver that
// needs one of those answers waits for it, and nowhere else does. A page's frames (T38) are walked here: the
// tree is asked frame by frame and merged (`frames.ts`), the words too, and a program runs in the frame each
// step's ref names — a step by its words, or a check of the page's text, that its frame says is not there is
// asked of the other frames before it is a failure.
import { z } from 'zod';
import { GOAL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import type { Backend } from './backend.js';
import { createEye, namedLines, type Eye, type EyeSeed, type View } from './eye.js';
import { foundIn, refsFor, tabActs, wholeOf, type Reading } from './act.js';
import { openedNative } from './dialogs.js';
import { factSaid, requestOf } from './fact-words.js';
import { arrived, cameBack, createFollow } from './follow.js';
import { debugOn, handsOn, paintAwaited } from './hand-tab.js';
import { pageCode, type PageCode } from './page-code.js';
import { answeredElsewhere, refusal } from './answered-elsewhere.js';
import { framedBox, movedHovers } from './frame-hover.js';
import { capped, elsewhere, segments, wordsMerged, type Words } from './frames.js';
import { inFrame, observationsOf, observationsOn, payingSaid, type Observations } from './observations.js';
import type { ActingHands, FullLook, Look, Ran } from '../drive/hands.js';
import type { RunStep } from '../drive/plan.js';
import { runExtraMs } from '../drive/steps.js';
import { siteOf } from '../drive/scope.js';
import { createTrees, linesOf } from '../drive/tree.js';
import { handStep } from './hand-steps.js';
import { linkVersion } from './link-version.js';
import { isBlank, NUMBERS, step, type Answer, type Box, type Fact, type Ref, type Step } from './protocol.js';
import { captureScreen, counting, cropsOn, landedOn, listenFacts, reach, settled, stopped, TURN_STOPPED, wordsOf as wordsFilled, wrong, type Counted, type Ears } from './read.js';
import type { Image } from '../providers/types.js';

/** The tab's hands, and which tab. */
export type Driven = ActingHands & { readonly tabId: number; readonly screenshot: () => Promise<Result<Image, string>>; readonly code: Pick<PageCode, 'since' | 'runs'> };

/** The page's own steps and the browser's own hands (`hand-steps.ts`), whole — a step of the other hands' grammar
 *  (a `tap`) is the planner's mistake, said. */
const pageSteps = z.array(z.union([step, handStep]));

const TOP = 0, BLANK = 'about:blank';
const CAPS = { refs: NUMBERS.snapshotRefs, chars: NUMBERS.snapshotChars };

export type Link = Backend;

/** A step program's answer as the wire has it: the hands' `Ran` and the facts and the refusal beside it. */
type RunAnswer = Extract<Answer, { of: 'run' }>;

/** The store's logins, read at the fill: the login for the tab's origin, or null. */
export type Secrets = (origin: string) => { readonly username: string; readonly password: string } | null;
const NO_LOGIN = (origin: string): string => `no login is kept for ${origin} — /login ${origin} keeps one, sealed`;

const drivenOn = (link: Counted, ears: Ears, o: Pick<OpenOptions, 'pictures' | 'waiting'> & { readonly tabId: number; readonly url: string; readonly eye: Eye | null; readonly secrets: Secrets | null; readonly log: (line: string) => void; readonly signal?: AbortSignal | undefined }): Driven => {
  // The tab the hands are on: the one opened first, then whichever a click opened (`follow.ts`).
  let tabId = o.tabId;
  const { snapshot, whole, treeFor } = observationsOn(link, () => tabId);
  // A program stays in the tab it was started in, whichever tab the hands go on to.
  const code = pageCode({ tab: () => tabId, debug: (at) => debugOn(link, () => at), waiting: (what) => { o.waiting?.(what); }, signal: o.signal });
  const eye = o.eye, trees = createTrees(), follow = createFollow(ears, o.tabId), said: string[] = [], pictures: string[] = [];
  // Where the tab is: the route its navigate committed, when that was heard before these hands listened — the
  // navigate's own word is the tab's URL before it went, `about:blank` on a new tab (E149, 2026-09-26).
  let url = landedOn(ears, tabId, o.url), linked = linkVersion();
  let view: View = { w: 0, h: 0 };
  /** Every ref a look showed, as it was last shown: one found by its words is acted on as the listed ones are. */
  const known = new Map<string, Ref>();
  /** Hands that answer each act press with the browser's own pointer wherever that shows the user nothing. */
  let pointer: { readonly real?: true } = {}, scripted = true;
  const off = ears.onMore((h) => {
    if (h.tabId !== tabId || h.fact.kind !== 'route') return;
    if (h.frame === undefined) url = h.fact.data.url;
    trees.routed(tabId, h.frame ?? TOP);
  });
  const mine = (): readonly { readonly fact: Fact; readonly frame?: number }[] => ears.heard.filter((h) => follow.visited.has(h.tabId));
  const navigate = async (to: string): Promise<Result<boolean, string>> => {
    const from = ears.heard.length;
    const went = await link.ask({ type: 'navigate', tabId, url: to });
    if (!went.ok) return went;
    if (went.value.of !== 'navigate') return err(wrong(went.value));
    url = went.value.url;
    const quiet = await settled(ears, tabId, { from, ms: GOAL.settleMs, routed: false, signal: o.signal });
    return stopped(o.signal) ? err(TURN_STOPPED) : ok(quiet);
  };
  /** A snapshot as the eye leaves it: the names it already knows patched into the refs and into their lines,
   *  and a look started for whatever is still nameless — nothing awaited (T6, `early`). */
  const eyed = (snap: Extract<Answer, { of: 'snapshot' }>): Extract<Answer, { of: 'snapshot' }> => {
    view = snap.view ?? view;
    // The eye's pictures are cut from the tab it was made on: a tab the hands followed to goes unlooked.
    if (eye === null || tabId !== o.tabId) return snap;
    const refs = eye.seen(siteOf(url), snap.refs, view);
    return { ...snap, refs: [...refs], text: namedLines(linesOf(snap.text), refs).join('\n') };
  };
  /** The page's words, each frame's after them under its iframe's name (T38). */
  const wordsOf = async (refs: readonly { readonly role: string; readonly name: string; readonly holds?: number | undefined }[]): Promise<Result<Words, string>> => {
    const top = await wordsFilled(link, tabId, { signal: o.signal });
    if (!top.ok) return top;
    if (top.value.of !== 'get_text') return err(wrong(top.value));
    const frames: (readonly [string, Words])[] = [];
    for (const r of refs) {
      if (r.role !== 'iframe' || r.holds === undefined) continue;
      const w = await link.ask({ type: 'get_text', tabId, frame: r.holds });
      if (w.ok && w.value.of === 'get_text') frames.push([r.name, w.value]);
    }
    return ok(wordsMerged(top.value, frames));
  };
  /** A tab or a popup a page opened: the hands go to it, as a person's eyes do, once it has loaded. False when the
   *  turn was stopped meanwhile. */
  const followed = async (): Promise<boolean> => {
    const to = follow.opened({ tabId, url });
    if (to === null) return true;
    ({ tabId, url } = to);
    const at = await arrived(ears, to, { ms: GOAL.settleMs, signal: o.signal });
    url = at ?? BLANK;
    said.push(`a new tab opened — the hands are on it: ${at ?? 'it has not said where it is yet, so look again before acting there'}`);
    return !stopped(o.signal);
  };
  /** Whether the tab may be elsewhere than its last commit said. */
  const isUnheard = (snap: { readonly unread?: string | undefined }): boolean => isBlank(url) || snap.unread !== undefined || linked !== linkVersion();
  /** The page read now, its frames with it, and not yet its words. */
  const read = async (): Promise<Result<Reading, string>> => {
    if (!(await followed())) return err(TURN_STOPPED);
    const snap = await whole();
    const back = snap.ok ? null : follow.back();
    // The tab the hands were on closed — a popup done with its sign-in: back on the one that opened it.
    if (!snap.ok && back !== null) {
      said.push(cameBack(snap.error, back));
      ({ tabId, url } = back);
      return read();
    }
    if (!snap.ok) return snap;
    // The page's own word, where no commit was heard, or one may have been missed while the browser was away.
    if (isUnheard(snap.value)) [url, linked] = [snap.value.url ?? BLANK, linkVersion()];
    const page = eyed(snap.value.refs.some((ref) => ref.role === 'iframe') ? capped(snap.value, CAPS) : snap.value), took = trees.took(tabId, page);
    return ok({ look: { ...took, text: '', title: '', where: url, ...wholeOf(page, took.kept), ...(page.unread === undefined ? {} : { unread: true as const }), document: page.document, load: page.load }, tabId, document: page.document, load: page.load, moved: page.moved });
  };
  /** A look handed out: its refs are known from here. */
  const worded = async (l: FullLook): Promise<Result<FullLook, string>> => {
    const words = l.unread === true ? ok({ text: l.kept.lines.join('\n'), title: '' }) : await wordsOf(l.kept.refs);
    if (!words.ok) return words;
    for (const r of l.kept.refs) known.set(r.ref, r);
    return ok({ ...l, text: words.value.text, title: words.value.title });
  };
  /** The rows that hold some words, those past the caps too: the page itself is not read anew by it. */
  const sought = async (find: string): Promise<Result<FullLook, string>> => {
    const now = await read();
    if (!now.ok) return now;
    const got = await whole(find);
    if (!got.ok) return got;
    const rows = capped(got.value, CAPS);
    return worded({ ...now.value.look, kept: { ...now.value.look.kept, refs: rows.refs, lines: linesOf(rows.text) } });
  };
  const look = async (o: { readonly find?: string | undefined } = {}): Promise<Result<FullLook, string>> => {
    if (o.find !== undefined) return sought(o.find);
    const now = await read();
    return now.ok ? worded(now.value.look) : now;
  };
  /** The same screen once the looks started on it have landed (T6): what a step that names a nameless element
   *  waits for, and the only wait the eye ever costs a goal. */
  const named = async (before: Look): Promise<Look> => {
    if (eye === null) return before;
    const refs = await eye.ready(siteOf(url), before.kept.refs);
    const lines = namedLines(before.kept.lines, refs);
    return { ...before, kept: trees.named(tabId, refs, lines) };
  };
  const asRun = (a: Answer): Result<RunAnswer, string> => (a.of === 'run' ? ok(a) : err(wrong(a)));
  /** A `secret` step filled on the wire (T43): the site's kept value in `text`, the word dropped, so the runner
   *  types as it types anything — and only on the origin it was kept for, which the runner checks where it types;
   *  the plan above keeps the word. A site with no login kept stops the program before it runs, with the line that
   *  says how to keep one. */
  const filled = (steps: readonly Step[]): Result<readonly Step[], string> => {
    const origin = siteOf(url);
    const login = steps.some((s) => s.step === 'type' && s.secret !== undefined) ? (o.secrets?.(origin) ?? null) : null;
    const out: Step[] = [];
    for (const s of steps) {
      if (s.step !== 'type' || s.secret === undefined) {
        out.push(s);
        continue;
      }
      if (login === null) return err(NO_LOGIN(origin));
      const { secret, ...rest } = s;
      out.push({ ...rest, text: login[secret], origin });
      o.log(`browser: filled a secret — the kept ${secret} for ${origin}`);
    }
    return ok(out);
  };
  /** One program to one frame's runner: one call on the wire. */
  const told = async (steps: readonly Step[], frame: number, observations: Observations): Promise<Result<RunAnswer, string>> => {
    const wired = filled(steps);
    if (!wired.ok) return ok({ of: 'run', done: 0, error: `step 1 type: ${wired.error}`, facts: [] });
    const ran = await link.ask({ type: 'run', tabId, steps: [...wired.value], ...pointer, ...(frame === TOP ? {} : { frame }), ...inFrame(observations, frame) }, { extraMs: runExtraMs(steps) });
    return ran.ok ? asRun(ran.value) : ran;
  };
  /** Whether a run ended on a native box (T40): answered short of its steps with nothing wrong, a box heard since. */
  const boxed = (ran: RunAnswer, asked: number, since: number): boolean => ran.error === '' && ran.done < asked && openedNative(ears.heard.slice(since).map((h) => h.fact));
  /** The frames a tree lists, the top first: where a step its own frame does not have may be. */
  const framesIn = (refs: readonly Ref[]): readonly number[] => [TOP, ...refs.flatMap((r) => (r.role === 'iframe' && r.holds !== undefined ? [r.holds] : []))];
  /** A step its frame said is not there (T38: one by its words, a check of the page's text), tried in each
   *  other frame the last tree lists — and then in any frame the page lists now that it did not: a frame still
   *  on its way when the page was read had no number then (the cross-site frame E121 reads, at load 40–80:
   *  2026-10-13). The frame that ran it, or null when none did. */
  const elsewhereIn = async (s: Step, frame: number, observations: Observations): Promise<{ readonly frame: number; readonly ran: RunAnswer } | null> => {
    const tried = new Set([frame]);
    const tryIn = async (frames: readonly number[]): Promise<{ readonly frame: number; readonly ran: RunAnswer } | null> => {
      for (const other of frames.filter((f) => !tried.has(f))) {
        tried.add(other);
        const ran = await told([s], other, observations);
        if (ran.ok && ran.value.error === '') return { frame: other, ran: ran.value };
      }
      return null;
    };
    const known = await tryIn(framesIn(trees.last(tabId)?.refs ?? []));
    if (known !== null) return known;
    const now = await snapshot();
    return now.ok ? tryIn(framesIn(now.value.refs)) : null;
  };
  const isThrough = (ran: RunAnswer): boolean => ran.error === '' && ran.untrusted === undefined;
  /** A program run frame by frame (T38), as one: the steps cut into runs by the frame their refs name, each
   *  run's count and facts added up, a stop at the first failure — unless the step is one another frame may
   *  have, and one does. `from` is the frame a first step with no ref runs in. A native box (T40) ends the
   *  batch: a run the backend answered short of its steps with nothing wrong is the act that opened one, and
   *  the rest waits for the screen to be read again. */
  const runFrom = async (steps: readonly Step[], from: number, observations: Observations): Promise<Result<RunAnswer, string>> => {
    let done = 0, frame = from;
    const facts: Fact[] = [], hover = movedHovers();
    while (done < steps.length) {
      const seg = segments(steps.slice(done), frame)[0];
      if (seg === undefined) break;
      frame = seg.frame;
      const before = ears.heard.length;
      const ran = await told(seg.steps, frame, observations);
      if (!ran.ok) return ran;
      facts.push(...ran.value.facts);
      done += hover.ran(seg.steps, ran.value.done);
      if (boxed(ran.value, seg.steps.length, before)) return ok({ of: 'run', done, error: '', facts });
      if (isThrough(ran.value)) continue;
      const failed = seg.steps[ran.value.done];
      const moved = failed !== undefined && elsewhere(failed, ran.value.error) ? await elsewhereIn(failed, frame, observations) : null;
      if (moved === null) return ok(hover.held(refusal({ ...ran.value, done, facts, error: ran.value.error.replace(/^step \d+/u, `step ${String(done + 1)}`), ...(ran.value.untrusted === undefined ? {} : { untrusted: done - ran.value.done + ran.value.untrusted }) }, { frame, since: before })));
      frame = moved.frame;
      facts.push(...moved.ran.facts);
      done += hover.moved(failed, moved.ran, { at: done, frame });
    }
    return ok(hover.held({ of: 'run', done, error: '', facts }));
  };
  /** The box of the element a step named, while the page still has it: where a real press goes. */
  const boxAt = (steps: readonly Step[], at: number): Box | null => {
    const stopped = steps[at], ref = stopped !== undefined && 'ref' in stopped && typeof stopped.ref === 'string' ? stopped.ref : '';
    if (ref === '') return null;
    const found = trees.resolve(tabId, ref);
    return found.ok ? found.value.box : null;
  };
  const pressBox = async (steps: readonly Step[], stopped: RunAnswer, at: number, observations: Observations): Promise<Result<Box | null, string>> => {
    const step = steps[at], ref = step !== undefined && 'ref' in step ? step.ref : undefined;
    const moved = await paintAwaited(link, tabId, step);
    if (ref === undefined || (!moved && observations[ref] === undefined)) return ok(moved ? null : stopped.box ?? boxAt(steps, at));
    const fresh = await treeFor(ref, observations);
    if (!fresh.ok) return fresh;
    const found = fresh.value.refs.find((row) => row.ref === ref);
    return found === undefined ? err(`${ref} changed since it was read: the bound target is no longer present`) : ok(found.box);
  };
  const fallbackStopped = (steps: readonly Step[], stopped: RunAnswer, at: number, why: string): RunAnswer => ({ ...stopped, error: `step ${String(at + 1)} ${steps[at]?.step ?? 'click'}: ${why}; native fallback was not dispatched` });
  /** A click the page never answered, pressed for real (T6 row 3): the browser itself presses that element's
   *  centre — `isTrusted` and all — and the program runs again from the step after it, which is the step that
   *  failed. A hover the page never answered (T41) is the pointer moved there for real, the same way. Once per
   *  program, and only while the tree still has the element: a second refusal is the ladder's business (D8),
   *  not a loop here. */
  const pressed = async (steps: readonly Step[], stopped: RunAnswer, at: number, observations: Observations): Promise<Result<RunAnswer, string>> => {
    const box = (await framedBox(stopped, steps[at], whole)) ?? (await pressBox(steps, stopped, at, observations));
    // A synthetic click may already have run: preserve its completed prefix, never imply it can be replayed.
    if (!box.ok) return ok(fallbackStopped(steps, stopped, at, box.error));
    if (box.value === null) return ok(stopped);
    const press = await link.ask({ type: 'press', tabId, box: box.value, ...(steps[at]?.step === 'hover' ? { hover: true } : {}) });
    if (!press.ok) return press;
    if (press.value.of !== 'press') return err(wrong(press.value));
    if (!press.value.trusted) return ok(stopped);
    scripted = false;
    return onward(steps, stopped, at + 1, observations);
  };
  /** The program from the step after the press. On a door where every click is the browser's own (T44) the next
   *  click is refused the same way, by design: pressed too, and the next — each press moves `done` on, so this
   *  ends with the program. */
  const onward = async (steps: readonly Step[], stopped: RunAnswer, done: number, observations: Observations): Promise<Result<RunAnswer, string>> => {
    const rest = steps.slice(done);
    if (rest.length === 0) return ok({ of: 'run', done, error: '', facts: stopped.facts });
    const on = await runFrom(rest, TOP, observations);
    if (!on.ok) return on;
    const whole = rebased(on.value, done, stopped.facts);
    return whole.real === true && whole.untrusted !== undefined ? pressed(steps, whole, whole.untrusted, observations) : ok(whole);
  };
  /** The rest's answer as the whole program's: its counts moved past the press, its facts after the first part's. */
  const rebased = (on: RunAnswer, done: number, facts: readonly Fact[]): RunAnswer => ({ ...on, done: done + on.done, facts: [...facts, ...on.facts], ...(on.untrusted === undefined ? {} : { untrusted: done + on.untrusted }) });
  /** The page's runner on a run of its own steps, a click it ignored pressed for real (T6 row 3). */
  const onPage = async (steps: readonly Step[], observations: Observations): Promise<Result<RunAnswer, string>> => {
    // A dialog step has the extension attach to hear the box (T40): the attach is the goal's, dropped at `close`.
    const ran = await runFrom(steps, TOP, observations);
    if (!ran.ok || ran.value.untrusted === undefined) return ran;
    return (await answeredElsewhere(steps, ran.value, ran.value.untrusted, { tabId, heard: ears.heard, frames: () => framesIn(trees.last(tabId)?.refs ?? []), tried: (s, f) => told([s], f, observations), onward: (from, f) => runFrom(steps.slice(from), f, observations) })) ?? pressed(steps, ran.value, ran.value.untrusted, observations);
  };
  const readFor = (basis?: Look): readonly Ref[] => basis?.kept.refs ?? trees.last(tabId)?.refs ?? [];
  const run = async (asked: readonly RunStep[], basis?: Look): Promise<Result<Ran, string>> => made(asked, readFor(basis));
  const made = async (asked: readonly RunStep[], refs: readonly Ref[]): Promise<Result<RunAnswer, string>> => {
    const steps = pageSteps.safeParse(payingSaid(refs, asked));
    if (!steps.success) return err(`browser: a step the page cannot run — ${asked.find((x) => !pageSteps.element.safeParse(x).success)?.step ?? 'unknown'}`);
    const observations = observationsOf(refs, asked);
    // Each invocation owns its bindings, including hand-created snapshots and off-screen geometry rereads.
    const hands = handsOn({ link, tabId: () => tabId, code: code.run, find: async (text) => foundIn(await whole(text), text, known), pictures: o.pictures, view: () => view, say: (line) => { said.push(line); }, keep: (path) => { pictures.push(path); }, tree: (ref) => treeFor(ref, observations), onPage: (page) => onPage(page, observations) });
    const ran = await hands.run(steps.data);
    if (stopped(o.signal)) return err(TURN_STOPPED);
    return (await followed()) ? ran : err(TURN_STOPPED);
  };
  const act = tabActs({
    read,
    worded: async (l) => { const words = await worded(l); return words.ok ? words.value : l; },
    send: (steps, basis, now) => {
      [pointer, scripted] = [{ real: true }, true];
      return made(steps, refsFor(known, basis, now));
    },
    wait: (w, frame) => runFrom([w], frame, {}),
    navigate,
    heard: () => ears.heard.length,
    since: (from) => ears.heard.slice(from).filter((h) => follow.visited.has(h.tabId)).map((h) => h.fact),
    said, pictures,
    scripted: () => scripted, code: () => code.since('act'),
  });
  return {
    act, code, tabId,
    screenshot: () => captureScreen(link, tabId),
    where: () => url,
    navigate,
    look,
    run,
    facts: () => [...mine().map((h) => factSaid(h.fact, h.frame)), ...said],
    requests: () => mine().flatMap((h) => { const r = requestOf(h.fact); return r === null ? [] : [r]; }),
    downloaded: () => mine().flatMap((h) => (h.fact.kind === 'download' && h.fact.data.path !== undefined ? [h.fact.data.path] : [])),
    reportsFiles: () => link.reportsFiles?.() === true, pictures: () => pictures,
    named,
    calls: link.made, awayMs: () => link.awayMs?.() ?? 0,
    close: () => {
      off();
      ears.off();
      // The debugger a real press attached lasts the goal and no longer — the bar across the user's own tab
      // goes with it (T6 row 3) — and so does the one that woke a hidden tab of Briefy's (the extension's
      // `awake.ts`), which the extension makes on its own: the drop is sent whatever this goal did. The tab stays
      // (T42): it is the caller's for as long as the caller is — a person sees where the goal ended — and
      // `closeTab` shuts it.
      for (const visited of follow.visited) void link.release(visited).catch(() => undefined);
      follow.off();
    },
  };
};

/** The caller's tab shut (T42): a task's at its end, a replay's; the front's stays, and the own Chrome with it, for the daemon's life. */
export const closeTab = (link: Link, caller: string): Promise<Result<Answer, string>> => link.ask({ type: 'close', caller });

/** A tab on the URL — the caller's own in Briefy's window (T42) — settled or given up on. The eye (T6) is built
 *  here because this is where the tab is: the looks are cut out of that tab's own picture. */
/** What a tab is opened with: the eye's seed (T6), the caller whose tab it is (T42), and the store's logins
 *  (T43) — the hand that fills a `secret` step reads them, and nothing else does. */
export type OpenOptions = { readonly seed?: EyeSeed | null; readonly caller?: string; /** Where this caller's pictures are kept. */ readonly pictures?: string | undefined; readonly secrets?: Secrets | null; /** The daemon's log: a secret filled is said, as that and nothing more. */ readonly log?: (line: string) => void; /** The person asked to watch: the tab comes to the front of their screen. */ readonly show?: boolean; /** Told what the hands wait for where that is not their own next step. */ readonly waiting?: ((said: string) => void) | undefined; readonly signal?: AbortSignal | undefined };
const handsFor = (link: Counted, ears: Ears, page: Extract<Answer, { readonly of: 'navigate' }>, o: OpenOptions): Driven => {
  const seed = o.seed ?? null;
  const eye = seed === null ? null : createEye({ ...seed, crops: cropsOn(link, page.tabId) });
  return drivenOn(link, ears, { tabId: page.tabId, url: page.url, eye, pictures: o.pictures, secrets: o.secrets ?? null, log: o.log ?? (() => undefined), waiting: o.waiting, signal: o.signal });
};
export const openTab = async (backend: Link, url: string, o: OpenOptions = {}): Promise<Result<Driven, string>> => {
  const link = counting(backend, o.signal);
  const ears = listenFacts(link), caller = o.caller ?? '';
  const went = await reach(link, url, { caller, show: o.show === true, signal: o.signal });
  if (!went.ok) {
    ears.off();
    return went;
  }
  if (went.value.of !== 'navigate') {
    ears.off();
    return err(wrong(went.value));
  }
  const tab = handsFor(link, ears, went.value, o);
  await settled(ears, tab.tabId, { from: 0, ms: GOAL.settleMs, routed: false, signal: o.signal });
  const left = await tab.code.since('goal');
  if (stopped(o.signal)) { tab.close(); return err(TURN_STOPPED); }
  return ok({ ...tab, ...(left === null ? {} : { left }) });
};
