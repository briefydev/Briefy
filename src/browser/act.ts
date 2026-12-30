// A tab's side of a batch of acts (`drive/acts.ts`): whether a step's input went out, what the browser's facts came to,
// and what a page only draws. The tab's own hands (`execute.ts`) make the act, whichever browser it is in.
import { GOAL } from '../core/budgets.js';
import { ok, type Result } from '../core/result.js';
import { actsOn, aimsOf, type Acting, type Reading } from '../drive/acts.js';
import type { ActEvent, ActStep, FullLook } from '../drive/hands.js';
import { linesOf } from '../drive/tree.js';
import type { RunStep } from '../drive/plan.js';
import { namedLines } from './eye.js';
import { capped, frameOf, refOfLine, type Snapshot } from './frames.js';
import { isHand, settleAfter } from './hand-steps.js';
import { NUMBERS, type Answer, type Fact, type Ref, type Step } from './protocol.js';
import { UNSENT } from './older.js';

export type { Reading };
type RunAnswer = Extract<Answer, { of: 'run' }>;
export type ActDeps = Pick<Acting, 'read' | 'worded' | 'navigate' | 'heard'> & {
  readonly send: (steps: readonly RunStep[], basis: FullLook, now: FullLook) => Promise<Result<RunAnswer, string>>;
  readonly wait: (w: Step, frame: number) => Promise<Result<RunAnswer, string>>;
  readonly since: (from: number) => readonly Fact[];
  readonly said: readonly string[];
  readonly pictures: readonly string[];
  /** Whether the last press was made by the page's script and not by the browser. */
  readonly scripted: () => boolean;
  /** What became of code that still ran in the page (`page-code.ts`), asked before a batch. */
  readonly code: () => Promise<string | null>;
};

const TOP = 0;
export const UNREAD = 'Briefy cannot read this page, so nothing was sent to it: go to another address';
const UNMADE = 'This step was not made: go by the page as it is now';
const frameOfStep = (s: ActStep): number => { const ref = aimsOf(s)[0]?.ref; return ref === undefined ? TOP : frameOf(ref); };

/** Whether an act landed on a canvas, or keys went to a page that has one. */
const drawnOn = (s: ActStep, { look }: Reading): boolean => {
  const canvases = look.kept.refs.filter((r) => r.role === 'canvas');
  if (s.step === 'keys' || s.step === 'key') return canvases.length > 0;
  return aimsOf(s).some((a) => canvases.some(({ ref, box }) => ref === a.ref || (a.x !== undefined && a.y !== undefined && a.x >= box.x && a.x <= box.x + box.w && a.y >= box.y && a.y <= box.y + box.h)));
};

const factEvent = (f: Fact): readonly ActEvent[] => {
  if (f.kind === 'dialog' && f.data.native === true && f.data.open) return [{ kind: 'dialog', type: f.data.kind ?? 'alert', text: f.data.text }];
  if (f.kind === 'download' && f.data.state === 'done') return [{ kind: 'download', name: f.data.name, ...(f.data.path === undefined ? {} : { path: f.data.path }) }];
  return [];
};
/** A file that has not arrived: started and not done, or failed. One download is one address, which each of its facts
 *  carries; its name can change between them, as the browser may name the file only once it decides where it goes. */
export const fileNotes = (facts: readonly Fact[]): readonly string[] => {
  const last = new Map(facts.flatMap((f) => (f.kind === 'download' ? [[f.data.url, f.data] as const] : [])));
  return [...last.values()].flatMap(({ name, state }) => (state === 'done' ? [] : [state === 'failed' ? `the download of ${name} failed` : `${name} is still being saved`]));
};

/** What each ref a step may name means: what it meant on the basis, with what its press pays with now. */
export const refsFor = (known: ReadonlyMap<string, Ref>, basis: FullLook, now: FullLook): readonly Ref[] => {
  const paying = new Set(now.kept.refs.filter((r) => r.pays === true).map((r) => r.ref));
  return [...new Map([...known, ...basis.kept.refs.map((r) => [r.ref, r] as const)]).values()].map((r) => (paying.has(r.ref) ? { ...r, pays: true } : r));
};
/** The lines a search listed, without the frames that hold nothing it found. */
const heldLines = (found: Snapshot, text: string): readonly string[] => {
  const deep = (line: string): number => line.length - line.trimStart().length;
  const frames = new Set(found.refs.filter((r) => r.role === 'iframe').map((r) => r.ref)), rows: string[] = [];
  const within = (line: string): boolean => deep(rows.at(-1) ?? '') > deep(line);
  for (const line of linesOf(found.text).toReversed()) if (!frames.has(refOfLine(line) ?? '') || line.toLowerCase().includes(text.toLowerCase()) || within(line)) rows.push(line);
  return rows.toReversed();
};
/** The rows that hold some words, for a step that asks for them; from here a step may name them by their refs. */
export const foundIn = (got: Result<Snapshot, string>, text: string, known: Map<string, Ref>): Result<string, string> => {
  if (!got.ok) return got;
  const found = capped(got.value, { refs: NUMBERS.snapshotRefs, chars: GOAL.textChars }), rows = heldLines(found, text);
  if (rows.length === 0) return ok(`no row of the page holds ${JSON.stringify(text)}`);
  for (const r of found.refs) known.set(r.ref, r);
  return ok(`${rows.join('\n')}${found.more > 0 ? '\nNot every row that holds it is listed here: find a longer text' : ''}`);
};
/** Every row and field as code reads them; an extension from before that says what it listed. */
export const wholeOf = (page: Extract<Answer, { of: 'snapshot' }>, kept: FullLook['kept']): Pick<FullLook, 'all' | 'fields'> => ({
  all: page.all === undefined ? kept.lines : [...(page.page === undefined || page.page === '' ? [] : [page.page]), ...namedLines(page.all, page.refs)],
  fields: page.fields ?? kept.refs.flatMap(({ ref, role, name, value }) => (value === undefined ? [] : [{ ref, role, name, value }])),
});

export const tabActs = (d: ActDeps): ReturnType<typeof actsOn> => {
  /** The page as last read named its document. One that names none came from an extension that cannot say what an act
   *  changed: an act that worked would read as one that did not, and be made again. */
  let named = false;
  /** What code that ran on came to, not told yet: the batch was decided without it, and the page may have changed. */
  let since: string | null = null;
  const acts = actsOn({
    ...d,
    read: async () => {
      const now = await d.read();
      if (now.ok) named = now.value.document !== undefined;
      return now;
    },
    send: async (steps, basis, now) => {
      if (!named) return ok({ error: UNSENT, sent: false });
      if (since !== null) {
        const error = `${since}. ${UNMADE}`;
        since = null;
        return ok({ error, sent: false });
      }
      // What stands on it is not known, a payment field too: only a look at it goes there.
      if (now.unread === true && steps.some((s) => s.step !== 'picture')) return ok({ error: UNREAD, sent: false });
      // The browser's own hands act between the page's steps: the answer to their dialog stands before they do.
      const ran = await d.send(steps[0] !== undefined && isHand(steps[0]) ? steps.toReversed() : steps, basis, now);
      return ran.ok ? ok({ error: ran.value.error, sent: ran.value.sent ?? false }) : ran;
    },
    wait: (w, s) => {
      const frame = s === null ? TOP : frameOfStep(s);
      return d.wait({ step: 'wait', ...w, ...(s !== null && w.signal === 'idle' && isHand(s) ? { after: settleAfter(s, frame) } : {}) }, frame);
    },
    since: (from) => { const facts = d.since(from); return { events: facts.flatMap(factEvent), notes: fileNotes(facts) }; },
    said: () => d.said,
    pictures: () => d.pictures,
    drawn: drawnOn,
    otherWay: (s) => (s.step === 'click' && s.ref !== undefined && d.scripted() ? [`the page's own script made this press; a pointer step on ${s.ref} is one the browser makes`] : []),
  });
  return async (steps, basis) => {
    // Another address ends what runs in this page.
    since = steps[0]?.step === 'navigate' ? null : await d.code();
    return acts(steps, basis);
  };
};
