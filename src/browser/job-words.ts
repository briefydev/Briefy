// A goal's steps in a person's words: what kind of step it is, and what the page calls the element it is on. Nothing is
// guessed. An element with no name is called by its kind, and the text typed into a field is said only once the page
// itself lists it, which it never does for a password.
import { siteOf } from '../core/site.js';
import type { Look } from '../drive/hands.js';
import type { PlanStep } from '../drive/plan.js';
import { failedKind, lineOf, wordsOn } from '../drive/heal.js';
import type { Ref } from './protocol.js';

/** While it is made, once it is, and where it could not be. */
type Verb = { readonly doing: string; readonly did: string; readonly not: string };
export type StepWords = { readonly verb: Verb; readonly what: string };

const PRESS: Verb = { doing: 'Pressing', did: 'Pressed', not: 'Could not press' }, SCROLL: Verb = { doing: 'Scrolling', did: 'Scrolled', not: 'Could not scroll' }, ADD: Verb = { doing: 'Adding', did: 'Added', not: 'Could not add' };
const CHOOSE: Verb = { doing: 'Choosing', did: 'Chose', not: 'Could not choose' }, MOVE: Verb = { doing: 'Moving', did: 'Moved', not: 'Could not move' }, POINT: Verb = { doing: 'Pointing at', did: 'Pointed at', not: 'Could not point at' };
const TICK: Verb = { doing: 'Ticking', did: 'Ticked', not: 'Could not tick' }, UNTICK: Verb = { doing: 'Unticking', did: 'Unticked', not: 'Could not untick' };
/** A step that is only the page's own time has none. */
const VERBS: Readonly<Record<Exclude<PlanStep['step'], 'wait' | 'ask'>, Verb>> = {
  click: PRESS, tap: PRESS, pointer: PRESS, key: PRESS, keys: PRESS, hover: POINT, scroll: SCROLL, swipe: SCROLL, wheel: SCROLL, select: CHOOSE, drag: MOVE, upload: ADD, drop: ADD,
  type: { doing: 'Filling in', did: 'Filled in', not: 'Could not fill in' }, paste: { doing: 'Pasting', did: 'Pasted', not: 'Could not paste' }, dialog: { doing: 'Answering', did: 'Answered', not: 'Could not answer' },
  find: { doing: 'Looking for', did: 'Looked for', not: 'Could not look for' },
  navigate: { doing: 'Opening', did: 'Opened', not: 'Could not open' }, code: { doing: 'Running', did: 'Ran', not: 'Could not run' }, picture: { doing: 'Taking', did: 'Took', not: 'Could not take' }, expect: { doing: 'Checking', did: 'Checked', not: 'Checked' },
};
/** The kinds with one object, whatever they are on. */
const OBJECT: Readonly<Partial<Record<PlanStep['step'], string>>> = { scroll: '', swipe: '', wheel: '', code: 'a script in the page', picture: 'a picture of the page', expect: 'the page', dialog: 'the browser’s question' };

/** The site of an address as a person names it, with its port where it has one. */
export const siteSaid = (url: string): string => {
  const at = URL.canParse(url) ? new URL(url) : null;
  if (at === null || at.hostname === '') return 'a page';
  return `${siteOf(at.hostname)}${at.port === '' ? '' : `:${at.port}`}`;
};

type Element = { readonly role: string; readonly name: string; readonly checked?: boolean | undefined };
const refIn = (s: PlanStep): string | undefined => (s.step === 'pointer' ? s.path[0]?.ref : 'ref' in s ? s.ref : undefined);
const elementOf = (s: PlanStep, on: Look | undefined): Element | undefined => {
  if ('name' in s && s.name !== undefined) return { role: s.role ?? '', name: s.name };
  const ref = refIn(s);
  if (ref === undefined || on === undefined) return undefined;
  return on.kept.refs.find((r: Ref) => r.ref === ref) ?? wordsOn(lineOf(on, ref)) ?? undefined;
};

const KINDS: ReadonlyMap<string, string> = new Map([['textbox', 'a field'], ['searchbox', 'a search field'], ['combobox', 'a list'], ['listbox', 'a list'], ['generic', 'a part of the page'], ['', 'a part of the page']]);
const called = (el: Element | undefined): string => {
  if (el === undefined) return 'a part of the page';
  return el.name.trim() !== '' ? el.name : KINDS.get(el.role) ?? `${'aeiou'.includes(el.role.charAt(0)) ? 'an' : 'a'} ${el.role}`;
};

const TICKED: ReadonlySet<string> = new Set(['checkbox', 'switch', 'menuitemcheckbox']);
const CHOSEN: ReadonlySet<string> = new Set(['radio', 'option', 'menuitemradio']);
const pressed = (el: Element | undefined): Verb => {
  if (el === undefined) return PRESS;
  if (TICKED.has(el.role)) return el.checked === true ? UNTICK : TICK;
  return CHOSEN.has(el.role) ? CHOOSE : PRESS;
};
const verbOf = (s: Exclude<PlanStep, { step: 'wait' | 'ask' }>, el: Element | undefined): Verb => {
  if (s.step === 'pointer' && s.path.length > 1) return MOVE;
  return s.step === 'click' || s.step === 'tap' || s.step === 'pointer' ? pressed(el) : VERBS[s.step];
};

const filesSaid = (files: readonly string[]): string => files.map((f) => f.split('/').at(-1) ?? f).join(', ');
const LONE = /^.$/su;
/** One character pressed can be a piece of something typed, so it is not said. */
const keySaid = (key: string): string => (LONE.test(key) ? 'a key' : key);
/** What a step names itself, whatever element it is on. */
const ownWords = (s: PlanStep): string | null => {
  if (s.step === 'navigate') return siteSaid(s.url);
  if (s.step === 'select') return s.value;
  return s.step === 'find' ? s.text : null;
};
const whatOf = (s: PlanStep, el: Element | undefined): string => {
  const own = ownWords(s);
  if (own !== null) return own;
  if (s.step === 'key' || s.step === 'keys') return keySaid(s.text);
  if ('files' in s && s.files !== undefined) return filesSaid(s.files);
  if (s.step === 'paste') return 'text';
  return s.step === 'type' && s.secret !== undefined ? `the kept ${s.secret}` : called(el);
};

/** A step in words, by the page it was planned on; null for one that is only the page's own time. */
export const stepWords = (s: PlanStep, on?: Look): StepWords | null => {
  if (s.step === 'wait' || s.step === 'ask') return null;
  const el = elementOf(s, on);
  return { verb: verbOf(s, el), what: OBJECT[s.step] ?? whatOf(s, el) };
};

/** The text a step typed, where the page lists it as what the field holds now. */
export const typedSeen = (s: PlanStep, now: { readonly fields: readonly { readonly ref: string; readonly value?: string | undefined }[] }): string | null => {
  if (s.step !== 'type' || s.secret !== undefined || s.ref === undefined || s.text === '') return null;
  return now.fields.some((f) => f.ref === s.ref && f.value === s.text) ? s.text : null;
};

/** Why a step failed, with the element's name for its ref and never what was typed. */
export const whySaid = (why: string, s: PlanStep, what: string): string => {
  const kind = failedKind(why);
  if (kind === 'covered') return 'Something else was in front of it';
  if (kind === 'changed') return 'It changed after the page was read';
  const ref = refIn(s), typed = s.step === 'type' ? s.text : '';
  const said = typed === '' ? why : why.replaceAll(typed, '…');
  return ref === undefined ? said : said.split(' ').map((word) => (word === ref ? what : word)).join(' ');
};
