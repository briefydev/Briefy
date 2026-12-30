// A batch of acts, each answered (`hands.ts` `ActingHands`): the screen is read right before an act and right after
// the wait that follows it, and what the two reads differ in is what the act did — never a reading of what that means.
// Input goes out once: an act that broke off after its input is `unknown`, and nothing here sends it again. A tab
// (`browser/act.ts`) and a phone (`device/act.ts`) make the acts; what a screen cannot say of itself (a picture drawn
// on a canvas) is said as not known.
import { fit } from '../core/fit.js';
import { ok, type Result } from '../core/result.js';
import { REF_IN_LINE, refOfLine, saidLeftOut } from '../browser/frames.js';
import type { Answer } from '../browser/protocol.js';
import { mayChangeNothing, paysOf } from './gate.js';
import type { Acted, ActEvent, ActStep, FullLook, Outcome, Receipt } from './hands.js';
import type { RunStep } from './plan.js';
import { isPress } from './simulate.js';
import { diffTrees } from './tree.js';
import { waitsOf } from './waits.js';

type Moved = Extract<Answer, { of: 'snapshot' }>['moved'];
/** The page as it is now: the look without its words, the tab and the document it is of, and what moved in
 *  it since the read before. An extension from before that word says no document. `load` is the browser's own name for
 *  the page, which stays where the extension's scripts start again in it and name the document anew. */
export type Reading = { readonly look: FullLook; readonly tabId: number; readonly document?: string | undefined; readonly load?: string | undefined; readonly moved?: Moved };

/** How steps ended: why they stopped, `''` when they did not, and whether input went out, where that is known. */
type Ended = { readonly error: string; readonly sent?: boolean | undefined };
/** What a wait ends at: the screen still after an act, still whatever it was, or a text on it. */
type Waited = { readonly signal: 'idle' | 'quiet' | 'text'; readonly value?: string; readonly timeoutMs: number };
type Heard = { readonly events: readonly ActEvent[]; /** What else the reader needs of them. */ readonly notes: readonly string[] };

export type Acting = {
  readonly read: () => Promise<Result<Reading, string>>;
  readonly worded: (look: FullLook) => Promise<FullLook>;
  /** The steps made as they were judged on `basis`; `now` is the screen as just read. A `dialog` step comes with the
   *  act that opens it. */
  readonly send: (steps: readonly RunStep[], basis: FullLook, now: FullLook) => Promise<Result<Ended, string>>;
  /** `s`: the act waited for, which says where; null for a document that has just come. */
  readonly wait: (w: Waited, s: ActStep | null) => Promise<Result<Ended, string>>;
  readonly navigate: (url: string) => Promise<Result<boolean, string>>;
  /** The facts heard so far, and what those since a count came to. */
  readonly heard: () => number;
  readonly since: (from: number) => Heard;
  /** What the acts left to read, and the pictures kept, oldest first. */
  readonly said: () => readonly string[];
  readonly pictures: () => readonly string[];
  /** Whether an act landed on what the screen only draws: no line would show its effect. */
  readonly drawn: (s: ActStep, on: Reading) => boolean;
  /** Another way to make a press that changed nothing. */
  readonly otherWay: (s: ActStep) => readonly string[];
};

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

const PAGE_LOST = 'the page could not be read after it', PAGE_LEFT = 'the page left while it ran';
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
/** On a page that cannot be read every text is missing, and the lines are not the site's. */
const UNREAD_AFTER: Expected = { proves: 'the page after it could not be read' };
const expectedOf = (s: ActStep, seen: Pick<Seen, 'before' | 'after'>): readonly Expected[] => seen.after.look.unread === true && (s.expect ?? s.gone) !== undefined ? [UNREAD_AFTER] : [...(s.expect === undefined ? [] : [cameOf(s.expect, seen)]), ...(s.gone === undefined ? [] : [wentOf(s.gone, seen)])];

/** Every ref a step puts input on, and every point of the view it names by itself. */
type Aim = { readonly ref?: string | undefined; readonly x?: number | undefined; readonly y?: number | undefined };
export const aimsOf = (s: ActStep): readonly Aim[] => (s.step === 'pointer' ? s.path : s.step === 'drag' ? [s, s.to] : 'ref' in s || 'x' in s ? [s] : []);
/** What came with an act, off the two reads and the browser's own facts between them. */
const isSamePage = (a: Reading, b: Reading): boolean => {
  if (a.load !== undefined && b.load !== undefined) return a.load === b.load;
  return a.document === undefined || b.document === undefined ? a.look.where === b.look.where : a.document === b.document;
};
/** Whether the page stayed and every row of it got a new ref. */
const isAnew = (a: Reading, b: Reading): boolean => a.load !== undefined && a.load === b.load && a.document !== b.document;
const placeEvent = (before: Reading, after: Reading): readonly ActEvent[] => {
  const url = after.look.where;
  if (after.tabId !== before.tabId) return [{ kind: 'tab', url }];
  if (!isSamePage(before, after)) return [{ kind: 'page', url }];
  return [...(isAnew(before, after) ? [{ kind: 'anew' } as const] : []), ...(url === before.look.where ? [] : [{ kind: 'route', url } as const])];
};
/** What leaves no ref of the read before standing. */
const isRenewed = (e: ActEvent): boolean => e.kind === 'page' || e.kind === 'tab' || e.kind === 'anew';
const endsBatch = (e: ActEvent): boolean => isRenewed(e) || e.kind === 'dialog';
const rowsChanged = (a: Reading, b: Reading): readonly string[] => {
  const lines = ({ look }: Reading): readonly string[] => (isAnew(a, b) ? look.all.map((l) => l.replace(REF_IN_LINE, '')) : look.all);
  return diffTrees(lines(a), lines(b));
};
const changedIn = ({ before, after, events, moved, own }: Seen): boolean => own !== true && (moved !== undefined || events.some((e) => e.kind !== 'anew') || rowsChanged(before, after).length > 0);
/** Whether two lines say the same of a row: a listed one may say its look besides, after a dot. */
const sameRow = (a: string, b: string): boolean => a === b || a.startsWith(`${b} · `) || b.startsWith(`${a} · `);
/** What changed among the listed rows. One that only came past the caps, or from there, is neither gone nor new. */
const crossed = (basis: FullLook, look: FullLook): { readonly lines: readonly string[]; readonly risen: number } => {
  const byRef = (l: FullLook): ReadonlyMap<string, string> => new Map(l.all.flatMap((line) => { const ref = refOfLine(line); return ref === null ? [] : [[ref, line]]; }));
  const rows = (l: FullLook): readonly string[] => l.kept.lines.filter((line) => saidLeftOut(line) === null), was = byRef(basis), is = byRef(look);
  let risen = 0;
  const lines = diffTrees(rows(basis), rows(look)).flatMap((line) => {
    const ref = refOfLine(line) ?? '', before = was.get(ref), now = is.get(ref);
    if (line.startsWith('-')) return now === undefined ? [line] : [];
    if (!line.startsWith('+') || before === undefined || now === undefined) return [line];
    if (!sameRow(before, now)) return [`~${line.slice(1)}`];
    risen += 1;
    return [];
  });
  return { lines, risen };
};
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
/** A value as much as a note shows of it, in quotes, and what of it was cut. */
const shownOf = (value: string): { readonly quoted: string; readonly cut: string } => {
  const kept = fit(value, VALUE_CHARS);
  return { quoted: `"${kept.text}"`, cut: kept.left === 0 ? '' : ` (the first ${String(kept.text.length)} of ${String(value.length)} characters)` };
};
/** What a step typed, where its words are its own (a kept secret's are filled on the wire and never said), said where the
 *  field holds something else, as a page that rewrites a value leaves it. */
const otherThanTyped = (s: ActStep, held: string): string => {
  if (s.step !== 'type' || s.secret !== undefined || s.text === held) return '';
  const typed = shownOf(s.text);
  return `, not ${typed.quoted}${typed.cut} as typed`;
};
/** What the field or slider an act was on holds after it: what the act was for is often that. */
const valueNote = (s: ActStep, { look }: Reading): readonly string[] => {
  const ref = aimsOf(s)[0]?.ref, field = look.fields.find((f) => f.ref === ref && f.value !== undefined);
  if (ref === undefined || field?.value === undefined) return [];
  const box = look.kept.refs.find((r) => r.ref === ref)?.box;
  const at = s.step !== 'drag' || box === undefined ? '' : `, and it stands at x ${String(Math.round(box.x + box.w / HALF))}, y ${String(Math.round(box.y + box.h / HALF))}`;
  const held = shownOf(field.value);
  return [`its value is ${held.quoted} now${held.cut}${otherThanTyped(s, field.value)}${at}`];
};

/** Everything but the run's own failure: what the act did, as the page shows it. */
const outcomeOf = (s: ActStep, seen: Seen, drawn: Acting['drawn']): Outcome => {
  const expected = expectedOf(s, seen);
  if (expected.includes('not')) return { outcome: 'not as expected' };
  if (expected.includes('met')) return { outcome: 'expected' };
  if (changedIn(seen)) return { outcome: 'changed' };
  return drawn(s, seen.after) ? { outcome: 'unknown', why: 'the page draws there and lists nothing that could change: only a picture shows what came of it' } : { outcome: 'nothing changed' };
};
const noted = (notes: readonly string[]): { readonly note?: string } => (notes.length === 0 ? {} : { note: notes.join('; ') });
const heardOf = (lines: readonly string[]): { readonly said?: string } => (lines.length === 0 ? {} : { said: lines.join('\n') });

/** Steps that send nothing: a read, or a wait the model wrote itself. */
const onlyReads = (s: ActStep): boolean => s.step === 'wait' || s.step === 'expect' || s.step === 'find' || s.step === 'picture';
/** Why a step did not run through: its input was not sent, or may have been. */
const brokeOff = (s: ActStep, ran: Ended): Pick<Receipt, 'note'> & Outcome => {
  const why = ran.error.replace(/^step \d+ \w+: /u, '');
  if (s.step === 'wait' || s.step === 'expect') return { outcome: 'not as expected', note: why };
  if (ran.sent === false && s.step === 'scroll' && s.ref === undefined && s.name === undefined) return { outcome: 'nothing changed', note: why };
  return { outcome: ran.sent === false ? 'failed' : 'unknown', why };
};

/** One act's answer: its receipts (a dialog's answer, written after the act that opens one, goes with it), the page
 *  after it, whether the batch ends here, and why the hands went if they did. */
type One = { readonly receipts: readonly Receipt[]; readonly now: Reading; readonly ends: boolean; readonly lost?: string };
type At = { readonly steps: readonly ActStep[]; readonly at: number; readonly basis: FullLook; readonly before: Reading };

const refused = (step: ActStep, before: Reading, o: { readonly outcome: 'held' | 'failed'; readonly why: string }): One => ({ receipts: [{ ...o, step, events: [] }], now: before, ends: true });
const HELD = 'this press submits a payment field, and paying was not cleared for it';
const NO_BOX = 'no dialog is open: a dialog step answers the one the act right before it opens';

/** What a round of waiting ends at: the expected text itself, where that is what has not come. */
const comingOf = (s: ActStep, seen: Seen): Waited => ({ timeoutMs: ROUND_MS, ...(s.expect !== undefined && cameOf(s.expect, seen) === 'not' ? { signal: 'text', value: s.expect } : { signal: 'quiet' }) });
/** Whether nothing more of a batch runs after an act. */
const isEnd = (r: Receipt): boolean => r.events.some(endsBatch) || r.outcome === 'not as expected' || r.outcome === 'failed' || (r.outcome === 'nothing changed' && !mayChangeNothing(r.step));
/** A dialog step's own answer: the act before it opened a dialog, or did not. */
const answeredBy = (r: Receipt, step: ActStep): Receipt => (r.events.some((e) => e.kind === 'dialog') ? { outcome: 'changed', step, events: [] } : { outcome: 'failed', why: 'the act before it opened no dialog', step, events: [] });

export const actsOn = (d: Acting): ((steps: readonly ActStep[], basis: FullLook) => Promise<Result<Acted, string>>) => {
  let restless: Restless = null;
  const waits = waitsOf();
  /** What is said of a wait that was not over in its time. */
  const late = (w: Result<Ended, string> | null, said: string): readonly string[] => (w?.ok === true && w.value.error !== '' ? [said] : []);
  /** The page read once it has answered: again after another document came, which is given its own time to load. */
  const settledAfter = async (s: ActStep, before: Reading): Promise<Result<{ readonly after: Reading; readonly notes: readonly string[] }, string>> => {
    const idle = { signal: 'idle', timeoutMs: SETTLE_WAIT_MS } as const;
    const waited = onlyReads(s) ? null : await waits.on('the page to settle', d.wait(idle, s));
    let after = await d.read();
    if (!after.ok) return after;
    if (after.value.tabId === before.tabId && isSamePage(before, after.value)) return ok({ after: after.value, notes: late(waited, 'the page was still moving when it was read') });
    const loaded = await waits.on('the new page to load', d.wait(idle, null));
    after = await d.read();
    return after.ok ? ok({ after: after.value, notes: late(loaded, 'the new page was still loading when it was read') }) : after;
  };
  /** How a watch for a text stands: the rounds in a row the page stood still, and those it moved by itself. */
  type Watch = { readonly seen: Seen; readonly still: number; readonly moving: number };
  const nextRound = async (s: ActStep, w: Watch): Promise<Result<Watch, string>> => {
    const book = waits.from();
    await d.wait(comingOf(s, w.seen), s);
    const after = await d.read();
    if (!after.ok) return after;
    const { moved } = after.value, isStill = moved === undefined || isOwn(restless, w.seen.after, after.value, moved);
    book(`the expected text, the page ${isStill ? 'standing still' : 'still moving'}`);
    return ok({ seen: { ...w.seen, after: after.value, moved: mostMoved(w.seen.moved, moved) }, still: isStill ? w.still + 1 : 0, moving: w.moving + (restless === null || moved === undefined ? 0 : 1) });
  };
  /** Whether a watched text will not come any more: the page stood still long enough, and has nothing in flight. A page
   *  that moves by itself is never quiet, so its rounds alone say so. */
  const isOver = async (s: ActStep, w: Watch): Promise<boolean> => {
    if (w.moving >= RESTLESS_ROUNDS) return true;
    if (w.still < (isAnswered(w.seen) ? ANSWERED_ROUNDS : STILL_ROUNDS)) return false;
    if (w.seen.after.moved !== undefined) return true;
    const quiet = await waits.on('a request in flight', d.wait({ signal: 'quiet', timeoutMs: BUSY_MS }, s));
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
      await waits.on('what the page moves by itself', d.wait({ signal: 'quiet', timeoutMs: ROUND_MS }, s));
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
  const from = (): From => ({ facts: d.heard(), said: d.said().length });
  const eventsOf = (f: From, before: Reading, after: Reading): readonly ActEvent[] => [...placeEvent(before, after), ...d.since(f.facts).events];

  const movesNote = (seen: Seen, { outcome }: Outcome): readonly string[] => (seen.own === true || (outcome === 'not as expected' && restless !== null && seen.after.moved === 'content') ? [MOVES] : []);
  /** The page after an act that ran through, as its receipts. */
  const receiptsOf = async (sent: readonly ActStep[], before: Reading, f: From): Promise<One> => {
    const [step] = sent;
    if (step === undefined) return { receipts: [], now: before, ends: true };
    const settled = await settledAfter(step, before);
    if (!settled.ok) return lostAt(step, before, settled.error);
    const { after, notes } = settled.value;
    const waited = await awaited(step, { before, after, events: eventsOf(f, before, after), moved: after.moved }), seen = waited.ok ? await ownMoves(step, waited.value) : waited;
    if (!seen.ok) return lostAt(step, before, seen.error);
    const whole = { ...seen.value, events: eventsOf(f, before, seen.value.after) }, outcome = outcomeOf(step, whole, d.drawn);
    const proves = expectedOf(step, whole).flatMap((e) => (typeof e === 'string' ? [] : [e.proves]));
    const receipt: Receipt = { ...outcome, step, events: whole.events, ...heardOf(d.said().slice(f.said)), ...noted([...proves, ...valueNote(step, whole.after), ...(outcome.outcome === 'nothing changed' ? d.otherWay(step) : []), ...d.since(f.facts).notes, ...notes, ...movesNote(whole, outcome)]) };
    const receipts = [receipt, ...sent.slice(1).map((s) => answeredBy(receipt, s))];
    return { receipts, now: whole.after, ends: receipts.some(isEnd) };
  };
  /** The hands went after the input did. */
  const lostAt = (step: ActStep, now: Reading, lost: string): One => ({ receipts: [{ outcome: 'unknown', why: PAGE_LOST, step, events: [] }], now, ends: true, lost });
  /** The page after an act that broke off: one that has just come is given its time to load. */
  const readAfter = async (before: Reading): Promise<Result<Reading, string>> => {
    const after = await d.read();
    if (!after.ok || after.value.tabId !== before.tabId || isSamePage(before, after.value)) return after;
    await waits.on('the new page to load', d.wait({ signal: 'idle', timeoutMs: SETTLE_WAIT_MS }, null));
    return d.read();
  };
  /** An act that did not run through, with the page as it left it. */
  const stopped = async (step: ActStep, o: Pick<Receipt, 'note'> & Outcome, before: Reading, f: From): Promise<One> => {
    if (o.outcome === 'failed') return { receipts: [{ ...o, step, events: [] }], now: before, ends: true };
    const after = await readAfter(before);
    if (!after.ok) return lostAt(step, before, after.error);
    const events = eventsOf(f, before, after.value), left = o.outcome === 'unknown' && events.some((e) => e.kind === 'page');
    return { receipts: [{ ...o, ...(left ? { why: `${PAGE_LEFT} (${o.why})` } : {}), step, events, ...heardOf(d.said().slice(f.said)) }], now: after.value, ends: o.outcome !== 'nothing changed' };
  };

  const goTo = async (step: Extract<ActStep, { step: 'navigate' }>, before: Reading): Promise<One> => {
    const f = from(), went = await d.navigate(step.url);
    if (!went.ok) return stopped(step, { outcome: 'unknown', why: went.error }, before, f);
    return receiptsOf([step], before, f);
  };
  const made = async (steps: readonly Exclude<ActStep, { step: 'navigate' }>[], { basis, before }: At): Promise<One> => {
    const [step] = steps, f = from();
    if (step === undefined) return { receipts: [], now: before, ends: true };
    const ran = await d.send(steps, basis, before.look);
    if (!ran.ok) return stopped(step, { outcome: 'unknown', why: ran.error }, before, f);
    return ran.value.error === '' ? receiptsOf(steps, before, f) : stopped(step, brokeOff(step, ran.value), before, f);
  };
  const one = (a: At): Promise<One> => {
    const step = a.steps[a.at], next = a.steps[a.at + 1];
    if (step === undefined) return Promise.resolve({ receipts: [], now: a.before, ends: true });
    if (step.step === 'navigate') return goTo(step, a.before);
    if (step.step === 'dialog') return Promise.resolve(refused(step, a.before, { outcome: 'failed', why: NO_BOX }));
    if (isPress(step) && step.mayPay !== true && paysOf(a.steps, a.at, a.before.look)) return Promise.resolve(refused(step, a.before, { outcome: 'held', why: HELD }));
    return made(next?.step === 'dialog' ? [step, next] : [step], a);
  };

  const timed = async (a: At): Promise<One> => {
    const { did, slow } = await waits.timed(() => one(a)), [first, ...rest] = did.receipts;
    return first === undefined || slow === undefined ? did : { ...did, receipts: [{ ...first, slow }, ...rest] };
  };

  /** What the reader is shown: every line of another page, else what changed among the listed ones and how much of the
   *  rest did. */
  const shown = (basis: FullLook, look: FullLook, { full }: { readonly full: boolean }): Acted['page'] => {
    if (full) return { full, lines: look.kept.lines };
    const listed = new Set(look.kept.lines.map(refOfLine));
    const past = diffTrees(basis.all, look.all).filter((l) => !l.startsWith('-') && refOfLine(l) !== null && !listed.has(refOfLine(l))).length;
    const { lines, risen } = crossed(basis, look);
    return { full, lines, ...(past === 0 ? {} : { past }), ...(risen === 0 ? {} : { risen }) };
  };

  return async (steps, basis) => {
    const first = await d.read(), taken = d.pictures().length;
    if (!first.ok) return first;
    restless = restlessOf(basis, first.value);
    const receipts: Receipt[] = [];
    let now = first.value, lost: string | undefined, ends = false;
    while (receipts.length < steps.length && !ends) {
      const did = await timed({ steps, at: receipts.length, basis, before: now });
      receipts.push(...did.receipts);
      ({ now, ends, lost } = { lost: undefined, ...did });
    }
    const look = lost === undefined ? await d.worded(now.look) : now.look;
    const full = basis.where !== look.where || receipts.some((r) => r.events.some(isRenewed));
    return ok({ receipts, page: shown(basis, look, { full }), look, pictures: d.pictures().slice(taken), ...(lost === undefined ? {} : { lost }) });
  };
};
