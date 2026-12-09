// The film itself (row 1, step 10): pictures of the goal's tab while it walks, and the MP4 made of them. A page
// that does not move is one picture held, not many — so the wait for the planner's turn or a slow load plays as
// a beat, not as seconds of a frozen tab — and a walk longer than the film is played faster, never cut: the end is
// what a reviewer came to see, and it is always there, held.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, linkSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Backend } from '../browser/backend.js';
import { log } from '../core/log.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { PlanStep } from '../drive/plan.js';
import { captionFilter, captionOf, captionTrack, fontHere, writeCaptions, type Mark } from './pr-captions.js';
import { secretIn } from './floors.js';

const run = promisify(execFile);

/** One picture of the tab this often while a goal runs. */
const FRAME_MS = 200;
/** The longest one unmoving picture plays: a wait is shown, not sat through — but long enough to read the state it
 *  shows (one second made a three-second film of a two-click walk, the owner, 2026-09-26). */
const STILL_MAX_S = 2;
/** The whole film, the held end included; GitHub's ceiling is far above it, a reviewer's patience is not. */
const FILM_S = 30;
/** The end state held this long: a goal that lands in a blink still leaves the reviewer a moment to read it. */
const HOLD_S = 3;
const MAX_BYTES = 10_485_760;
const FPS = 10;
const MS_PER_S = 1000;
const FRAME_DIGITS = 5;
const frameName = (i: number): string => `${String(i).padStart(FRAME_DIGITS, '0')}.jpg`;
/** The page a film walks and records, at a laptop's size. The recorder's tab opened at the browser's own — 756 × 476
 *  on proof run 16 — where a dashboard draws its narrow layout, its sidebar a drawer over the page: the walk's first
 *  click landed under it, and the film showed the phone layout of a desktop app. */
const FILM_VIEW = { width: 1280, height: 800 };

type Still = { readonly file: string; readonly at: number };
/** The pictures in the order they were taken, each from the moment the page last moved; `end` names the last one,
 *  so two sides that end on the same picture can be told apart from two that do not; `marks`, each batch of steps
 *  as it began to run, for the film's captions (`pr-captions.ts`). */
export type Reel = { readonly stills: readonly Still[]; readonly end: string; readonly marks: readonly Mark[] };

export const hasFfmpeg = async (): Promise<boolean> => (await tryCatch(() => run('ffmpeg', ['-version']))).ok;

/** Whether this `ffmpeg` can draw the captions at all. Homebrew's own is built with no `drawtext` (8.1, 9.0 — its
 *  `ffmpeg-full` has it), and a film tried with it there was an ffmpeg run thrown away before the plain one. */
export const hasDrawtext = async (): Promise<boolean> => {
  const filters = await tryCatch(() => run('ffmpeg', ['-hide_banner', '-filters']));
  return filters.ok && filters.value.stdout.includes(' drawtext ');
};

/** `work`, or `late` once `signal` has fired — before it starts or while it is still running. */
export const inTime = <T>(signal: AbortSignal, late: T, work: () => Promise<T>): Promise<T> => {
  if (signal.aborted) return Promise.resolve(late);
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => {
      resolve(late);
    };
    signal.addEventListener('abort', stop, { once: true });
    work().then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', stop);
    });
  });
};

/** **The recorder**: the goal's own link, with a picture of its tab taken every `FRAME_MS` — through the same
 *  `capture` call the eye uses, which reaches a tab in the background on every backend. Past `late` every call the
 *  goal makes is refused, so a walk that overruns ends at once instead of holding the PR. `mark` is told each batch
 *  of the plan's steps as it starts (`DriveDeps.stepping`): what the film's captions say, and from when. */
export const recorder = (link: Backend, dir: string, late: AbortSignal): { readonly link: Backend; readonly mark: (steps: readonly PlanStep[]) => void; readonly stop: () => Promise<Reel> } => {
  let tab = -1;
  let last: Buffer | null = null;
  const stills: Still[] = [];
  const marks: Mark[] = [];
  let pending: Promise<void> | null = null;
  const shoot = (): Promise<void> =>
    link.ask({ type: 'capture', tabId: tab }).then((a) => {
      if (!a.ok || a.value.of !== 'capture') return;
      const shot = Buffer.from(a.value.image, 'base64');
      if (last?.equals(shot) === true) return;
      last = shot;
      const file = frameName(stills.length);
      writeFileSync(join(dir, file), shot);
      stills.push({ file, at: Date.now() });
    });
  const overrun: Awaited<ReturnType<Backend['ask']>> = ok({ of: 'error', code: 'late', text: 'the film ran out of time' });
  const ask: Backend['ask'] = async (call, o) => {
    // A kept flow's requests replayed with no tab would leave nothing to film: declined, so the driver runs the
    // kept steps in the tab instead — still no planner turn.
    if (call.type === 'replay') return ok({ of: 'error', code: 'filmed', text: 'a video needs the page, not its requests' });
    const answer = await inTime(late, overrun, () => link.ask(call, o));
    const went = answer.ok && answer.value.of === 'navigate' ? answer.value.tabId : null;
    // A tab the film has not sized yet is sized before the driver reads it, so what is planned is what is filmed.
    if (went !== null && went !== tab) await inTime(late, overrun, () => link.ask({ type: 'viewport', tabId: went, ...FILM_VIEW }, o));
    if (went !== null) tab = went;
    return answer;
  };
  const timer = setInterval(() => {
    if (pending !== null || tab < 0) return;
    pending = shoot().finally(() => {
      pending = null;
    });
  }, FRAME_MS);
  return {
    link: { ...link, ask },
    mark: (steps) => {
      const said = captionOf(steps);
      if (said !== '') marks.push({ at: Date.now(), said });
    },
    // The picture in flight lands, and one more of where the goal ended, before the reel is read.
    stop: async () => {
      clearInterval(timer);
      await pending;
      if (tab >= 0) await shoot();
      return { stills, end: last === null ? '' : createHash('sha1').update(last).digest('hex'), marks };
    },
  };
};

/** One frame of the film, in seconds: what the last picture shows for before the hold clones it. */
const FRAME_S = 1 / FPS;

/** How long each picture plays: until the page next moved, at most `STILL_MAX_S`, the lot sped up so that with the
 *  last picture's one frame and the `HOLD_S` after it the film is `FILM_S` at most. */
export const timings = (stills: readonly Still[]): readonly number[] => {
  const played = stills.slice(1).map((s, i) => Math.min(STILL_MAX_S, (s.at - (stills[i]?.at ?? s.at)) / MS_PER_S));
  const room = FILM_S - HOLD_S - FRAME_S;
  const total = played.reduce((a, b) => a + b, 0);
  const fit = total > room ? room / total : 1;
  return [...played.map((s) => s * fit), FRAME_S];
};

/** The film frame by frame at `FPS`: which picture each frame shows — the timings played out, the end held. Laid
 *  out here rather than left to ffmpeg's list of durations, which drops the last one, doubles it when it is named
 *  twice, and makes nothing at all of a page that never moved. */
export const framesOf = (times: readonly number[]): readonly number[] => {
  const shown: number[] = [];
  let t = 0;
  times.forEach((d, i) => {
    t += d;
    while (shown.length < Math.round(t * FPS)) shown.push(i);
  });
  return [...shown, ...Array.from({ length: HOLD_S * FPS }, () => times.length - 1)];
};

/** The film's frames, at `FPS`, made an MP4 with `filter`: run in the frames' folder, where the captions' files are. */
const ffmpegOn = (frames: string, filter: string, out: string): Promise<Result<unknown, Error>> =>
  tryCatch(() => run('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join('film', `%0${String(FRAME_DIGITS)}d.jpg`), '-vf', filter, '-c:v', 'libx264', '-crf', '30', '-movflags', '+faststart', `${out}.mp4`], { cwd: frames }));
const PLAIN = "scale='trunc(min(1280,iw)/2)*2':-2,format=yuv420p";
/** What ffmpeg said of why it failed — its own first line of error, not the command that ran it. */
const firstLine = (e: Error): string => {
  const said = 'stderr' in e && typeof e.stderr === 'string' && e.stderr.trim() !== '' ? e.stderr : e.message;
  return said.trim().split('\n')[0] ?? '';
};

/** The captions the film can carry: none where one would put a secret on it — the plan's words name a kept one by its
 *  key, but a typed text is the planner's, and a key pasted into a field is still a key. */
const trackOf = (reel: Reel, shown: readonly number[], ending: string): ReturnType<typeof captionTrack> =>
  secretIn([...reel.marks.map((m) => m.said), ending].join(' ')) === null ? captionTrack({ stills: reel.stills, marks: reel.marks, frames: shown, held: HOLD_S * FPS, ending }) : [];

/** The film with its captions; where this `ffmpeg` cannot draw them, or there are none, the film plain. */
const captionedOr = async (frames: string, out: string, o: { readonly track: ReturnType<typeof captionTrack>; readonly font: string | null }): Promise<Result<unknown, Error>> => {
  const { track } = o;
  const drawable = track.length > 0 && (await hasDrawtext());
  if (track.length > 0 && !drawable) log(`film: ${out}.mp4 carries no captions — this ffmpeg has no drawtext`);
  if (drawable) {
    writeCaptions(frames, track);
    const captioned = await ffmpegOn(frames, captionFilter(track, o.font), out);
    if (captioned.ok) return captioned;
    log(`film: ${out}.mp4 carries no captions — ffmpeg: ${firstLine(captioned.error)}`);
  }
  return ffmpegOn(frames, PLAIN, out);
};

/** The reel as an MP4, or its last picture where there is no `ffmpeg`. Each step said under the page where this
 *  `ffmpeg` can draw text (`pr-captions.ts`), and `ending` over the held end where the walk stopped short; where it
 *  cannot — built with no `drawtext`, no font — the same film, plain, and the log says why. */
export const encode = async (frames: string, reel: Reel, to: string, o: { readonly ffmpeg: boolean; readonly ending?: string; /** The captions' font, where not the one found here. */ readonly font?: string | null }): Promise<Result<string, string>> => {
  const last = reel.stills.at(-1);
  if (last === undefined) return err('the tab gave no picture');
  const out = resolve(to);
  if (!o.ffmpeg) {
    copyFileSync(join(frames, last.file), `${out}.jpg`);
    return ok(`${out}.jpg`);
  }
  // Each frame a link to the picture it shows: no picture is written twice.
  const film = join(frames, 'film');
  mkdirSync(film, { recursive: true });
  const shown = framesOf(timings(reel.stills));
  shown.forEach((still, k) => {
    linkSync(join(frames, reel.stills[still]?.file ?? last.file), join(film, frameName(k)));
  });
  const made = await captionedOr(frames, out, { track: trackOf(reel, shown, o.ending ?? ''), font: o.font === undefined ? fontHere() : o.font });
  if (!made.ok) return err(`ffmpeg: ${firstLine(made.error)}`);
  return statSync(`${out}.mp4`).size <= MAX_BYTES ? ok(`${out}.mp4`) : err('the video came out over 10 MB');
};
