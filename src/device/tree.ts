// A screen's accessibility tree as refs (T22, D4 "the tree, not the pixels"): the nodes a phone lists — an iOS
// element with its type, label, value and frame; an Android node with its class, text, description and bounds —
// become the ref shape the browser's mirror answers, so `drive/tree.ts` keeps, diffs and fingerprints a screen
// exactly as it does a page. A ref is stable the way the mirror's is: the same element — the same role, name and
// resource id, in the same ordinal among its like — keeps the same `e<n>` from read to read, a new element gets
// a new number, and every ref is stale after a `screen` fact (`facts.ts`), never guessed at. The lines are the
// mirror's: `role "name" [ref]` for what can be acted on, `role "name"` for what is only said.
import { createHash } from 'node:crypto';
import type { Ref } from '../browser/protocol.js';
import type { Snapshot } from '../drive/tree.js';
import { TREELESS_BELOW } from './protocol.js';

/** One node as either platform lists it, before it is a ref. */
export type Node = { readonly role: string; readonly name: string; readonly box: Ref['box']; readonly id?: string; readonly value?: string; readonly checked?: boolean; readonly disabled?: boolean; readonly selected?: boolean };

/** The roles a plan can act on: the rest are said without a ref. */
const ACTED_ON: ReadonlySet<string> = new Set(['button', 'textbox', 'switch', 'checkbox', 'radio', 'tab', 'link', 'slider', 'cell', 'menuitem', 'element']);
/** Roles that carry no words of their own and are never listed — the keyboard and its keys among them: a plan
 *  types, it never taps a key. */
const SILENT: ReadonlySet<string> = new Set(['application', 'group', 'window', 'keyboard', 'key', 'other']);

/** An `element` — a pressable with no role — is acted on only when it has a name; the rest by their role. */
export const canAct = (n: Node): boolean => ACTED_ON.has(n.role) && (n.role !== 'element' || n.name !== '');

/** A node the tree says something about: it can be acted on, or it has words. */
const listed = (n: Node): boolean => (canAct(n) || n.name !== '') && !SILENT.has(n.role);

const refLine = (r: Ref): string => `${r.role} "${r.name}" [${r.ref}]${r.value === undefined ? '' : ` = "${r.value}"`}${r.checked === undefined ? '' : r.checked ? ' checked' : ' unchecked'}${r.disabled === true ? ' disabled' : ''}`;

/** What a ref is keyed by across reads: role, name and resource id; a `value` is what the user typed and a
 *  `box` is where the screen put it, and neither makes a new element. */
const identity = (n: Node): string => `${n.role}|${n.name}|${n.id ?? ''}`;

const near = (a: Node, b: Node): boolean => a.box.y < b.box.y + b.box.h && b.box.y < a.box.y + a.box.h;
/** What tells an element from another of its role and name: its own state, the words beside it and the nearest ones above
 *  and below. */
const guardOf = (n: Node, among: readonly Node[]): string => {
  const others = among.filter((x) => x !== n && x.name !== ''), beside = others.filter((x) => near(x, n));
  const above = others.filter((x) => x.box.y + x.box.h <= n.box.y).sort((a, b) => b.box.y + b.box.h - a.box.y - a.box.h)[0];
  const below = others.filter((x) => x.box.y >= n.box.y + n.box.h).sort((a, b) => a.box.y - b.box.y)[0];
  return createHash('sha256').update(JSON.stringify([n.role, n.name, n.value, n.checked, n.disabled, beside.map((x) => x.name), above?.name, below?.name])).digest('base64url');
};

export type Refs = {
  /** The nodes of one read as a snapshot: refs for what can be acted on, lines for the rest, stable numbers. */
  readonly snapshot: (nodes: readonly Node[]) => Snapshot;
  /** A `screen` fact: every ref from before it is stale, and the next read numbers afresh — never reusing a number. */
  readonly moved: () => void;
  /** Where a ref is now, as of the last read, or null. */
  readonly boxOf: (ref: string) => Ref | null;
  /** The last read's refs, for a search by words. */
  readonly last: () => readonly Ref[];
};

export const createRefs = (): Refs => {
  let next = 0;
  let numbers = new Map<string, string>();
  let lastRefs: Ref[] = [];
  return {
    snapshot: (nodes) => {
      const ordinal = new Map<string, number>();
      const seen = new Map<string, string>();
      const refs: Ref[] = [];
      const lines: string[] = [];
      const shown = nodes.filter(listed);
      for (const n of shown) {
        if (!canAct(n)) {
          lines.push(`${n.role} "${n.name}"`);
          continue;
        }
        const key = identity(n);
        const nth = ordinal.get(key) ?? 0;
        ordinal.set(key, nth + 1);
        const keyed = `${key}#${String(nth)}`;
        let ref = numbers.get(keyed);
        if (ref === undefined) {
          next += 1;
          ref = `e${String(next)}`;
        }
        seen.set(keyed, ref);
        const r: Ref = { ref, role: n.role, name: n.name, box: n.box, guard: guardOf(n, shown), ...(n.value === undefined ? {} : { value: n.value }), ...(n.checked === undefined ? {} : { checked: n.checked }), ...(n.disabled === undefined ? {} : { disabled: n.disabled }) };
        refs.push(r);
        lines.push(refLine(r));
      }
      numbers = seen;
      lastRefs = refs;
      return { of: 'snapshot', refs, text: lines.join('\n'), more: 0 };
    },
    moved: () => {
      numbers = new Map();
    },
    boxOf: (ref) => lastRefs.find((r) => r.ref === ref) ?? null,
    last: () => lastRefs,
  };
};

/** A screen with too few named nodes to plan on: a canvas, a game, a chart — the eye's (T6), never a loop's. */
export const treeless = (nodes: readonly Node[]): boolean => nodes.filter(listed).length < TREELESS_BELOW;

/** The words on the screen, top to bottom: what `text` waits and expects read, and what the planner is shown. */
export const wordsOf = (nodes: readonly Node[]): string => nodes.filter((n) => n.name !== '' && !SILENT.has(n.role)).map((n) => (n.value === undefined || n.value === '' ? n.name : `${n.name}: ${n.value}`)).join('\n');

/** The first node called so — the same words, else the words within — of the role when one is given. */
export const findNamed = (refs: readonly Ref[], name: string, role: string | undefined): Ref | null => {
  const want = name.trim().toLowerCase();
  const fits = (r: Ref): boolean => role === undefined || role === '' || r.role === role;
  return refs.find((r) => fits(r) && r.name.toLowerCase() === want) ?? refs.find((r) => fits(r) && r.name.toLowerCase().includes(want)) ?? null;
};

const HALF = 2;
/** The centre of a box: where a tap lands. */
export const centre = (box: Ref['box']): { readonly x: number; readonly y: number } => ({ x: Math.round(box.x + box.w / HALF), y: Math.round(box.y + box.h / HALF) });
