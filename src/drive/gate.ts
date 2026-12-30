// What a step is read by before it runs. What a press does is the field its model declared (`steps.ts` `does`); the
// gate reads the page for one fact beside it — whether the press submits a payment field — and for the line its card
// names. A step names its control by a ref, by its words (a kept flow's, a routine's, a plan's next screen), by a
// hand's points, or not at all: a key goes where the focus is. Each way is read to the element the tree lists, and a
// press no element can be named for — a key whose focus no step set, code in the page, a point over nothing listed —
// carries the page's own payment fact, so no way of naming a press escapes it. The files a page is given are the ones
// the person named or this goal downloaded: a path the planner got from a page's words is theirs to allow.
import { homedir } from 'node:os';
import { basename, extname } from 'node:path';
import { isHand, pathOf, type HandStep, type Point } from '../browser/hand-steps.js';
import { REF_IN_LINE, refOfLine } from '../browser/frames.js';
import { isLoopbackUrl } from '../core/hosts.js';
import type { Look } from './hands.js';
import { lineOf, unlisted } from './heal.js';
import { stepSaid, type PlanStep } from './plan.js';
import { askedWords } from './removal.js';
import { isPress, pressChanges } from './simulate.js';
import { declaredOf } from './steps.js';

/** What a line lists: the element's role and its name. */
const LINE = /^\s*(\S+) "([^"]*)"/u;
const elementOf = (line: string): { readonly role: string; readonly name: string } => {
  const m = LINE.exec(line);
  return { role: m?.[1] ?? '', name: m?.[2] ?? '' };
};
/** A line found, as the lines a step hits: none for none. */
const found = (line: string | null): readonly string[] => (line === null ? [] : [line]);

/** The lines of the elements the runner would find by these words (`extension/content-mirror.ts find`): every word
 *  on the line — the name, else the look after it — of the role when one is given; the words themselves on a
 *  screen that lists none yet. */
const byWords = (look: Look, name: string, role: string | undefined): readonly string[] => {
  const words = name.toLowerCase().split(/\s+/u).filter((w) => w !== '');
  const hits = [...look.kept.lines, ...unlisted(look)].filter((l) => REF_IN_LINE.test(l) && (role === undefined || elementOf(l).role === role) && words.every((w) => l.toLowerCase().includes(w)));
  return hits.length === 0 ? [`${role ?? 'element'} "${name}"`] : hits;
};

/** Where a hand's point lands: its element, or for pixels the smallest element the tree boxes them in — none when
 *  neither is on the screen. */
const atPoint = (look: Look, p: Point): readonly string[] => {
  if (p.ref !== undefined) return found(lineOf(look, p.ref));
  const { x, y } = p;
  if (x === undefined || y === undefined) return [];
  const under = look.kept.refs.filter((r) => x >= r.box.x && x <= r.box.x + r.box.w && y >= r.box.y && y <= r.box.y + r.box.h).toSorted((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)[0];
  return found(under === undefined ? null : lineOf(look, under.ref));
};

/** Where a hand lands: a pointer at every point of its path, a drag where it takes hold and where it lets go, the rest
 *  at their one point, keys and code nowhere. */
const pointsOf = (s: HandStep): readonly Point[] => {
  if (s.step === 'pointer') return s.path;
  if (s.step === 'drag') return [s, s.to];
  return 'ref' in s || 'x' in s ? [s] : [];
};
const handAt = (s: HandStep, look: Look): readonly string[] => pointsOf(s).flatMap((p) => atPoint(look, p));

/** The lines of what one step names itself: its ref's, else its words', else its hand's points. */
const namedBy = (s: PlanStep, look: Look): readonly string[] => {
  if (isHand(s)) return handAt(s, look);
  const own = found('ref' in s ? lineOf(look, s.ref) : null);
  return own.length === 0 && 'name' in s && s.name !== undefined ? byWords(look, s.name, s.role) : own;
};

/** The roles a key types into (`extension/content-mirror.ts roleOf`, `device/android.ts`). */
const FIELDS: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const isField = (line: string): boolean => FIELDS.has(elementOf(line).role);
/** What was typed into is a field, whatever words named it on a screen not seen yet — and one with no name a kept
 *  secret went into (T43) is its sign-in, by the secret's word: its Enter signs in, it sends nothing. */
const typedInto = (s: PlanStep, line: string): string => {
  const { name } = elementOf(line);
  const called = name === '' && s.step === 'type' && s.secret !== undefined ? s.secret : name;
  return isField(line) && called === name ? line : `textbox "${called}"`;
};
const UNNAMED_FIELD = 'textbox ""';
/** The steps that leave the focus on what they name, and those after which it is no step's to say: a new page, code. */
const FOCUSES: ReadonlySet<string> = new Set(['click', 'tap', 'type', 'select', 'pointer', 'paste']);
const MOVES_FOCUS: ReadonlySet<string> = new Set(['navigate', 'code']);
const types = (s: PlanStep): boolean => s.step === 'type' || s.step === 'paste';

/** Where a key goes: what the plan last put the focus on — clicked, typed into, chosen — and a field with no name
 *  where it typed with none after a control (a Reply's box); none where the plan never said, or since a navigate or
 *  code in the page. */
const focusOf = (steps: readonly PlanStep[], at: number, look: Look): readonly string[] => {
  let blind = false;
  for (const s of steps.slice(0, at).toReversed()) {
    if (MOVES_FOCUS.has(s.step)) break;
    const lines = FOCUSES.has(s.step) ? namedBy(s, look) : [];
    if (lines.length > 0) return types(s) ? lines.map((l) => typedInto(s, l)) : blind && !lines.every(isField) ? [UNNAMED_FIELD] : lines;
    blind ||= types(s);
  }
  return blind ? [UNNAMED_FIELD] : [];
};

/** Keys, by the hands' own key names, that only move the focus, the caret or a list's pick, or close what is open:
 *  they submit no form, so they carry no payment fact. */
const MOVES = /^(?:shift\+)?(?:tab|esc(?:ape)?|(?:arrow)?(?:up|down|left|right)|page ?(?:up|down)|home|end)$/iu;

const keyOf = (s: PlanStep): string | null => (s.step === 'key' || s.step === 'keys' ? s.text : null);
const onlyMoves = (s: PlanStep): boolean => MOVES.test(keyOf(s) ?? '');

/** Every way to press select-all: it marks what a field holds and changes nothing. */
const SELECTS_ALL: ReadonlySet<string> = new Set(['mod+a', 'ctrl+a', 'control+a', 'cmd+a', 'meta+a']);
/** Whether a step is a key that only moves or selects: the page it leaves as it was is what it is for. */
export const leavesAll = (s: PlanStep): boolean => onlyMoves(s) || SELECTS_ALL.has(keyOf(s)?.toLowerCase() ?? '');
/** Whether a step that changed nothing may have done what it was for, so the steps after it still go out: code that
 *  only reads is there for its answer. Any other press that changed nothing did not work. */
export const mayChangeNothing = (s: PlanStep): boolean => !isPress(s) || leavesAll(s) || (s.step === 'code' && declaredOf(s) === 'reads');

/** The lines a step will hit, as the tree lists them. */
const targetLines = (steps: readonly PlanStep[], at: number, look: Look): readonly string[] => {
  const s = steps[at];
  if (s === undefined || onlyMoves(s)) return [];
  return keyOf(s) === null ? namedBy(s, look) : focusOf(steps, at, look);
};
/** How many rows a card names of those a step's words fit. */
const CARD_ROWS = 5;
/** The words a step will hit — null when it names nothing the screen or the plan can say. */
export const targetOf = (steps: readonly PlanStep[], at: number, look: Look): string | null => {
  const lines = targetLines(steps, at, look);
  const more = lines.length - CARD_ROWS;
  return lines.length === 0 ? null : [...lines.slice(0, CARD_ROWS), ...(more > 0 ? [`and ${String(more)} more`] : [])].join(' · ');
};
/** Whether a press may land on a row the list had no room for and not say so: such a row has no box to find by pixels. */
const isBlind = (steps: readonly PlanStep[], at: number, look: Look): boolean => {
  const s = steps[at], aimed = steps.slice(s === undefined || keyOf(s) === null ? at : 0, at + 1);
  return unlisted(look).length > 0 && aimed.some((s) => isHand(s) && pointsOf(s).some((p) => p.ref === undefined && p.x !== undefined));
};
/** Whether a step's press submits a payment field, as the page itself was read (`protocol.ts` `pays`): any element it
 *  lands on. A press that lands on no element this screen lists — a key whose focus no step of the plan set, code in
 *  the page, a point over nothing, words not on this screen or on a row left out of the list — has only the page's own
 *  fact: it pays where the page holds a payment field or a frame no script could read (`tree.ts payment`). A key that
 *  only moves submits nothing. A screen that carries no such fact — a phone's — says no. */
export const paysOf = (steps: readonly PlanStep[], at: number, look: Look): boolean => {
  const s = steps[at];
  if (s === undefined || onlyMoves(s)) return false;
  const hit = targetLines(steps, at, look).map((line) => look.kept.refs.find((r) => r.ref === refOfLine(line)));
  return hit.length === 0 || hit.includes(undefined) || isBlind(steps, at, look) ? look.kept.payment === true : hit.some((r) => r?.pays === true);
};

/** Whether the step at hand still lands on what its card named, on the page read again: the same address, the same
 *  payment fact, the same element. A page that drew the element anew gave it another ref, so one gone by its ref is
 *  the same where exactly one has its role and name. */
export const landsSame = (steps: readonly PlanStep[], at: number, { was, now }: { readonly was: Look; readonly now: Look }): boolean => {
  if (was.where !== now.where || paysOf(steps, at, was) !== paysOf(steps, at, now)) return false;
  // A cut name or value is told apart by its whole words' digest, where the look carries one.
  const said = (look: Look) => (line: string): string => JSON.stringify({ ...elementOf(line), uncut: look.kept.refs.find((r) => r.ref === refOfLine(line))?.uncut });
  const named = targetLines(steps, at, was).map(said(was)), hit = targetLines(steps, at, now).map(said(now));
  if (hit.length > 0 || named.length === 0) return named.join() === hit.join();
  const rows = [...now.kept.lines, ...unlisted(now)].map(said(now)), none = said(now)('');
  return named.every((el) => el !== none && rows.filter((l) => l === el).length === 1);
};

/** Whether a step is read before it runs: a press its model declared to remove something, on any page, and — off this
 *  machine (`own`: a page on loopback, the task's own app, #81) — a press its model did not declare reads only, or one
 *  that submits a payment field. */
export const gated = (steps: readonly PlanStep[], at: number, look: Look, o: { readonly own?: boolean } = {}): boolean => {
  const s = steps[at];
  if (s === undefined || !isPress(s)) return false;
  if (declaredOf(s) === 'removes') return true;
  return !(o.own ?? isLoopbackUrl(look.where)) && pressChanges(s, { where: look.where, pays: paysOf(steps, at, look) });
};

const HOME = homedir();
/** What a word may carry around a file's name in a line: quotes, brackets, the sentence's own marks. The closing run
 *  goes from its first mark: tried from each, a word of 20k stops cost the square of them (row 41). */
const OPENING_MARKS = /^[\s"'`(<[]+/u;
const CLOSING_MARKS = /(?<![\s"'`)>\].,;:!?])[\s"'`)>\].,;:!?]+$/u;
/** Whether the person's words name a file, as a word of them in any case: its path as written, in full, with the
 *  home as `~`, or its name when it has a type — and a name with a space in it, as they wrote it. A bare word is no
 *  file's name: "accept Cookies" never names the browser's cookie store. */
const named = (said: string, file: string): boolean => {
  const path = pathOf(file);
  const name = basename(path);
  const forms = new Set([file, path, path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path, ...(extname(name) === '' ? [] : [name])].map((f) => f.toLowerCase()));
  const words = said.toLowerCase();
  return words.split(/\s+/u).some((w) => forms.has(w.replace(OPENING_MARKS, '').replace(CLOSING_MARKS, ''))) || [...forms].some((f) => /\s/u.test(f) && words.includes(f));
};

/** The files a step puts into a page that the person's words never named and this goal never downloaded. */
export const filesUnasked = (o: { readonly goal: string; readonly said?: string }, s: PlanStep, downloaded: readonly string[]): readonly string[] => {
  const files = s.step === 'upload' || s.step === 'drop' || s.step === 'paste' ? (s.files ?? []) : [];
  const words = askedWords(o);
  return files.filter((f) => !downloaded.includes(pathOf(f)) && !named(words, f));
};

export const onlyReads = (s: PlanStep): string => `${stepSaid(s)} was not made: this goal only reads, and ${declaredOf(s) === 'reads' ? 'that press pays' : 'this is not declared to read. If it leaves the site as it was, send it again with "does": "reads"; if not, read the page another way'}`;
/** Why a goal that only reads does not make this step, or null: a press that is not declared to read, or that pays by the
 *  page, on any page, the user's own app included. */
export const unreading = ({ reads }: { readonly reads?: true }, steps: readonly PlanStep[], at: number, look: Look): string | null => {
  const s = steps[at];
  if (reads !== true || s === undefined || !isPress(s) || leavesAll(s) || (declaredOf(s) === 'reads' && !paysOf(steps, at, look))) return null;
  return onlyReads(s);
};
