// The browser's own hands, as the planner writes them (2026-09-24, the owner: "it should be able to do anything —
// lets not limit things"). The page's runner (`protocol.ts step`) clicks and types as a script can; these are what
// a person does that a script cannot: a pointer held down along any path — a drag, a signature, a line on a
// canvas, a right-click, a double-click — real keys, the wheel over a map, a file put into a picker or dropped on
// a zone, a paste of text or an image, and code run in the page for what no hand reaches. Each names where by an
// element's ref — `dx`/`dy` a fraction of its box, the centre when unsaid — or by viewport pixels, `x`/`y`, for a
// canvas read off a picture. The daemon makes them (`hand-acts.ts`) with the browser's own debugger, on either
// backend, between the runner's batches (`hand-run.ts`).
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { foreseen } from '../drive/steps.js';

/** Where a hand goes: an element's box at a fraction of it, or a point of the viewport in CSS pixels. */
const point = z.object({ ref: z.string().optional(), dx: z.number().min(0).max(1).optional(), dy: z.number().min(0).max(1).optional(), x: z.number().optional(), y: z.number().optional() });
export type Point = z.infer<typeof point>;

/** A file on this machine, by its absolute path (`~` is the home): what a picker, a drop or a paste is given. */
const files = z.array(z.string().min(1)).min(1);
/** A file as it is named, as a path: `~/` is the home. */
export const pathOf = (file: string): string => (file.startsWith('~/') ? join(homedir(), file.slice('~/'.length)) : file);
const button = z.enum(['left', 'right', 'middle']);
/** A triple-click selects a paragraph; past it is no hand's. */
const MAX_CLICKS = 3;
/** A key held down is a key pressed this often in a row, at most. */
const MAX_TIMES = 50;

export const handStep = z.discriminatedUnion('step', [
  /** The pointer: pressed at the first point, carried through the rest, let go at the last — one point is a click
   *  (`count` 2 a double-click, `button` right a context menu), more is a drag or a stroke. */
  z.object({ step: z.literal('pointer'), path: z.array(point).min(1), button: button.optional(), count: z.number().int().min(1).max(MAX_CLICKS).optional(), ...foreseen }),
  /** An element carried to another place or element: a card across a board, a slider's thumb, a node on a canvas. */
  z.object({ step: z.literal('drag'), ...point.shape, to: point, ...foreseen }),
  /** Files into the picker the press at the point opens — the page's own Upload button, a hidden input's label. */
  z.object({ step: z.literal('upload'), ...point.shape, files, ...foreseen }),
  /** Files dropped on a drop zone, as from the desktop. */
  z.object({ step: z.literal('drop'), ...point.shape, files, ...foreseen }),
  /** A paste where the point is, or where the focus is: text, or files — an image into a chat, a doc, a canvas. */
  z.object({ step: z.literal('paste'), ...point.shape, text: z.string().optional(), files: files.optional(), ...foreseen }),
  /** Real keys, as a keyboard sends them: one chord (`ctrl+shift+k`, `Delete`, `ArrowDown`), `times` in a row. */
  z.object({ step: z.literal('keys'), text: z.string().min(1), times: z.number().int().min(1).max(MAX_TIMES).optional(), ...foreseen }),
  /** The wheel over a point: a map zoomed, a canvas panned, a list that scrolls inside itself. */
  z.object({ step: z.literal('wheel'), ...point.shape, deltaX: z.number().optional(), deltaY: z.number().optional() }),
  /** Code run in the page, the body of an async function: what it returns is read back. For what no hand
   *  reaches — a value the page keeps, a list read whole, an app's own API. */
  z.object({ step: z.literal('code'), js: z.string().min(1), ...foreseen }),
]);
export type HandStep = z.infer<typeof handStep>;

const HANDS: ReadonlySet<string> = new Set(handStep.options.map((o) => o.shape.step.value));
/** Whether a step is the browser's own hands' rather than the page's runner's. */
export const isHand = (s: { readonly step: string }): s is HandStep => HANDS.has(s.step);

/** Every ref a hand step names: its own point, a drag's target, a path's points. */
export const refsOfHand = (s: HandStep): readonly string[] => {
  const own = 'ref' in s && s.ref !== undefined ? [s.ref] : [];
  if (s.step === 'drag') return s.to.ref === undefined ? own : [...own, s.to.ref];
  if (s.step === 'pointer') return s.path.flatMap((p) => (p.ref === undefined ? [] : [p.ref]));
  return own;
};

const at = (p: Point): string => p.ref ?? (p.x === undefined ? 'focus' : `${String(Math.round(p.x))},${String(Math.round(p.y ?? 0))}`);
const names = (list: readonly string[]): string => list.map((f) => f.split('/').at(-1) ?? f).join(', ');
const pasted = (s: Extract<HandStep, { step: 'paste' }>): string => (s.files === undefined ? JSON.stringify(s.text ?? '') : names(s.files));
const clicked = (s: Extract<HandStep, { step: 'pointer' }>): string => `${s.button ?? 'left'}${(s.count ?? 1) === 1 ? '' : ` ×${String(s.count)}`} ${s.path.map(at).join(' → ')}`;
const wheeled = (s: Extract<HandStep, { step: 'wheel' }>): string => `${at(s)} ${String(s.deltaX ?? 0)},${String(s.deltaY ?? 0)}`;
const times = (n: number | undefined): string => (n === undefined ? '' : ` ×${String(n)}`);
/** A hand step in a line: `drag e4 → e9`, `upload e7 cv.pdf`, `keys ctrl+z ×3`, `code 120 chars`. */
export const handSaid = (s: HandStep): string => {
  switch (s.step) {
    case 'pointer':
      return clicked(s);
    case 'drag':
      return `${at(s)} → ${at(s.to)}`;
    case 'upload':
    case 'drop':
      return `${at(s)} ${names(s.files)}`;
    case 'paste':
      return `${at(s)} ${pasted(s)}`;
    case 'keys':
      return `${s.text}${times(s.times)}`;
    case 'wheel':
      return wheeled(s);
    case 'code':
      return `${String(s.js.length)} chars`;
  }
};
