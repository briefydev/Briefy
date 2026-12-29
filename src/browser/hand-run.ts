// One hand step, run (2026-09-24): its points found — an element's box read fresh, the element scrolled into view
// first when it is off the screen, the fraction of it the step names — its files checked on disk, and the act made
// (`hand-acts.ts`, `hand-keys.ts`). What an act leaves to read — the files a picker took, what code answered — comes
// back as words, which the tab says as a `said` fact for the validator and the next plan. Called by the tab's
// hands between the runner's batches (`execute.ts`); nothing here knows which backend answers.
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { keptFromWorkers } from '../workers/jail.js';
import { dropAct, pasteAct, pointerAct, uploadAct, wheelAct, type At, type Debug, type FileData } from './hand-acts.js';
import { keysAct } from './hand-keys.js';
import { isLook, pathOf, type HandStep, type LookStep, type Point } from './hand-steps.js';
import type { Box } from './protocol.js';

const HALF = 0.5;
const MB = 1_048_576;
/** What a paste carries off disk, at most, in MB: an image, a document — not a disk image. */
const PASTE_MB = 25;
const TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json', '.html': 'text/html',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.zip': 'application/zip',
};

export type HandDeps = {
  readonly debug: Debug;
  /** The tab's tree read now: every element's box, and the viewport's size. */
  readonly boxes: (ref: string) => Promise<Result<{ readonly refs: readonly { readonly ref: string; readonly box: Box }[]; readonly view: { readonly w: number; readonly h: number } | undefined }, string>>;
  /** The part of the page that is shown now, in CSS pixels: null when the page does not say. */
  readonly shown: () => Promise<{ readonly w: number; readonly h: number } | null>;
  /** The element brought into view by the page's runner. */
  readonly scroll: (ref: string) => Promise<void>;
  /** Where the keys come from: the command key is ⌘ on a Mac. */
  readonly mac: boolean;
  /** Code run in the page (`page-code.ts`). */
  readonly code: (js: string) => Promise<Result<string, string>>;
  /** The rows of the page that hold a text, listed or not. */
  readonly find: (text: string) => Promise<Result<string, string>>;
  /** The tab as it is now, kept as a file: its path. */
  readonly picture: () => Promise<Result<string, string>>;
};

/** Whether an element's centre is off the viewport: what a hand cannot reach before it is scrolled to. */
const offScreen = (b: Box, view: { readonly w: number; readonly h: number } | undefined): boolean => {
  if (view === undefined) return false;
  const x = b.x + b.w * HALF;
  const y = b.y + b.h * HALF;
  return y < 0 || y > view.h || x < 0 || x > view.w;
};

/** An element's box as the page has it now, scrolled to first when it is off the screen. */
const boxOf = async (d: HandDeps, ref: string): Promise<Result<Box, string>> => {
  const read = async (): Promise<Result<{ readonly box: Box; readonly off: boolean }, string>> => {
    const got = await d.boxes(ref);
    if (!got.ok) return got;
    const found = got.value.refs.find((r) => r.ref === ref);
    return found === undefined ? err(`${ref} is stale: the page no longer has it`) : ok({ box: found.box, off: offScreen(found.box, got.value.view) });
  };
  const first = await read();
  if (!first.ok || !first.value.off) return first.ok ? ok(first.value.box) : first;
  await d.scroll(ref);
  const again = await read();
  return again.ok ? ok(again.value.box) : again;
};

/** A point as viewport pixels: its element's box at the fraction named, the centre when unsaid, or its own x and y. */
const atOf = async (d: HandDeps, p: Point): Promise<Result<At | null, string>> => {
  if (p.ref !== undefined) {
    const box = await boxOf(d, p.ref);
    return box.ok ? ok({ x: box.value.x + box.value.w * (p.dx ?? HALF), y: box.value.y + box.value.h * (p.dy ?? HALF) }) : box;
  }
  return p.x === undefined || p.y === undefined ? ok(null) : ok({ x: p.x, y: p.y });
};
const needAt = async (d: HandDeps, p: Point, verb: string): Promise<Result<At, string>> => {
  const at = await atOf(d, p);
  if (!at.ok) return at;
  return at.value === null ? err(`${verb} needs a ref or x and y`) : ok(at.value);
};

/** The point, or why nothing is pressed or dropped there: outside the shown part the browser gives it to the page as a
 *  whole and never to what stands at the point, and answers as if it had been taken. A path may still end out there, as a
 *  slider pulled past its end does, and the wheel still scrolls the page. */
const onShown = async (d: HandDeps, at: At): Promise<Result<At, string>> => {
  const view = await d.shown();
  if (view === null || (at.x >= 0 && at.y >= 0 && at.x < view.w && at.y < view.h)) return ok(at);
  return err(`the point ${String(Math.round(at.x))},${String(Math.round(at.y))} is outside the shown part of the page, which is ${String(view.w)} wide and ${String(view.h)} high, so nothing was sent. Scroll the page until the place is shown and read its new point, or name the element there by its ref`);
};

/** The files named, as absolute paths that are there: `~` is the home. Never one no worker may read (`jail.ts`): a
 *  jailed worker's goal, or a page's words the planner read, would have the daemon read it out for them. */
const pathsOf = async (files: readonly string[]): Promise<Result<readonly string[], string>> => {
  const out: string[] = [];
  for (const f of files) {
    const path = pathOf(f);
    if (!isAbsolute(path)) return err(`${f}: a file is named by its full path`);
    if (keptFromWorkers(path)) return err(`${path}: the jail keeps it from every worker, and Briefy reads none of those into a page — attach it by hand`);
    const there = await stat(path).catch(() => null);
    if (!(there?.isFile() ?? false)) return err(`${path}: no such file`);
    out.push(path);
  }
  return ok(out);
};
/** The files read for a paste, with their types. */
const dataOf = async (paths: readonly string[]): Promise<Result<readonly FileData[], string>> => {
  const out: FileData[] = [];
  let bytes = 0;
  for (const path of paths) {
    const b = await readFile(path);
    bytes += b.length;
    if (bytes > PASTE_MB * MB) return err(`a paste carries ${String(PASTE_MB)} MB at most`);
    out.push({ name: path.split('/').at(-1) ?? path, type: TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream', base64: b.toString('base64') });
  }
  return ok(out);
};

const filesThen = async (d: HandDeps, s: Extract<HandStep, { step: 'upload' | 'drop' }>): Promise<Result<string, string>> => {
  const paths = await pathsOf(s.files);
  if (!paths.ok) return paths;
  const found = await needAt(d, s, s.step);
  const at = found.ok ? await onShown(d, found.value) : found;
  if (!at.ok) return at;
  return s.step === 'upload' ? uploadAct(d.debug, at.value, paths.value) : dropAct(d.debug, at.value, paths.value);
};

const pasteThen = async (d: HandDeps, s: Extract<HandStep, { step: 'paste' }>): Promise<Result<string, string>> => {
  const paths = await pathsOf(s.files ?? []);
  if (!paths.ok) return paths;
  const data = await dataOf(paths.value);
  if (!data.ok) return data;
  const at = await atOf(d, s);
  if (!at.ok) return at;
  const there = at.value === null ? null : await onShown(d, at.value);
  if (there?.ok === false) return there;
  if (at.value !== null) await pointerAct(d.debug, [at.value], { button: 'left', count: 1 });
  return pasteAct(d.debug, { text: s.text ?? '', files: data.value });
};

const pointsOf = async (d: HandDeps, points: readonly Point[]): Promise<Result<readonly At[], string>> => {
  const path: At[] = [];
  for (const p of points) {
    const at = await needAt(d, p, 'a pointer');
    if (!at.ok) return at;
    path.push(at.value);
  }
  return ok(path);
};
/** A path's points as the page has them when the hand moves: a point brought into view scrolls the page under the
 *  points read before it — a drag's card read, then its column scrolled to — so a path that scrolled is read again. */
const pathThen = async (d: HandDeps, points: readonly Point[], o: { readonly button: string; readonly count: number }): Promise<Result<string, string>> => {
  const seen = { scrolled: false };
  const first = await pointsOf({ ...d, scroll: (ref) => { seen.scrolled = true; return d.scroll(ref); } }, points);
  if (!first.ok) return first;
  const path = seen.scrolled ? await pointsOf(d, points) : first;
  if (!path.ok) return path;
  const start = path.value[0];
  const there = start === undefined ? null : await onShown(d, start);
  return there?.ok === false ? there : pointerAct(d.debug, path.value, o);
};

const clickThen = (d: HandDeps, s: Extract<HandStep, { step: 'pointer' }>): Promise<Result<string, string>> => pathThen(d, s.path, { button: s.button ?? 'left', count: s.count ?? 1 });
const keysThen = (d: HandDeps, s: Extract<HandStep, { step: 'keys' }>): Promise<Result<string, string>> => keysAct(d.debug, s.text, { times: s.times ?? 1, mac: d.mac });

const wheelThen = async (d: HandDeps, s: Extract<HandStep, { step: 'wheel' }>): Promise<Result<string, string>> => {
  const at = await needAt(d, s, 'wheel');
  if (!at.ok) return at;
  const rolled = await wheelAct(d.debug, at.value, { x: s.deltaX ?? 0, y: s.deltaY ?? 0 });
  return rolled.ok ? ok('') : rolled;
};

const pictureThen = async (d: HandDeps): Promise<Result<string, string>> => {
  const kept = await d.picture();
  return kept.ok ? ok(`a picture of the page was taken → ${kept.value}`) : kept;
};

const lookThen = (d: HandDeps, s: LookStep): Promise<Result<string, string>> => (s.step === 'find' ? d.find(s.text) : pictureThen(d));

/** One hand step made: the words it left, '' when none. */
export const runHand = (d: HandDeps, s: HandStep): Promise<Result<string, string>> => {
  if (isLook(s)) return lookThen(d, s);
  switch (s.step) {
    case 'pointer':
      return clickThen(d, s);
    case 'drag':
      return pathThen(d, [s, s.to], { button: 'left', count: 1 });
    case 'upload':
    case 'drop':
      return filesThen(d, s);
    case 'paste':
      return pasteThen(d, s);
    case 'keys':
      return keysThen(d, s);
    case 'wheel':
      return wheelThen(d, s);
    case 'code':
      return d.code(s.js);
  }
};
