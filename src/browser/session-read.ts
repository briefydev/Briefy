// A recording read as a test (T7, D13 "tests you never write"): the user's own inputs become the steps — a click
// on an element by its words, the text typed into a field, the option chosen — and the document after each one
// becomes what the step is expected to leave: the page's lines, its route, what the console said, what the
// network answered, a picture of the tab when one was taken. Read once from the events (`rrweb.ts` applies
// them), the same way for a recording the user made and for the replay of it (`replay.ts`), so the two are
// compared moment by moment with the same eye. A recording holds no ref: the mirror numbers a page per read,
// and a step here names its element the way a kept flow does — by role and name, with its print beside it.
import { createHash } from 'node:crypto';
import type { Print } from '../drive/flows.js';
import type { Fact, RecordedEvent, Step } from './protocol.js';
import { createDoc, type Doc, type Element_, type Read } from './rrweb.js';

/** One moment of a session: the step that began it — none for the page as it loaded — and what the page was
 *  when the next step began: its route, its lines, the console and network lines heard meanwhile, its picture,
 *  and whether the page had gone quiet before the next step came (`settled`): nothing moved after the step, or
 *  the page said idle after the last thing that did. A person who clicks on before the page settles leaves a
 *  moment whose lines are not the page's answer to the step, and the replay — which waits — is not compared
 *  to them line by line. */
export type Moment = { readonly step: Step | null; readonly print: Print; readonly route: string; readonly lines: readonly string[]; readonly console: readonly string[]; readonly network: readonly string[]; readonly shot: string | null; readonly settled: boolean; /** How much the page cut from a console line, by the line: the first count heard for it. */ readonly consoleCut?: Readonly<Record<string, number>> };
/** A recording as a test: where it began, at what size, its moments — the first is the page as it loaded, so a
 *  session's steps are `moments.length - 1` — and a hash of what it tests, for telling two recordings of the
 *  same browsing apart from one. */
export type Session = { readonly href: string; readonly viewport: { readonly w: number; readonly h: number }; readonly moments: readonly Moment[]; readonly hash: string };

const HASH_CHARS = 16;
const STATUS_FAILED = 0;

/** The words a moment keeps of a fact: the console at error or warn, a request as its verb, path and status. */
const lineOf = (f: Fact): { readonly console: string; readonly cut?: number } | { readonly network: string } | null => {
  if (f.kind === 'console') return { console: `${f.data.level}: ${f.data.text}`, ...(f.data.cut === undefined ? {} : { cut: f.data.cut }) };
  if (f.kind !== 'network') return null;
  return { network: `${f.data.method ?? 'GET'} ${pathOf(f.data.url)} → ${f.data.status === STATUS_FAILED ? 'failed' : String(f.data.status)}` };
};

/** A URL as one app on any origin: its path, query and fragment — what a route is compared by. */
export const pathOf = (url: string): string => {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return url;
  }
};

/** An act as the user made it: a press on an element, or the last value a field was given. */
type Act = { readonly kind: 'click'; readonly id: number } | { readonly kind: 'input'; readonly id: number; readonly text: string; readonly checked: boolean };

/** The step an act is, named by the element's words and printed by its place — or a step with no name, for an
 *  element nobody could call anything, which the replay says it cannot verify. */
const stepOf = (doc: Doc, a: Act): { readonly step: Step; readonly print: Print } => {
  const el = a.kind === 'click' ? doc.pressed(a.id) : doc.element(a.id);
  const print: Print = el === null ? null : { text: el.name, path: el.path };
  const named = (e: Element_ | null): { readonly name: string; readonly role: string } => ({ name: e?.name ?? '', role: e?.role ?? '' });
  if (a.kind === 'click') return { step: { step: 'click', ...named(el) }, print };
  if (el?.tag === 'select') return { step: { step: 'select', ...named(el), value: a.text }, print };
  return { step: { step: 'type', ...named(el), text: a.text }, print };
};

/** Whether the next act carries on the one before: more typing into the same field, or the typing that a press
 *  on the field was for — the press is how a person puts the caret there, and the runner's `type` does it itself. */
const sameField = (a: Act | null, b: Act): boolean => a !== null && b.kind === 'input' && a.id === b.id && (a.kind === 'input' || !b.checked);

type Open = { readonly step: Step | null; readonly print: Print; readonly console: string[]; readonly consoleCut: Record<string, number>; readonly network: string[]; shot: string | null; settled: boolean };

/** A console line kept as it was heard, the line compared as recorded, and its count beside it for a diff to say. */
const heardConsole = (open: Open, line: { readonly console: string; readonly cut?: number }): void => {
  open.console.push(line.console);
  if (line.cut !== undefined && !Object.hasOwn(open.consoleCut, line.console)) open.consoleCut[line.console] = line.cut;
};

/** The hash of what a session tests: its steps and what each leaves, never the pictures or the clock. */
const hashOf = (moments: readonly Moment[]): string => createHash('sha256').update(JSON.stringify(moments.map((m) => [m.step, m.route, m.lines]))).digest('hex').slice(0, HASH_CHARS);

/** The events of one recording read as a session: an act begins a moment, and the moment before it is closed
 *  with the document as it stands. A click on a checkbox is one act, not two: its `input` is what the click did. */
export const readSession = (events: readonly RecordedEvent[]): Session => {
  const doc = createDoc();
  const moments: Moment[] = [];
  let href = '';
  let viewport = { w: 0, h: 0 };
  let open: Open = { step: null, print: null, console: [], consoleCut: {}, network: [], shot: null, settled: true };
  let last: Act | null = null;
  const close = (): void => {
    moments.push({ step: open.step, print: open.print, route: pathOf(doc.href()), lines: doc.lines(), console: open.console, ...(Object.keys(open.consoleCut).length === 0 ? {} : { consoleCut: open.consoleCut }), network: open.network, shot: open.shot, settled: open.settled });
  };
  const begin = (a: Act): void => {
    if (a.kind === 'input' && a.checked && last?.kind === 'click' && last.id === a.id) return;
    if (sameField(last, a)) {
      // The same field, typed further, or pressed just before: the step is the field's last value, the moment stays open.
      open = { ...open, ...stepOf(doc, a) };
      last = a;
      return;
    }
    close();
    open = { ...stepOf(doc, a), console: [], consoleCut: {}, network: [], shot: null, settled: true };
    last = a;
  };
  const heard = (f: Fact): void => {
    // Idle settles the moment; a request answered or a route moved is something that has to settle.
    open.settled = f.kind === 'idle' || (open.settled && f.kind !== 'network' && f.kind !== 'route');
    const line = lineOf(f);
    if (line !== null && 'console' in line) heardConsole(open, line);
    if (line !== null && 'network' in line) open.network.push(line.network);
  };
  const take = (read: Read): void => {
    switch (read.kind) {
      case 'meta':
        if (href === '') href = read.href;
        viewport = { w: read.width, h: read.height };
        return;
      case 'click':
        begin({ kind: 'click', id: read.id });
        return;
      case 'input':
        begin({ kind: 'input', id: read.id, text: read.text, checked: read.checked });
        return;
      case 'shot':
        open.shot = read.data;
        return;
      case 'fact':
        heard(read.fact);
        return;
      case 'mutation':
        open.settled = false;
        return;
      // The snapshot is a read, not a change: a page recorded mid-life is as settled as it was.
      case 'snapshot':
      case 'other':
        return;
    }
  };
  for (const e of events) take(doc.apply(e));
  close();
  return { href, viewport, moments, hash: hashOf(moments) };
};

/** A session's steps, said: what a report lists. */
export const stepsOf = (s: Session): readonly Step[] => s.moments.flatMap((m) => (m.step === null ? [] : [m.step]));
