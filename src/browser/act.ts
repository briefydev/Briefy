// A batch of acts, each answered (`drive/hands.ts` `ActingHands`): the page is read right before an act and right after
// the wait that follows it, and what the two reads differ in is what the act did — never a reading of what that means.
// Input goes out once: an act that broke off after its input is `unknown`, and nothing here sends it again. The tab's
// own hands (`execute.ts`) make the act, whichever browser it is in; what a page cannot say of itself (a picture drawn
// on a canvas) is said as not known.
import { ok, type Result } from '../core/result.js';
import { paysOf } from '../drive/gate.js';
import type { Acted, ActEvent, ActStep, FullLook, Outcome, Receipt } from '../drive/hands.js';
import type { RunStep } from '../drive/plan.js';
import { isPress } from '../drive/simulate.js';
import { diffTrees } from '../drive/tree.js';
import { frameOf, refOfLine } from './frames.js';
import { isHand } from './hand-steps.js';
import { namedLines } from './eye.js';
import type { Answer, Fact, Ref, Step } from './protocol.js';

type Moved = Extract<Answer, { of: 'snapshot' }>['moved'];
type RunAnswer = Extract<Answer, { of: 'run' }>;
/** The page as it is now: the look without its words, the tab and the document it is of, and what moved in
 *  it since the read before. An extension from before that word says no document. */
export type Reading = { readonly look: FullLook; readonly tabId: number; readonly document?: string | undefined; readonly moved?: Moved };

export type ActDeps = {
  readonly read: () => Promise<Result<Reading, string>>;
  readonly worded: (look: FullLook) => Promise<FullLook>;
  /** The steps made as they were judged on `basis`; `now` is the page as just read. */
  readonly send: (steps: readonly RunStep[], basis: FullLook, now: FullLook) => Promise<Result<RunAnswer, string>>;
  readonly wait: (w: Step, frame: number) => Promise<Result<RunAnswer, string>>;
  readonly navigate: (url: string) => Promise<Result<boolean, string>>;
  /** The facts heard so far, and those since a count. */
  readonly heard: () => number;
  readonly since: (from: number) => readonly Fact[];
  /** What the acts left to read, and the pictures kept, oldest first. */
  readonly said: readonly string[];
  readonly pictures: readonly string[];
  /** Whether the last press was made by the page's script and not by the browser. */
  readonly scripted: () => boolean;
};

const TOP = 0;
/** How long a page may move, or keep a request open, before it is read as it stands. */
const SETTLE_WAIT_MS = 3000;
/** An expected text is watched for in rounds: until the page stood still for some of them with nothing in flight, fewer
 *  once the act has changed something, and never past the last, which comes sooner on a page that moves by itself. */
const ROUND_MS = 1000, STILL_ROUNDS = 4, ANSWERED_ROUNDS = 2, ROUNDS = 12, RESTLESS_ROUNDS = 5;
/** How often a page is read again to learn whether what moved with an act moves without one. */
const OWN_READS = 3;
const BUSY_MS = 600;
const VALUE_CHARS = 60;
const HALF = 2;

const PAGE_LOST = 'the page could not be read after it';
type Seen = { readonly before: Reading; readonly after: Reading; readonly events: readonly ActEvent[]; readonly moved: Moved; /** What moved is what the page moves by itself. */ readonly own?: true };
const mostMoved = (a: Moved, b: Moved): Moved => (a === 'place' ? a : b ?? a);

const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim().toLowerCase();
/** In how many places the page shows a text. */
const places = (look: FullLook, text: string): number => look.all.filter((l) => collapse(l).includes(collapse(text))).length;

/** What came of an expectation: `met`, `not` yet, or that it could prove nothing, and why. */
type Expected = 'met' | 'not' | { readonly proves: string };
const cameOf = (text: string, seen: Pick<Seen, 'before' | 'after'>): Expected => {
  const was = places(seen.before.look, text), now = places(seen.after.look, text);
  return now > was ? 'met' : was > 0 ? { proves: `"${text}" stood on the page before the act` } : 'not';
};
const wentOf = (text: string, seen: Pick<Seen, 'before' | 'after'>): Expected => {
  if (places(seen.before.look, text) === 0) return { proves: `"${text}" was not on the page before the act` };
  return places(seen.after.look, text) === 0 ? 'met' : 'not';
};
const expectedOf = (s: ActStep, seen: Pick<Seen, 'before' | 'after'>): readonly Expected[] => [...(s.expect === undefined ? [] : [cameOf(s.expect, seen)]), ...(s.gone === undefined ? [] : [wentOf(s.gone, seen)])];

/** Every ref a step puts input on, and every point of the view it names by itself. */
type Aim = { readonly ref?: string | undefined; readonly x?: number | undefined; readonly y?: number | undefined };
const aimsOf = (s: ActStep): readonly Aim[] => (s.step === 'pointer' ? s.path : s.step === 'drag' ? [s, s.to] : 'ref' in s || 'x' in s ? [s] : []);
const frameOfStep = (s: ActStep): number => { const ref = aimsOf(s)[0]?.ref; return ref === undefined ? TOP : frameOf(ref); };

/** Whether an act landed on what the page only draws, or keys went to a page that draws: no line would show its effect. */
const drawnOn = (s: ActStep, { look }: Reading): boolean => {
  const canvases = look.kept.refs.filter((r) => r.role === 'canvas');
  if (s.step === 'keys' || s.step === 'key') return canvases.length > 0;
  return aimsOf(s).some((a) => canvases.some(({ ref, box }) => ref === a.ref || (a.x !== undefined && a.y !== undefined && a.x >= box.x && a.x <= box.x + box.w && a.y >= box.y && a.y <= box.y + box.h)));
};

/** What came with an act, off the two reads and the browser's own facts between them. */
const isSamePage = (a: Reading, b: Reading): boolean => (a.document === undefined || b.document === undefined ? a.look.where === b.look.where : a.document === b.document);
const placeEvent = (before: Reading, after: Reading): readonly ActEvent[] => {
  const url = after.look.where;
  if (after.tabId !== before.tabId) return [{ kind: 'tab', url }];
  if (!isSamePage(before, after)) return [{ kind: 'page', url }];
  return url === before.look.where ? [] : [{ kind: 'route', url }];
};
const factEvent = (f: Fact): readonly ActEvent[] => {
  if (f.kind === 'dialog' && f.data.native === true && f.data.open) return [{ kind: 'dialog', type: f.data.kind ?? 'alert', text: f.data.text }];
  if (f.kind === 'download' && f.data.state === 'done') return [{ kind: 'download', name: f.data.name, ...(f.data.path === undefined ? {} : { path: f.data.path }) }];
  return [];
};
const endsBatch = (e: ActEvent): boolean => e.kind === 'page' || e.kind === 'tab' || e.kind === 'dialog';
/** A file that has not arrived: started and not done, or failed. */
const fileNotes = (facts: readonly Fact[]): readonly string[] => {
  const last = new Map(facts.flatMap((f) => (f.kind === 'download' ? [[f.data.name, f.data.state] as const] : [])));
  return [...last].flatMap(([name, state]) => (state === 'done' ? [] : [state === 'failed' ? `the download of ${name} failed` : `${name} is still being saved`]));
};

const rowsChanged = (a: Reading, b: Reading): readonly string[] => diffTrees(a.look.all, b.look.all);
const changedIn = ({ before, after, events, moved, own }: Seen): boolean => own !== true && (moved !== undefined || events.length > 0 || rowsChanged(before, after).length > 0);
/** A row as the difference between two reads names it, whichever way it changed; one with no ref is its own words. */
const rowOf = (line: string): string => refOfLine(line) ?? line;
/** What a page showed to move before an act: the rows, and whether anything did. */
type Restless = { readonly rows: ReadonlySet<string> } | null;
const restlessOf = (basis: FullLook, first: Reading): Restless => {
  const rows = new Set(diffTrees(basis.all, first.look.all).map(rowOf));
  return first.moved === 'content' || rows.size > 0 ? { rows } : null;
};
/** Whether all that differs between two reads is what the page moved before the act too. */
const isOwn = (restless: Restless, a: Reading, b: Reading, moved: Moved): boolean => restless !== null && moved !== 'place' && isSamePage(a, b) && rowsChanged(a, b).every((l) => restless.rows.has(rowOf(l)));
const MOVES = 'the page moves by itself';
/** What the field or slider an act was on holds after it: what the act was for is often that. */
const valueNote = (s: ActStep, { look }: Reading): readonly string[] => {
  const ref = aimsOf(s)[0]?.ref, field = look.fields.find((f) => f.ref === ref && f.value !== undefined);
  if (ref === undefined || field?.value === undefined) return [];
  const box = look.kept.refs.find((r) => r.ref === ref)?.box;
  const at = s.step !== 'drag' || box === undefined ? '' : `, and it stands at x ${String(Math.round(box.x + box.w / HALF))}, y ${String(Math.round(box.y + box.h / HALF))}`;
  return [`its value is "${field.value.slice(0, VALUE_CHARS)}" now${at}`];
};

/** Everything but the run's own failure: what the act did, as the page shows it. */
const outcomeOf = (s: ActStep, seen: Seen): Outcome => {
  const expected = expectedOf(s, seen);
  if (expected.includes('not')) return { outcome: 'not as expected' };
  if (expected.includes('met')) return { outcome: 'expected' };
  if (changedIn(seen)) return { outcome: 'changed' };
  return drawnOn(s, seen.after) ? { outcome: 'unknown', why: 'the page draws there and lists nothing that could change: only a picture shows what came of it' } : { outcome: 'nothing changed' };
};
const noted = (notes: readonly string[]): { readonly note?: string } => (notes.length === 0 ? {} : { note: notes.join('; ') });
const heardOf = (lines: readonly string[]): { readonly said?: string } => (lines.length === 0 ? {} : { said: lines.join('\n') });

/** Steps that send nothing: a read, or a wait the model wrote itself. */
const onlyReads = (s: ActStep): boolean => s.step === 'wait' || s.step === 'expect' || s.step === 'picture';
/** Why a step did not run through: its input was not sent, or may have been. */
const brokeOff = (s: ActStep, ran: RunAnswer, before: Reading): Pick<Receipt, 'note'> & Outcome => {
  const why = ran.error.replace(/^step \d+ \w+: /u, '');
  if (s.step === 'wait' || s.step === 'expect') return { outcome: 'not as expected', note: why };
  if (ran.sent !== true && s.step === 'scroll' && s.ref === undefined && s.name === undefined) return { outcome: 'nothing changed', note: why };
  // An extension from before `sent` cannot say, so only what it refused before any input is known to be unsent.
  const unsent = ran.sent !== true && (before.document !== undefined || ran.needsObservation === true);
  return { outcome: unsent ? 'failed' : 'unknown', why };
};

/** One act's answer: its receipts (a dialog's answer, written after the act that opens one, goes with it), the page
 *  after it, whether the batch ends here, and why the hands went if they did. */
type One = { readonly receipts: readonly Receipt[]; readonly now: Reading; readonly ends: boolean; readonly lost?: string };
type At = { readonly steps: readonly ActStep[]; readonly at: number; readonly basis: FullLook; readonly before: Reading };

const refused = (step: ActStep, before: Reading, o: { readonly outcome: 'held' | 'failed'; readonly why: string }): One => ({ receipts: [{ ...o, step, events: [] }], now: before, ends: true });
const HELD = 'this press submits a payment field, and paying was not cleared for it';
const NO_BOX = 'no dialog is open: a dialog step answers the one the act right before it opens';

/** What a round of waiting ends at: the expected text itself, where that is what has not come. */
const comingOf = (s: ActStep, seen: Seen): Step => ({ step: 'wait', timeoutMs: ROUND_MS, ...(s.expect !== undefined && cameOf(s.expect, seen) === 'not' ? { signal: 'text', value: s.expect } : { signal: 'quiet' }) });
/** Whether nothing more of a batch runs after an act. */
const isEnd = (r: Receipt): boolean => r.events.some(endsBatch) || r.outcome === 'not as expected' || r.outcome === 'failed' || (r.outcome === 'nothing changed' && isPress(r.step));
/** A dialog step's own answer: the act before it opened a dialog, or did not. */
const answeredBy = (r: Receipt, step: ActStep): Receipt => (r.events.some((e) => e.kind === 'dialog') ? { outcome: 'changed', step, events: [] } : { outcome: 'failed', why: 'the act before it opened no dialog', step, events: [] });

/** What each ref a step may name means: what it meant on the basis, with what its press pays with now. */
export const refsFor = (known: ReadonlyMap<string, Ref>, basis: FullLook, now: FullLook): readonly Ref[] => {
  const paying = new Set(now.kept.refs.filter((r) => r.pays === true).map((r) => r.ref));
  return [...new Map([...known, ...basis.kept.refs.map((r) => [r.ref, r] as const)]).values()].map((r) => (paying.has(r.ref) ? { ...r, pays: true } : r));
};
/** Every row and field as code reads them; an extension from before that says what it listed. */
export const wholeOf = (page: Extract<Answer, { of: 'snapshot' }>, kept: FullLook['kept']): Pick<FullLook, 'all' | 'fields'> => ({
  all: page.all === undefined ? kept.lines : [...(page.page === undefined || page.page === '' ? [] : [page.page]), ...namedLines(page.all, page.refs)],
  fields: page.fields ?? kept.refs.flatMap(({ ref, role, name, value }) => (value === undefined ? [] : [{ ref, role, name, value }])),
});

export const actsOn = (d: ActDeps): ((steps: readonly ActStep[], basis: FullLook) => Promise<Result<Acted, string>>) => {
  let restless: Restless = null;
  /** What is said of a wait that was not over in its time. */
  const late = (w: Result<RunAnswer, string> | null, said: string): readonly string[] => (w?.ok === true && w.value.error !== '' ? [said] : []);
  /** The page read once it has answered: again after another document came, which is given its own time to load. */
  const settledAfter = async (s: ActStep, before: Reading): Promise<Result<{ readonly after: Reading; readonly notes: readonly string[] }, string>> => {
    const idle = { step: 'wait', signal: 'idle', timeoutMs: SETTLE_WAIT_MS } as const;
    const waited = onlyReads(s) ? null : await d.wait({ ...idle, ...(isHand(s) ? { after: s.step } : {}) }, frameOfStep(s));
    let after = await d.read();
    if (!after.ok) return after;
    if (after.value.tabId === before.tabId && isSamePage(before, after.value)) return ok({ after: after.value, notes: late(waited, 'the page was still moving when it was read') });
    const loaded = await d.wait(idle, TOP);
    after = await d.read();
    return after.ok ? ok({ after: after.value, notes: late(loaded, 'the new page was still loading when it was read') }) : after;
  };
  /** How a watch for a text stands: the rounds in a row the page stood still, and those it moved by itself. */
  type Watch = { readonly seen: Seen; readonly still: number; readonly moving: number };
  const nextRound = async (s: ActStep, w: Watch): Promise<Result<Watch, string>> => {
    await d.wait(comingOf(s, w.seen), frameOfStep(s));
    const after = await d.read();
    if (!after.ok) return after;
    const { moved } = after.value, isStill = moved === undefined || isOwn(restless, w.seen.after, after.value, moved);
    return ok({ seen: { ...w.seen, after: after.value, moved: mostMoved(w.seen.moved, moved) }, still: isStill ? w.still + 1 : 0, moving: w.moving + (restless === null || moved === undefined ? 0 : 1) });
  };
  /** Whether a watched text will not come any more: the page stood still long enough, and has nothing in flight. A page
   *  that moves by itself is never quiet, so its rounds alone say so. */
  const isOver = async (s: ActStep, w: Watch): Promise<boolean> => {
    if (w.moving >= RESTLESS_ROUNDS) return true;
    if (w.still < (isAnswered(w.seen) ? ANSWERED_ROUNDS : STILL_ROUNDS)) return false;
    if (w.seen.after.moved !== undefined) return true;
    const quiet = await d.wait({ step: 'wait', signal: 'quiet', timeoutMs: BUSY_MS }, frameOfStep(s));
    return !quiet.ok || quiet.value.error === '';
  };
  /** The page read until what the act was to bring is there, or it is plain that it will not come. */
  const awaited = async (s: ActStep, first: Seen): Promise<Result<Seen, string>> => {
    let w: Watch = { seen: first, still: 0, moving: 0 };
    for (let round = 0; round < ROUNDS && expectedOf(s, w.seen).includes('not'); round += 1) {
      const next = await nextRound(s, w);
      if (!next.ok) return next;
      w = next.value;
      if (await isOver(s, w)) break;
    }
    return ok(w.seen);
  };
  const isAnswered = (seen: Seen): boolean => changedIn(seen) && (seen.events.length > 0 || !isOwn(restless, seen.before, seen.after, seen.moved));
  /** The page read a few times with no act: which rows of an act's change did not move again, and whether anything did. */
  const readAgain = async (s: ActStep, seen: Seen): Promise<{ readonly left: ReadonlySet<string>; readonly moves: boolean; readonly now: Result<Reading, string> }> => {
    const left = new Set(rowsChanged(seen.before, seen.after).map(rowOf));
    let was = seen.after, moves = false;
    for (let n = 0; n < OWN_READS && (left.size > 0 || !moves); n += 1) {
      await d.wait({ step: 'wait', signal: 'quiet', timeoutMs: ROUND_MS }, frameOfStep(s));
      const now = await d.read();
      if (!now.ok) return { left, moves, now };
      for (const l of rowsChanged(was, now.value)) left.delete(rowOf(l));
      moves ||= now.value.moved === 'content';
      was = now.value;
    }
    return { left, moves, now: ok(was) };
  };
  /** A press that moved only what the page moves by itself: the page is read again with no act, and what moves once
   *  more is the page's own. What does not was the act's. */
  const ownMoves = async (s: ActStep, seen: Seen): Promise<Result<Seen, string>> => {
    if (!isPress(s) || isAnswered(seen) || !changedIn(seen) || expectedOf(s, seen).some((e) => typeof e === 'string')) return ok(seen);
    const { left, moves, now } = await readAgain(s, seen);
    return now.ok ? ok({ ...seen, after: now.value, ...(left.size === 0 && moves ? { own: true } : {}) }) : now;
  };
  type From = { readonly facts: number; readonly said: number };
  const from = (): From => ({ facts: d.heard(), said: d.said.length });
  const eventsOf = (f: From, before: Reading, after: Reading): readonly ActEvent[] => [...placeEvent(before, after), ...d.since(f.facts).flatMap(factEvent)];

  const movesNote = (seen: Seen, { outcome }: Outcome): readonly string[] => (seen.own === true || (outcome === 'not as expected' && restless !== null && seen.after.moved === 'content') ? [MOVES] : []);
  const otherWay = (s: ActStep): readonly string[] => (s.step === 'click' && s.ref !== undefined && d.scripted() ? [`the page's own script made this press; a pointer step on ${s.ref} is one the browser makes`] : []);
  /** The page after an act that ran through, as its receipts. */
  const receiptsOf = async (sent: readonly ActStep[], before: Reading, f: From): Promise<One> => {
    const [step] = sent;
    if (step === undefined) return { receipts: [], now: before, ends: true };
    const settled = await settledAfter(step, before);
    if (!settled.ok) return lostAt(step, before, settled.error);
    const { after, notes } = settled.value;
    const waited = await awaited(step, { before, after, events: eventsOf(f, before, after), moved: after.moved }), seen = waited.ok ? await ownMoves(step, waited.value) : waited;
    if (!seen.ok) return lostAt(step, before, seen.error);
    const whole = { ...seen.value, events: eventsOf(f, before, seen.value.after) }, outcome = outcomeOf(step, whole);
    const proves = expectedOf(step, whole).flatMap((e) => (typeof e === 'string' ? [] : [e.proves]));
    const receipt: Receipt = { ...outcome, step, events: whole.events, ...heardOf(d.said.slice(f.said)), ...noted([...proves, ...valueNote(step, whole.after), ...(outcome.outcome === 'nothing changed' ? otherWay(step) : []), ...fileNotes(d.since(f.facts)), ...notes, ...movesNote(whole, outcome)]) };
    const receipts = [receipt, ...sent.slice(1).map((s) => answeredBy(receipt, s))];
    return { receipts, now: whole.after, ends: receipts.some(isEnd) };
  };
  /** The hands went after the input did. */
  const lostAt = (step: ActStep, now: Reading, lost: string): One => ({ receipts: [{ outcome: 'unknown', why: PAGE_LOST, step, events: [] }], now, ends: true, lost });
  /** An act that did not run through, with the page as it left it. */
  const stopped = async (step: ActStep, o: Pick<Receipt, 'note'> & Outcome, before: Reading, f: From): Promise<One> => {
    if (o.outcome === 'failed') return { receipts: [{ ...o, step, events: [] }], now: before, ends: true };
    const after = await d.read();
    if (!after.ok) return lostAt(step, before, after.error);
    return { receipts: [{ ...o, step, events: eventsOf(f, before, after.value), ...heardOf(d.said.slice(f.said)) }], now: after.value, ends: o.outcome !== 'nothing changed' };
  };

  const goTo = async (step: Extract<ActStep, { step: 'navigate' }>, before: Reading): Promise<One> => {
    const f = from(), went = await d.navigate(step.url);
    if (!went.ok) return stopped(step, { outcome: 'unknown', why: went.error }, before, f);
    return receiptsOf([step], before, f);
  };
  const made = async (steps: readonly Exclude<ActStep, { step: 'navigate' }>[], { basis, before }: At): Promise<One> => {
    const [step] = steps, f = from();
    if (step === undefined) return { receipts: [], now: before, ends: true };
    // The browser's own hands act between the page's steps: the answer to their dialog stands before they do.
    const ran = await d.send(isHand(step) ? steps.toReversed() : steps, basis, before.look);
    if (!ran.ok) return stopped(step, { outcome: 'unknown', why: ran.error }, before, f);
    return ran.value.error === '' ? receiptsOf(steps, before, f) : stopped(step, brokeOff(step, ran.value, before), before, f);
  };
  const one = (a: At): Promise<One> => {
    const step = a.steps[a.at], next = a.steps[a.at + 1];
    if (step === undefined) return Promise.resolve({ receipts: [], now: a.before, ends: true });
    if (step.step === 'navigate') return goTo(step, a.before);
    if (step.step === 'dialog') return Promise.resolve(refused(step, a.before, { outcome: 'failed', why: NO_BOX }));
    if (isPress(step) && step.mayPay !== true && paysOf(a.steps, a.at, a.before.look)) return Promise.resolve(refused(step, a.before, { outcome: 'held', why: HELD }));
    return made(next?.step === 'dialog' ? [step, next] : [step], a);
  };

  /** What the reader is shown: every line of another page, else what changed among the listed ones and how much of the
   *  rest did, which a look for its words lists. */
  const shown = (basis: FullLook, look: FullLook, { full }: { readonly full: boolean }): Acted['page'] => {
    if (full) return { full, lines: look.kept.lines };
    const listed = new Set(look.kept.lines.map(refOfLine));
    const past = diffTrees(basis.all, look.all).filter((l) => !l.startsWith('-') && refOfLine(l) !== null && !listed.has(refOfLine(l))).length;
    return { full, lines: [...diffTrees(basis.kept.lines, look.kept.lines), ...(past === 0 ? [] : [`${String(past)} more changed lines are past what is listed: look with find for their words`])] };
  };

  return async (steps, basis) => {
    const first = await d.read(), taken = d.pictures.length;
    if (!first.ok) return first;
    restless = restlessOf(basis, first.value);
    const receipts: Receipt[] = [];
    let now = first.value, lost: string | undefined, ends = false;
    while (receipts.length < steps.length && !ends) {
      const did = await one({ steps, at: receipts.length, basis, before: now });
      receipts.push(...did.receipts);
      ({ now, ends, lost } = { lost: undefined, ...did });
    }
    const look = lost === undefined ? await d.worded(now.look) : now.look;
    const full = basis.where !== look.where || receipts.some((r) => r.events.some((e) => e.kind === 'page' || e.kind === 'tab'));
    return ok({ receipts, page: shown(basis, look, { full }), look, pictures: d.pictures.slice(taken), ...(lost === undefined ? {} : { lost }) });
  };
};
