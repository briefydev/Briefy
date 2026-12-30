// Whether the page shows what the model says it does. A goal that changed something is proven by a text that was not
// there before the first change, or by one that was and is gone: a text that stood there all along proves nothing. A
// goal that only read is proven by the lines it was shown.
import { REF_IN_LINE, refOfLine } from '../browser/frames.js';
import type { Field } from '../browser/protocol.js';
import type { FullLook, Receipt } from './hands.js';
import type { Done } from './move.js';
import { isPress } from './simulate.js';

const LETTER = /[\p{L}\p{N}]/u;
const inWord = (c: string | undefined): boolean => c !== undefined && LETTER.test(c);
const plain = (text: string): string => text.replace(/\s+/gu, ' ').trim().toLowerCase();
/** The lines as one text, without the refs: a control drawn anew is not a new text. */
const textOf = (lines: Iterable<string>): string => plain([...lines].map((l) => l.replace(REF_IN_LINE, '')).join(' '));

/** Whether `text` holds these words whole: 40 is not in 140. */
const holds = (text: string, words: string): boolean => {
  const want = textOf([words]);
  if (want === '') return false;
  for (let at = text.indexOf(want); at >= 0; at = text.indexOf(want, at + 1)) {
    const cut = (inWord(want[0]) && inWord(text[at - 1])) || (inWord(want.at(-1)) && inWord(text[at + want.length]));
    if (!cut) return true;
  }
  return false;
};

type Judged = { readonly ok: true; readonly by: 'page' | 'picture' } | { readonly ok: false; readonly why: string };
/** An act as it was made; `changes`: it may have left something changed. */
type MadeAct = { readonly r: Receipt; readonly changes: boolean };
export type Proof = {
  /** The screen as read again. */
  readonly saw: (look: FullLook) => void;
  /** An act that may change something is about to go out: what was read so far is how it was before. */
  readonly changing: () => void;
  /** Acts sent together, and the screens around them. */
  readonly acted: (made: readonly MadeAct[], before: FullLook, after: FullLook) => void;
  /** `open`: the last change is not known to have worked, so only what is new since it proves the goal. */
  readonly judge: (done: Done, o: { readonly pictured: boolean; readonly open: boolean }) => Judged;
};

const quoted = (texts: readonly string[]): string => texts.map((t) => `"${t}"`).join(', ');

/** As much of a value as a line shows before it is cut. */
const VALUE_HEAD = 59;
/** What a control holds: its value, or for a row that is typed into its words. */
const heldIn = (f: Field): string | undefined => (f.typed === true ? f.name : f.value);
/** The controls an act of ours put a value in: the one it named, and any that holds what was sent and did not before. */
const filledBy = ({ step }: Receipt, before: FullLook, after: FullLook, now: (ref: string) => readonly string[]): readonly string[] => {
  const put = step.step === 'select' ? step.value : step.step === 'type' || step.step === 'paste' || step.step === 'keys' ? step.text : undefined;
  if (put === undefined || put === '') return [];
  const head = put.slice(0, VALUE_HEAD), was = new Map(before.fields.map((f) => [f.ref, heldIn(f)])), aims = 'ref' in step && step.ref !== undefined ? now(step.ref) : [];
  // What is typed in an editor stands in rows of their own, line by line.
  return after.fields.filter((f) => heldIn(f) !== undefined && (aims.includes(f.ref) || (heldIn(f) !== was.get(f.ref) && (f.typed === true || heldIn(f)?.includes(head) === true)))).map((f) => f.ref);
};
/** The refs that a control of the screen before has on a page whose rows were all named anew: of every control with its
 *  role and name, since nothing tells which of several it is. */
const renamed = (before: FullLook, after: FullLook) => (ref: string): readonly string[] => {
  const was = before.fields.find((f) => f.ref === ref);
  return was === undefined ? [] : after.fields.filter((f) => f.role === was.role && f.name === was.name).map((f) => f.ref);
};
/** Whether the rows of the same page were all named anew between two looks. A look without `load` (other hands, an
 *  older extension) is never renamed. */
const isRenamed = (was: FullLook, now: FullLook): boolean => was.load !== undefined && was.load === now.load && was.document !== now.document;
const kept = (ref: string): readonly string[] => [ref];
/** The values a goal put in controls itself. Once a press followed they show what was sent, not what was taken; in
 *  another document they are the site's own again. */
type Filled = {
  /** The screen read again after `was`: what the goal filled follows its rows to their new refs. */
  readonly saw: (was: FullLook, now: FullLook) => void;
  readonly after: Proof['acted'];
  /** The screen without the values that a press has sent since. */
  readonly without: (look: FullLook) => readonly string[];
  /** A line as the page had it before the goal typed in it. */
  readonly untyped: (line: string) => string;
};
const filledOf = (): Filled => {
  const typed = new Map<string, string>();
  const cut = (look: FullLook, refs: ReadonlySet<string>): ReadonlyMap<string, string> => {
    const values = new Map(look.fields.flatMap((f) => { const held = heldIn(f); return held === undefined || !refs.has(f.ref) ? [] : [[f.ref, f.typed === true ? held : ` = "${held}"`] as const]; }));
    return new Map(look.all.flatMap((l) => { const value = values.get(refOfLine(l) ?? ''); return value === undefined ? [] : [[l, l.replace(value, () => '')] as const]; }));
  };
  let fresh: readonly string[] = [], sent: ReadonlySet<string> = new Set();
  const learn = (look: FullLook, refs: readonly string[]): void => { for (const [line, bare] of cut(look, new Set(refs))) typed.set(line, bare); };
  return {
    saw: (was, look) => {
      if (!isRenamed(was, look)) return;
      const now = renamed(was, look);
      fresh = fresh.flatMap(now);
      sent = new Set([...sent].flatMap(now));
      learn(look, [...fresh, ...sent]);
    },
    // What was filled is under the refs of `after` already (`saw`); the acts name the refs of the screen before.
    after: (made, was, after) => {
      const now = isRenamed(was, after) ? renamed(was, after) : kept;
      const before = { ...was, fields: was.fields.flatMap((f) => now(f.ref).map((ref) => ({ ...f, ref }))) };
      for (const { r } of made) {
        const filled = filledBy(r, before, after, now);
        learn(after, filled);
        if (filled.length > 0) fresh = [...fresh, ...filled];
        // Any press: what one is declared to do is the model's own word.
        else if (isPress(r.step) && r.outcome !== 'failed' && r.outcome !== 'held') { sent = new Set([...sent, ...fresh]); fresh = []; }
        if (r.events.some((e) => e.kind === 'page' || e.kind === 'tab')) { fresh = []; sent = new Set(); }
      }
    },
    without: (look) => { const bare = cut(look, sent); return look.all.map((l) => bare.get(l) ?? l); },
    untyped: (line) => typed.get(line) ?? line,
  };
};

type Open = { readonly open: boolean };
type Texts = ReadonlyMap<string, string>;
export const proofOf = (first: FullLook): Proof => {
  const pages = new Map<string, Set<string>>(), filled = filledOf();
  let look = first, before: string | null = null, priorShown = '', known: Texts | null = null, prior: Texts = new Map();
  const saw = (now: FullLook): void => {
    filled.saw(look, now);
    look = now;
    const lines = pages.get(now.where) ?? new Set<string>();
    for (const line of now.all) lines.add(line);
    pages.set(now.where, lines);
  };
  saw(first);
  const byPage = (): Texts => new Map([...pages].map(([where, lines]) => [where, textOf(lines)]));
  const everLines = (): readonly string[] => [...pages.values()].flatMap((lines) => [...lines]);
  const everSeen = (): string => textOf(everLines());
  const untyped = (lines: Iterable<string>): string => textOf([...lines].map(filled.untyped));
  const shownNow = (): Texts => new Map([[look.where, textOf(look.all)]]);

  const goneWhy = (gone: readonly string[], now: string, { open }: Open): string | null => {
    const still = gone.filter((t) => holds(now, t));
    if (still.length > 0) return `the page still shows ${quoted(still)}`;
    // Another page never had it: only the page that showed it can show that it is gone.
    const was = (open ? prior : known ?? byPage()).get(look.where) ?? '', unseen = gone.filter((t) => !holds(was, t));
    return unseen.length === 0 ? null : `${quoted(unseen)} was not on this page before ${open ? 'your last change, which is not known to have worked' : 'your last change'}, so its absence here proves nothing: go back to the page that showed it and look`;
  };
  const showsWhy = (shows: readonly string[], { open }: Open): string | null => {
    const old = open ? priorShown : before;
    const fresh = old === null ? shows : shows.filter((t) => !holds(old, t));
    if (fresh.length === 0) return `${quoted(shows)} stood on the page before ${open ? 'your last change, which is not known to have worked' : 'anything was changed'}`;
    const taken = `${textOf(filled.without(look))} ${old === null ? untyped(everLines()) : ''}`;
    return fresh.some((t) => holds(taken, t)) ? null : `${quoted(fresh)} stands only in a field you filled yourself, which does not show that it was taken`;
  };
  const refused = (done: Done, o: Open): string | null => {
    // Every text is missing there, and the lines are not the site's.
    if (look.unread === true && (before !== null || done.gone.length > 0)) return 'this page cannot be read, so it proves nothing: open a page that shows what came of it';
    const now = textOf(look.all), missing = done.shows.filter((t) => !holds(now, t));
    // A goal that only read may rest on a page it has left.
    const unread = before === null ? missing.filter((t) => !holds(everSeen(), t)) : missing;
    if (unread.length > 0) return `the page does not show ${quoted(unread)}`;
    return done.gone.length > 0 ? goneWhy(done.gone, now, o) : showsWhy(done.shows, o);
  };
  const mark = (): void => { prior = shownNow(); priorShown = untyped(look.all); };
  return {
    saw,
    changing: () => { before ??= untyped(everLines()); known = byPage(); mark(); },
    acted: (made, was, after) => {
      filled.after(made, was, after);
      // Nothing tells which of several changes put a text there, so none stands in for the last.
      if (made.filter(({ changes }) => changes).length > 1) mark();
    },
    judge: (done, { pictured, open }) => {
      if (done.shows.length + done.gone.length === 0) {
        if (done.picture === true && pictured) return { ok: true, by: 'picture' };
        return { ok: false, why: done.picture === true ? 'no picture was taken after the last act' : 'no text of the page was named that proves it' };
      }
      const why = refused(done, { open });
      return why === null ? { ok: true, by: 'page' } : { ok: false, why };
    },
  };
};
