// The eye (T6, D4), and the one rule the owner set on 2026-09-19: **do not make the look faster — make it rare,
// early and once.** A model look at a screen costs about a second whatever the runtime and whatever the machine
// (measured: `notes/research-eyes-2026-09.md`), so the way to be fast is to need one almost never.
//
// - **Rare.** The describing tree (T6 row 1) and the app's own code names (row 2) name nearly everything with no
//   picture at all. Only a ref the page leaves with no name reaches here, and at most `EYE.refs` of them.
// - **Early.** A screen read is a screen looked at: the looks start the moment the snapshot comes back and run
//   while the planner's turn runs, so the wait is the planner's, not the user's. Nothing here is awaited on the
//   way in; the answers are taken when the acts are about to run.
// - **Once.** What a look found is kept per `(origin, element print)` in the store (`memory/store-looks.ts`) and
//   comes back on every later visit with no look and no token — patched into the tree before the planner reads
//   it, so the second goal on a site plans from a named screen.
//
// The look itself is a crop of the screen around the element's box — one capture, every crop cut from it, each
// ≤ 400 image tokens by the ⌈w/28⌉×⌈h/28⌉ rule — put to the cloud through the front's sealed door (`zoom`), or
// to the local eye when the user turned one on (`eye-local.ts`, opt-in, D18). The answer is the element's name;
// its point is its own box, which the tree already knows. Nothing here is a step and nothing here clicks: the
// name goes on the ref, and the click path is the same one as before.
import { EYE } from '../core/budgets.js';
import type { Zoom } from '../harness/answerer.js';
import type { LookStore } from '../memory/store-looks.js';
import { refOfLine } from './frames.js';
import type { Box, Ref } from './protocol.js';

/** What a look found: the element's name, where it pointed in the crop's own 0–1000, and which eye answered. */
export type Seen = { readonly name: string; readonly x: number; readonly y: number; readonly source: 'cloud' | 'local' | 'kept' };

/** The local eye, when one is on (row 5): the same question, answered on this machine. `stop` is the goal
 *  ending — the weights leave this machine's memory with the goal that needed them. */
export type LocalEye = { readonly on: () => boolean; readonly name: (crop: string) => Promise<string>; readonly stop?: () => void };

/** What an eye is built from besides the picture: the doors it may ask, what it already knows, and the log.
 *  A tab's own `crops` is bound where the tab is (`execute.ts`), so nothing here knows a tab. */
export type EyeSeed = Omit<EyeDeps, 'crops'>;

export type EyeDeps = {
  /** One picture of the tab, cut into the crops asked for — the backend's `capture` call. */
  readonly crops: (clips: readonly Box[]) => Promise<readonly string[]>;
  /** The cloud look: the front's sealed door with a picture (D18: the planner's own family, no new model). */
  readonly zoom: Zoom | null;
  readonly local: LocalEye | null;
  /** What the eye already knows, and where it writes what it learns; null in a process with no store. */
  readonly store: LookStore | null;
  readonly log: (line: string) => void;
};

/** The viewport the boxes are in, as the snapshot says it: what a crop is cut against. */
export type View = { readonly w: number; readonly h: number };

export type Eye = {
  /** The screen's refs with what is already known patched in, and a look started for what is still unnamed —
   *  nothing awaited (`early`). */
  readonly seen: (origin: string, refs: readonly Ref[], view: View) => readonly Ref[];
  /** The looks started for this screen, awaited, and the refs patched with what came back. */
  readonly ready: (origin: string, refs: readonly Ref[]) => Promise<readonly Ref[]>;
  /** How many model looks were paid for since this eye was made: what a gate counts. */
  readonly looks: () => number;
};

const ROUND = 1000;
const HALF = 2;

/** What the words of a look ask for: the element in the middle of the crop, named as a person would name it.
 *  Two or three words; the crop is the picture, and nothing else about the page is said. */
export const LOOK_PROMPT = [
  'This is a crop of a web page around one control, in the middle of the picture.',
  'Name that control the way a person would call it: two or three words, lower case, no punctuation — "settings", "delete account", "auto-renew toggle".',
  'Answer with the name alone and nothing else. If the middle of the picture holds no control you can name, answer: unknown',
].join('\n');

const NOT_A_NAME = /^(unknown|none|n\/a|)$/iu;

/** The element's print: where it stands in the document, what it is, and what it looks like — the key a look is
 *  kept under. Two pages of one site that place the same control the same way share it; a control that moved
 *  costs one more look, which is what "the page changed" means. */
export const printOf = (ref: Ref): string => [ref.path ?? '', ref.role, ref.look?.kind ?? ''].join('|');

/** The crop around an element: its box grown by `EYE.growth`, capped at `EYE.cropPx` a side so the picture is
 *  at most 400 image tokens, and kept inside the viewport. */
export const cropFor = (box: Box, view: View): Box => {
  const w = Math.min(EYE.cropPx, Math.max(box.w * EYE.growth, box.w), view.w);
  const h = Math.min(EYE.cropPx, Math.max(box.h * EYE.growth, box.h), view.h);
  const x = Math.min(Math.max(0, box.x + box.w / HALF - w / HALF), Math.max(0, view.w - w));
  const y = Math.min(Math.max(0, box.y + box.h / HALF - h / HALF), Math.max(0, view.h - h));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
};

/** A model's answer as a name: one line, its quotes and full stop off, `EYE.nameChars` at most — or '' for the
 *  answer that says it could not tell, which is kept as nothing and looked at again on another visit. The closing
 *  run goes from its first mark: tried from each, 20k stops in an answer cost the square of them (row 41). */
export const nameFrom = (said: string): string => {
  const line = (said.split('\n').find((l) => l.trim() !== '') ?? '').trim().replace(/^["'`]+/u, '').replace(/(?<!["'`.\s])["'`.\s]+$/u, '').trim().toLowerCase();
  return NOT_A_NAME.test(line) ? '' : line.slice(0, EYE.nameChars);
};

/** Roles that hold, frame or announce, and are never a control a step presses: the mirror gives anything with a
 *  role a ref, and on LinkedIn three looks in four went to a `presentation`, a `status` or a `region` and came back
 *  "nothing it could name" — asked again on every visit (2026-09-24). A look is for a control. */
const NOT_A_CONTROL: ReadonlySet<string> = new Set(['presentation', 'none', 'status', 'alert', 'log', 'marquee', 'timer', 'progressbar', 'region', 'iframe', 'dialog', 'alertdialog', 'group', 'list', 'listitem', 'article', 'feed', 'figure', 'main', 'navigation', 'banner', 'contentinfo', 'complementary', 'form', 'search', 'heading', 'separator', 'tooltip', 'note', 'document', 'application', 'tabpanel', 'toolbar', 'tablist', 'menu', 'menubar', 'radiogroup', 'grid', 'table', 'row', 'rowgroup', 'cell', 'columnheader', 'rowheader', 'tree', 'treegrid', 'listbox']);

/** The refs a look is worth: the controls the page, its code and the eye's memory all leave unnamed, in the
 *  viewport, `EYE.refs` at most — and never the same print twice on one screen. */
const unnamed = (refs: readonly Ref[]): readonly Ref[] => {
  const out: Ref[] = [];
  const prints = new Set<string>();
  for (const r of refs) {
    const print = printOf(r);
    if (r.name !== '' || NOT_A_CONTROL.has(r.role) || r.box.w === 0 || r.box.h === 0 || prints.has(print)) continue;
    prints.add(print);
    out.push(r);
    if (out.length >= EYE.refs) break;
  }
  return out;
};

const named = (ref: Ref, seen: Seen): Ref => (seen.name === '' ? ref : { ...ref, name: seen.name, nameFrom: 'eye' });

/** The tree's lines with a look's name in them: the line of a ref the eye named says so where its empty name
 *  was. The line is the mirror's — this changes the two characters that were its name and nothing else. */
export const namedLines = (lines: readonly string[], refs: readonly Ref[]): readonly string[] => {
  const byRef = new Map(refs.filter((r) => r.nameFrom === 'eye').map((r) => [r.ref, r.name]));
  if (byRef.size === 0) return lines;
  return lines.map((line) => {
    const ref = refOfLine(line) ?? '';
    const name = byRef.get(ref);
    return name === undefined || !line.includes('""') ? line : line.replace('""', `"${name}" (eye name)`);
  });
};

export const createEye = (d: EyeDeps): Eye => {
  /** What this process knows of a site, print by print: the store's rows, read once per site, and every look
   *  made since — held as the look in flight and, once it lands, its answer, so a second screen never starts the
   *  same look twice and a read that may not wait (`seen`) still sees what is settled. */
  type Held = { readonly wait: Promise<Seen | null>; answer: Seen | null };
  const known = new Map<string, Map<string, Held>>();
  const loaded = new Set<string>();
  let looks = 0;

  const siteOf = (origin: string): Map<string, Held> => {
    const site = known.get(origin) ?? new Map<string, Held>();
    known.set(origin, site);
    if (loaded.has(origin)) return site;
    loaded.add(origin);
    const rows = d.store?.looksOf(origin);
    if (rows?.ok === true) for (const row of rows.value) {
      const answer: Seen = { name: row.name, x: row.x, y: row.y, source: 'kept' };
      site.set(row.print, { wait: Promise.resolve(answer), answer });
    }
    return site;
  };
  /** A look put in the site's map, its answer kept beside it the moment it lands. */
  const hold = (site: Map<string, Held>, print: string, wait: Promise<Seen | null>): void => {
    const held: Held = { wait, answer: null };
    site.set(print, held);
    void wait.then((seen) => {
      held.answer = seen;
    });
  };

  /** The eye that answers: the local one when the user turned it on (row 5), else the cloud through the sealed
   *  door — or nobody, in a process with neither. */
  const asked = (crop: string): Promise<string> | null => {
    const local = d.local?.on() === true ? d.local : null;
    if (local !== null) return local.name(crop);
    return d.zoom === null ? null : d.zoom(LOOK_PROMPT, { mediaType: 'image/jpeg', data: crop }, EYE.nameTokens, EYE.lookMs).then((r) => (r.ok ? r.value : ''));
  };
  /** One look, paid: the crop to whichever eye is on, the name kept for every later visit. */
  const lookAt = async (origin: string, ref: Ref, crop: string): Promise<Seen | null> => {
    if (crop === '') return null;
    const local = d.local?.on() === true ? d.local : null;
    const said = await asked(crop);
    if (said === null) return null;
    const name = nameFrom(said);
    const seen: Seen = { name, x: ROUND / HALF, y: ROUND / HALF, source: local !== null ? 'local' : 'cloud' };
    d.log(`browser: the eye looked at ${ref.role} [${ref.ref}] on ${origin} — ${name === '' ? 'nothing it could name' : `"${name}"`} · ${seen.source}`);
    if (name !== '') d.store?.keepLook({ origin, print: printOf(ref), name, x: seen.x, y: seen.y, source: seen.source }, Date.now());
    return seen;
  };

  /** The looks for a screen, started together off one picture: one capture, one crop each. */
  const start = (origin: string, refs: readonly Ref[], view: View): void => {
    const site = siteOf(origin);
    const fresh = unnamed(refs).filter((r) => !site.has(printOf(r)));
    if (fresh.length === 0 || (d.zoom === null && d.local === null)) return;
    looks += fresh.length;
    const shot = d.crops(fresh.map((r) => cropFor(r.box, view)));
    for (const [i, ref] of fresh.entries()) hold(site, printOf(ref), shot.then(async (crops) => lookAt(origin, ref, crops[i] ?? '')).catch(() => null));
  };

  /** The refs with the answers this eye holds patched in; a ref the page named already is its own. */
  const patch = (site: ReadonlyMap<string, Held>, refs: readonly Ref[]): readonly Ref[] =>
    refs.map((r) => {
      const seen = r.name === '' ? (site.get(printOf(r))?.answer ?? null) : null;
      return seen === null ? r : named(r, seen);
    });

  return {
    seen: (origin, refs, view) => {
      const site = siteOf(origin);
      // What is settled — a look still in flight is nobody's answer yet, and nothing here waits (`early`).
      const patched = patch(site, refs);
      start(origin, refs, view);
      return patched;
    },
    ready: async (origin, refs) => {
      const site = siteOf(origin);
      await Promise.all([...site.values()].map((h) => h.wait));
      return patch(site, refs);
    },
    looks: () => looks,
  };
};
