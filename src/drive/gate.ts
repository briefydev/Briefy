// What a step is read by before it runs (security pass, 2026-09-25). The gate reads a control's own words (T51, the
// look ahead, money, the removal floor) — and a step names its control by a ref, by its words (a kept flow's, a
// routine's, a plan's next screen), by a hand's points, or not at all: a key goes where the focus is. Each way is
// read to the line the tree lists the element under — by its words as the runner finds it, the look included — and
// to the step's own words where the screen does not list it yet, so no way of naming a press passes unread: "Place
// order" kept by its words had replayed with no card. A key no words can be read for — one sending what a composer
// holds, a shortcut on the page, a key where the plan never set the focus — is read too, off this machine, and so is
// code in the page: what it does is in no control's words. A click at pixels the tree lists nothing under is not: it
// is a canvas, and a look ahead reads no more of a pixel than the gate does — it would stop every stroke's first
// click. The files a page is given are the ones the person named or this goal downloaded: a path the planner got
// from a page's words is theirs to allow (Conseca: the policy from the person's own words, `removal.ts`).
import { homedir } from 'node:os';
import { basename, extname } from 'node:path';
import { isHand, pathOf, type HandStep, type Point } from '../browser/hand-steps.js';
import { REF_IN_LINE, refOfLine } from '../browser/frames.js';
import { isLoopbackUrl } from '../core/hosts.js';
import type { Look } from './hands.js';
import { lineOf } from './heal.js';
import type { PlanStep } from './plan.js';
import { askedWords, removes } from './removal.js';
import { irreversible } from './simulate.js';

/** What the plan says a step will do (T48), '' when it says nothing. */
export const outcomeOf = (s: PlanStep): string => ('outcome' in s && typeof s.outcome === 'string' ? s.outcome : '');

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
  const hits = look.kept.lines.filter((l) => REF_IN_LINE.test(l) && (role === undefined || elementOf(l).role === role) && words.every((w) => l.toLowerCase().includes(w)));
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

/** Where a hand lands: a pointer at every point of its path, the rest at their one point, keys and code nowhere. */
const handAt = (s: HandStep, look: Look): readonly string[] => (s.step === 'pointer' ? s.path.flatMap((p) => atPoint(look, p)) : 'ref' in s || 'x' in s ? atPoint(look, s) : []);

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

/** Keys that only move — the focus, the caret, a list's pick — or close what is open: they press nothing. */
const MOVES = /^(?:shift\+)?(?:tab|esc(?:ape)?|(?:arrow)?(?:up|down|left|right)|page ?(?:up|down)|home|end)$/iu;
/** Enter or Space: a press of the focused control, as a click on it. */
const PRESSING = /^(?:enter|return|space| )$/iu;
const ENTER = /^(?:enter|return)$/iu;
/** Enter with a modifier — ctrl, the command key: the send of a composer, a mail, a comment. */
const SENDS = /^(?:ctrl|control|mod|cmd|command|meta|alt|option)\+.*(?:enter|return)$/iu;
/** A box named for searching, in the languages a site's search is most often named in (`browser/discover.ts`). */
export const SEARCHING = /search|find|query|suche|buscar|rechercher|cerca|pesquisar|zoeken|検索|搜索/iu;
/** A field whose words say what is typed in it goes to someone: a message, a reply, a comment, a chat. */
const COMPOSER = /messag|repl(?:y|ies)|comment|chat|tweet|compos/iu;
/** Whether a key in a field sends what it holds: never from a search — "Search messages" is a search — else Enter
 *  with a modifier, the send of a composer, a mail, a comment; or Enter in a composer or a box with no name. Any
 *  other field's Enter is its form's, a sign-in's, read as a click on it would be. */
const sendsFrom = (key: string, field: { readonly role: string; readonly name: string }): boolean =>
  field.role !== 'searchbox' && !SEARCHING.test(field.name) && (SENDS.test(key) || (ENTER.test(key) && (field.name === '' || COMPOSER.test(field.name))));

/** Whether a key lands where no words say what it does: a send from a field, a shortcut on the page — any key on a
 *  control but Enter and Space, which press it — or a key whose focus the plan never set. */
const unread = (steps: readonly PlanStep[], at: number, look: Look): boolean => {
  const s = steps[at];
  if ((s?.step !== 'key' && s?.step !== 'keys') || MOVES.test(s.text)) return false;
  const focus = focusOf(steps, at, look);
  return focus.length === 0 || focus.some((line) => (isField(line) ? sendsFrom(s.text, elementOf(line)) : !PRESSING.test(s.text)));
};

/** The lines a step will hit, as the tree lists them. */
const targetLines = (steps: readonly PlanStep[], at: number, look: Look): readonly string[] => {
  const s = steps[at];
  const key = s?.step === 'key' || s?.step === 'keys' ? s.text : null;
  return s === undefined ? [] : key === null ? namedBy(s, look) : MOVES.test(key) ? [] : focusOf(steps, at, look);
};
/** The words a step will hit — null when it names nothing the screen or the plan can say. */
export const targetOf = (steps: readonly PlanStep[], at: number, look: Look): string | null => {
  const lines = targetLines(steps, at, look);
  return lines.length === 0 ? null : lines.join(' · ');
};
/** Whether a step's press submits a payment field, as the page itself was read (`protocol.ts` `pays`): any element it
 *  lands on. A screen that carries no such fact — a phone's — says no. */
export const paysOf = (steps: readonly PlanStep[], at: number, look: Look): boolean =>
  targetLines(steps, at, look).map(refOfLine).some((ref) => ref !== null && look.kept.refs.some((r) => r.ref === ref && r.pays === true));

/** The presses with no words of their own: what their plan says of them is all there is to read. */
const WORDLESS: ReadonlySet<string> = new Set(['key', 'keys', 'pointer', 'code']);

/** Whether a step off this machine is one to read (`gated`). */
const readsOff = (s: PlanStep, at: { readonly steps: readonly PlanStep[]; readonly at: number; readonly look: Look; readonly full: boolean }): boolean => {
  if (s.step === 'code' && !at.full) return true;
  return irreversible(s, { line: targetOf(at.steps, at.at, at.look), where: at.look.where, pays: paysOf(at.steps, at.at, at.look) }) || (outcomeOf(s) !== '' && WORDLESS.has(s.step)) || unread(at.steps, at.at, at.look);
};

/** Whether a step is read before it runs: any step its plan says removes something, and — off this machine (`own`:
 *  a page on loopback, the task's own app, #81) — a press on a control that changes the world, a key no words can
 *  be read for, and a wordless press or code in the page its plan says cannot be taken back. Code its plan says nothing of
 *  is read too where a person answers; on full-auto (`full`) it runs, since most of it only reads. */
export const gated = (steps: readonly PlanStep[], at: number, look: Look, o: { readonly own?: boolean; readonly full?: boolean } = {}): boolean => {
  const s = steps[at];
  if (s === undefined) return false;
  if (removes(outcomeOf(s))) return true;
  return !(o.own ?? isLoopbackUrl(look.where)) && readsOff(s, { steps, at, look, full: o.full === true });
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
