// A page's frames on the daemon's side (T38): the backend answers one frame at a time — the top document's
// mirror, then each frame's by the number its mirror was named — and this is where they become one page. A
// tree is the top's rows with every frame's under its iframe's line, indented, each box moved by the iframe's
// own so a frame's element is where it is on the page; an iframe whose frame answered nothing is `(closed)`. A
// program runs frame by frame, in the frame each step's ref names (`f3.e7`); a step with no ref runs where the
// step before it did. Pure: what to ask and what to run are the hands' (`execute.ts`), and tested without a
// browser.
import type { Answer, Box, Ref, Step } from './protocol.js';

export type Snapshot = Extract<Answer, { of: 'snapshot' }>;
export type Words = Extract<Answer, { of: 'get_text' }>;

/** A ref's frame: `f3.e7` is in frame 3; `e7` is in the top document, 0. */
export const frameOf = (ref: string): number => {
  const m = /^f(\d+)\./u.exec(ref);
  return m?.[1] === undefined ? 0 : Number(m[1]);
};
/** The ref at the end of a tree line, frame and all — `[e5]`, `[f3.e7]` — or null for a line with none. */
export const REF_IN_LINE = /\s\[((?:f\d+\.)?e\d+)\]/u;
export const refOfLine = (line: string): string | null => REF_IN_LINE.exec(line)?.[1] ?? null;

const INDENT = '  ';
const CLOSED = ' (closed)';
/** What stands on top takes this much of the room before the page under it does. */
const HALF = 0.5;
/** Where rows were left out, and how many. */
const leftOut = (n: number): readonly string[] => (n > 0 ? [`+${String(n)} more`] : []);
/** The rows a line stands for: one, or as many as it says were left out. */
export const saidLeftOut = (line: string): number | null => { const n = /^\s*\+(\d+) more$/u.exec(line)?.[1]; return n === undefined ? null : Number(n); };
/** Counts that stand one after the other, as one: a frame says what it left out, and the page may be cut right there. */
const asOneCount = (lines: readonly string[]): readonly string[] => lines.reduce<readonly string[]>((done, line) => {
  const last = done.at(-1) ?? '', before = saidLeftOut(last), told = saidLeftOut(line);
  return before === null || told === null ? [...done, line] : [...done.slice(0, -1), last.replace(String(before), String(before + told))];
}, []);
const moved = (b: Box, by: Box): Box => ({ x: b.x + by.x, y: b.y + by.y, w: b.w, h: b.h });
const bodyLines = (s: Snapshot): readonly string[] => s.text.split('\n').filter((l) => l !== '');

/** A press's payment fact with its frames' (`protocol.ts` `pays`): one that submits a form pays where a frame inside
 *  that form holds a payment field, or could not be read — none answered, or none was asked — as the worker's own
 *  browser holds a press it cannot read. A press in no form submits the frames no form owns, numbered the same way; the
 *  frames in forms elsewhere on the page (`beside`) make it pay only where one was read and holds a payment field. */
const paying = (s: Snapshot | null | undefined): boolean => s === null || s === undefined || s.payment === true;
const formPays = (r: Ref, frames: ReadonlyMap<number, Snapshot | null>): Ref => (r.form?.some((n) => paying(frames.get(n))) === true || r.beside?.some((n) => frames.get(n)?.payment === true) === true ? { ...r, pays: true } : r);

const movedOf = (all: readonly Snapshot[]): Pick<Snapshot, 'moved'> => {
  const moved = all.map((f) => f.moved), most = moved.includes('place') ? 'place' : moved.find((m) => m !== undefined);
  return most === undefined ? {} : { moved: most };
};
/** What code reads besides, of the top and of its frames. */
const wholeOf = (top: Snapshot, frames: readonly Snapshot[]): Pick<Snapshot, 'all' | 'fields' | 'moved'> => (top.all === undefined ? {} : {
  all: [top, ...frames].flatMap((f) => f.all ?? []),
  fields: [top, ...frames].flatMap((f) => f.fields ?? []),
  ...movedOf([top, ...frames]),
});

/** The top's rows with each frame's under its iframe's line: the frames' refs moved by the iframe's box, their
 *  lines indented one step deeper; an iframe with no frame under it — none named, or one that did not answer —
 *  says `(closed)`. `frames` holds each frame's tree already merged, by the number the iframe row `holds`. */
export const merged = (top: Snapshot, frames: ReadonlyMap<number, Snapshot | null>): Snapshot => {
  const byRef = new Map(top.refs.map((r) => [r.ref, r] as const));
  const refs: Ref[] = [];
  const lines: string[] = [];
  let more = top.more;
  /** The frame under an iframe row: its tree, null for one with none, undefined for a row that is no iframe. */
  const under = (row: Ref | undefined): Snapshot | null | undefined => (row?.role !== 'iframe' ? undefined : row.holds === undefined ? null : (frames.get(row.holds) ?? null));
  for (const line of bodyLines(top)) {
    const ref = refOfLine(line);
    const row = ref === null ? undefined : byRef.get(ref);
    if (row !== undefined) refs.push(formPays(row, frames));
    const tree = under(row);
    if (tree === undefined || row === undefined) lines.push(line);
    else if (tree === null) lines.push(`${line}${CLOSED}`);
    else {
      lines.push(line, ...bodyLines(tree).map((l) => `${INDENT}${l}`));
      refs.push(...tree.refs.map((r) => ({ ...r, ...(row.onTop === true ? { onTop: true as const } : {}), box: moved(r.box, row.box) })));
      more += tree.more;
    }
  }
  const payment = top.payment === true || [...frames.values()].some(paying);
  // A frame read only for its payment fact shows the user nothing, so none of its words are the page's.
  const listed = top.refs.flatMap((r) => (under(r) ?? []));
  return { ...top, ...wholeOf(top, listed), ...(payment ? { payment } : {}), refs, text: lines.join('\n'), more };
};

type Room = { readonly refs: number; readonly chars: number };
/** The page's caps, once, over the merged tree (T38: `SNAPSHOT_REFS` and `SNAPSHOT_CHARS` are the page's, not a
 *  frame's), by the rule each document was cut by (`extension/content-plain.ts` `fit`): every frame's row, then what
 *  stands on top in up to half the room, then the page from its start to the first row that does not fit. How many rows
 *  were left out is said where they stood. */
export const capped = (s: Snapshot, caps: Room): Snapshot => {
  const byRef = new Map(s.refs.map((r) => [r.ref, r] as const));
  const rows = bodyLines(s).map((line) => { const ref = refOfLine(line), row = ref === null ? undefined : byRef.get(ref); return { line, row, cost: { refs: row === undefined ? 0 : 1, chars: line.length + 1 } }; });
  const less = (a: Room, b: Room): Room => ({ refs: a.refs - b.refs, chars: a.chars - b.chars });
  const kept = new Set(rows.filter((r) => r.row?.role === 'iframe'));
  let left: Room = [...kept].reduce<Room>((room, r) => less(room, r.cost), caps);
  const fill = (among: typeof rows, share: Room): void => {
    let own = share;
    for (const r of among) {
      if (kept.has(r)) continue;
      own = less(own, r.cost);
      if (own.refs < 0 || own.chars < 0) return;
      kept.add(r);
      left = less(left, r.cost);
    }
  };
  fill(rows.filter((r) => r.row?.onTop === true), { refs: Math.min(left.refs, caps.refs * HALF), chars: Math.min(left.chars, caps.chars * HALF) });
  fill(rows, left);
  if (kept.size === rows.length) return s;
  const lines: string[] = [];
  let out = 0, more = s.more;
  for (const r of rows) {
    if (kept.has(r)) {
      lines.push(...leftOut(out), r.line);
      out = 0;
    } else {
      const told = saidLeftOut(r.line);
      out += told ?? 1;
      more += told === null ? 1 : 0;
    }
  }
  return { ...s, refs: rows.flatMap((r) => (r.row !== undefined && kept.has(r) ? [r.row] : [])), text: asOneCount([...lines, ...leftOut(out)]).join('\n'), more };
};

/** The page's words with each frame's after them, under the iframe's name — the top's title and table stay
 *  the page's. */
export const wordsMerged = (top: Words, frames: readonly (readonly [string, Words])[]): Words => ({ ...top, text: [top.text, ...frames.flatMap(([name, w]) => (w.text === '' ? [] : [`[iframe "${name}"]`, w.text]))].filter((t) => t !== '').join('\n') });

/** A program cut into runs by frame: each step goes to the frame its ref names, and a step with no ref — a
 *  wait, a check, a key, a step by its words — to the frame the step before it went to (`from` for the first).
 *  In order, as one program: the runs are the same steps, only asked of one runner each. */
export type Segment = { readonly frame: number; readonly steps: readonly Step[] };
export const segments = (steps: readonly Step[], from: number): readonly Segment[] => {
  const out: Segment[] = [];
  let frame = from;
  for (const s of steps) {
    const ref = 'ref' in s ? s.ref : undefined;
    if (ref !== undefined) frame = frameOf(ref);
    const last = out.at(-1);
    if (last?.frame === frame) out[out.length - 1] = { frame, steps: [...last.steps, s] };
    else out.push({ frame, steps: [s] });
  }
  return out;
};

/** A step that may be at home in another frame when its own says it is not there: one by its words
 *  (`nothing called …`), or a check of the page's words (`expected text …`) — never a step by ref, never a wait. */
export const elsewhere = (step: Step, error: string): boolean => {
  if ('ref' in step && step.ref !== undefined) return false;
  if (step.step === 'expect') return step.fact === 'text' && error.includes('does not hold');
  return error.includes('nothing called');
};
