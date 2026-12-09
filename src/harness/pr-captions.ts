// **Each step said on the film** (the owner, 2026-10-06: "burn a caption for each step into the video itself"). A
// player on a PR takes no subtitles and a reviewer watching a click land cannot tell which click it was: the steps
// were listed under the players, read apart from the pictures they made. Now the film carries them — a strip under
// the page, never over it, so no caption hides what the change drew — each step said from the frame the page stood
// at when it ran, in the very words the PR's list says it (`stepShown`). A film that ends short says why over its
// held end: the base side where the code before parts from the steps, a walk that stopped where it stopped.
//
// The words come from the plan, never the wire: a step said here is the step as the driver ran it, a kept secret
// named by its key (`stepSaid`), and the wire's filled-in step is never seen. Laid frame by frame onto the film
// `pr-film.ts framesOf` lays out, so a walk sped up to fit carries its captions with it.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepSaid, type PlanStep } from '../drive/plan.js';

const ORIGIN = /^https?:\/\/[^/?#]+/u;
/** One step as a reviewer reads it, on the film and in the PR's list alike: an address by its path, since its
 *  port was the film's. */
export const stepShown = (x: PlanStep): string => (x.step === 'navigate' ? `open ${x.url.replace(ORIGIN, '') || '/'}` : stepSaid(x));

const SEP = ' · ';
/** A batch of steps as the film says it: its steps but its waits — the page's time, not a step anyone takes — and
 *  '' for a batch of waits alone, the driver's own settles between steps. */
export const captionOf = (steps: readonly PlanStep[]): string => steps.filter((x) => x.step !== 'wait').map(stepShown).join(SEP);

/** A batch said, and when it began to run. */
export type Mark = { readonly at: number; readonly said: string };
/** Frames `from` to `to` (both shown) say `text`: a step, or the `end` — why the film stops short. */
export type Caption = { readonly from: number; readonly to: number; readonly text: string; readonly end: boolean };

/** Most of a line at the strip's size across the film's width: past it the caption is cut, its head kept. */
const CAPTION_CHARS = 96;
const clipped = (text: string): string => (text.length <= CAPTION_CHARS ? text : `${text.slice(0, CAPTION_CHARS - 1).trimEnd()}…`);

/** The shortest a caption is on screen, in frames: a step that ran right behind another — two clicks a walk sped up
 *  to fit put a few frames apart — is said with it, from the first, never flashed for less than can be read. */
const MIN_FRAMES = 8;

/** The picture the page stood at when a step began: the last one taken by then, the first where none was yet. */
const stillAt = (stills: readonly { readonly at: number }[], at: number): number => stills.reduce((last, s, i) => (s.at <= at ? i : last), 0);
/** The first frame that shows picture `still` or a later one — a picture sped past shows on no frame of its own. */
const firstFrame = (frames: readonly number[], still: number): number => {
  const k = frames.findIndex((f) => f >= still);
  return k < 0 ? frames.length - 1 : k;
};

type Start = { readonly frame: number; readonly text: string };

/** Each batch at the frame it began on: one said twice running is said once, and one too close behind the last is
 *  joined to it — where the two still fit a line. */
const startsOf = (o: { readonly stills: readonly { readonly at: number }[]; readonly marks: readonly Mark[]; readonly frames: readonly number[] }): readonly Start[] => {
  const starts: Start[] = [];
  for (const m of o.marks) {
    const frame = firstFrame(o.frames, stillAt(o.stills, m.at));
    const last = starts.at(-1);
    if (last !== undefined && (last.text === m.said || last.text.endsWith(`${SEP}${m.said}`))) continue;
    const joined = last === undefined ? '' : `${last.text}${SEP}${m.said}`;
    if (last !== undefined && frame - last.frame < MIN_FRAMES && joined.length <= CAPTION_CHARS) starts[starts.length - 1] = { frame: last.frame, text: joined };
    else starts.push({ frame, text: m.said });
  }
  return starts;
};

/** **The film's captions**: each step from its frame until the next, the last to the film's end — or, where the film
 *  stops short, to the held end, which says `ending` instead. `held` is how many frames the end is held. */
export const captionTrack = (o: { readonly stills: readonly { readonly at: number }[]; readonly marks: readonly Mark[]; readonly frames: readonly number[]; readonly held: number; readonly ending: string }): readonly Caption[] => {
  const heldFrom = Math.max(0, o.frames.length - o.held);
  const last = o.ending === '' ? o.frames.length - 1 : heldFrom - 1;
  const starts = startsOf(o).filter((s) => s.frame <= last);
  const steps = starts.map((s, i) => ({ from: s.frame, to: Math.min(last, (starts[i + 1]?.frame ?? last + 1) - 1), text: clipped(s.text), end: false }));
  return o.ending === '' || o.frames.length === 0 ? steps : [...steps, { from: heldFrom, to: o.frames.length - 1, text: clipped(o.ending), end: true }];
};

/** A font `drawtext` can draw every caption in — the steps' quotes and dashes, an accented name — on a Mac or on
 *  Linux; none found, and fontconfig's own `Sans` is asked for by name. */
const FONTS = [
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/Library/Fonts/Arial.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
  '/usr/share/fonts/noto/NotoSans-Regular.ttf',
];
export const fontHere = (exists: (path: string) => boolean = existsSync): string | null => FONTS.find((f) => exists(f)) ?? null;

/** The film's width, captioned: one size, so the strip's words are one size on every film. */
const WIDTH = 1280;
const STRIP_PX = 48;
const FONT_PX = 22;
const MARGIN_PX = 24;
/** The words' top, up from the strip's foot: centred in it, `(STRIP_PX + FONT_PX) / 2`. */
const RISE_PX = 35;
const STRIP = '0x111418';
const INK = 'white';
/** The end's words in amber: not a step anyone took, but where the film stops short. */
const END_INK = '0xffb454';

/** Each caption's words in a file of its own beside the frames, read by `drawtext` as they are — no quoting, no `%`
 *  read as an expansion — and named so the filter needs no escaping: ffmpeg runs in that folder. */
const captionFile = (i: number): string => `caption-${String(i)}.txt`;
export const writeCaptions = (dir: string, track: readonly Caption[]): void => {
  track.forEach((c, i) => {
    writeFileSync(join(dir, captionFile(i)), c.text);
  });
};

/** The filter that scales the film, adds the strip under the page and draws each caption on its frames. */
export const captionFilter = (track: readonly Caption[], font: string | null): string => {
  const face = font === null ? 'font=Sans' : `fontfile='${font}'`;
  const y = `h-${String(RISE_PX)}`;
  const drawn = track.map((c, i) => `drawtext=${face}:textfile='${captionFile(i)}':expansion=none:fontsize=${String(FONT_PX)}:fontcolor=${c.end ? END_INK : INK}:x=${String(MARGIN_PX)}:y=${y}:enable='between(n,${String(c.from)},${String(c.to)})'`);
  return [`scale=${String(WIDTH)}:-2`, `pad=iw:ih+${String(STRIP_PX)}:0:0:color=${STRIP}`, ...drawn, 'format=yuv420p'].join(',');
};
