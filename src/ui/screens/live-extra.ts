// The 13.8 screens from what the client holds (§0e): the files list filtered by what you typed and the file
// under the cursor decoded for the preview, the repos the daemon reported, and a finished task's stored events
// replayed to a point. Pure maps from wire shapes to view models; `app.tsx` only fetches and hands over.
import type { Stamped } from '../../core/events.js';
import type { PreviewResult } from '../../core/rpc.js';
import { decodePng } from '../paint/png.js';
import { braillePicture } from '../paint/picture.js';
import { matchFiles, previewColumns, type Files, type PreviewView } from './files.js';
import { emptyWatched, reduceWatched, type Watched } from './live-worker.js';
import { verificationKept } from '../verification.js';
import type { Ui } from '../keymap.js';

const KILO = 1000;
const ONE_DECIMAL = 1;

const sizeOf = (bytes: number): string => (bytes < KILO ? `${String(bytes)} B` : `${(bytes / KILO).toFixed(ONE_DECIMAL)} kB`);

/** The preview as the screen draws it: numbered text, or a picture rendered into the room beside the tree. */
const previewView = (r: PreviewResult, width: number): PreviewView => {
  if (r.image === null) return { path: r.path, lines: r.text.split('\n'), total: r.lines, note: `${String(r.lines)} lines · ${sizeOf(r.bytes)}${r.truncated ? ' · first 400 shown' : ''}`, picture: null };
  const decoded = decodePng(Buffer.from(r.image.base64, 'base64'));
  const note = `${String(r.image.width)}×${String(r.image.height)} · ${sizeOf(r.bytes)}${decoded.ok ? '' : ` · ${decoded.error}`}`;
  return { path: r.path, lines: [], total: 0, note, picture: decoded.ok ? braillePicture(decoded.value, previewColumns(width)) : [] };
};

export type FilesInput = {
  readonly repo: string;
  readonly files: readonly string[];
  readonly state: NonNullable<Ui['files']>;
  readonly preview: PreviewResult | null;
  /** Why that file has no preview, when it has none: kept against its path, so the reason for the file you moved
   *  off is never drawn over the one you moved onto. */
  readonly failed: { readonly path: string; readonly says: string } | null;
  readonly size: { readonly rows: number; readonly columns: number };
};

/** F1's view model: the matches for the query, the cursor clamped to them, the preview if it is the file under it. */
export const filesView = (i: FilesInput): Files => {
  const matches = matchFiles(i.files, i.state.query);
  const index = Math.max(0, Math.min(matches.length - 1, i.state.index));
  const under = matches[index];
  const preview = i.preview !== null && i.preview.path === under ? previewView(i.preview, i.size.columns) : null;
  return { repo: i.repo, query: i.state.query, matches, total: i.files.length, index, preview: preview === null ? null : { ...preview, lines: preview.lines.slice(i.state.top) }, ...(i.failed !== null && i.failed.path === under ? { failure: i.failed } : {}), width: i.size.columns, rows: i.size.rows };
};


/** A finished task replayed to a point: its timeline as it stood after `at` events (every event when at < 0). */
export const replayWatched = (events: readonly Stamped[], at: number): Watched => (at < 0 ? events : events.slice(0, at + 1)).reduce(reduceWatched, emptyWatched);

/** A same-attachment refresh keeps the timelines, checks answer and pending read already asked for. */
export const keptTimelines = (before: Watched, now: Watched): Watched => {
  const kept = {
    ...now,
    ...(before.verification === undefined ? {} : { verification: verificationKept(before.verification, now.verification) }),
    ...(before.checksPending === undefined ? {} : { checksPending: { ...before.checksPending, ...now.checksPending } }),
  };
  const read = Object.keys(before.through ?? {});
  if (read.length === 0) return kept;
  const pick = <T>(from: Readonly<Record<string, T>> | undefined, over: Readonly<Record<string, T>> | undefined): Readonly<Record<string, T>> => {
    const out = { ...over };
    for (const id of read) {
      const held = from?.[id];
      if (held !== undefined) out[id] = held;
    }
    return out;
  };
  return { ...kept, calls: pick(before.calls, now.calls), retired: pick(before.retired, now.retired), images: pick(before.images, now.images), through: pick(before.through, now.through), checked: pick(before.checked, now.checked), checkedSeq: pick(before.checkedSeq, now.checkedSeq), plans: pick(before.plans, now.plans) };
};
