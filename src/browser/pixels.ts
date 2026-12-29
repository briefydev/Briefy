// Pixels compared (T7, D13): two pictures of a tab — the one a recording kept after a step, the one the replay
// took after the same step — put to `odiff` when the machine has it on its PATH (never installed, D18), and the
// share of pixels that differ read off its answer. Without `odiff` the replay diffs the DOM alone and says so.
// The pictures and the diff image land under Briefy's own home, where a report can name them. A picture a goal took
// of its page, or of a phone's screen, is kept in the folder of whoever asked for it (`workers/scratch.ts`).
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Image } from '../providers/types.js';

const run = promisify(execFile);
const ODIFF = 'odiff';
/** odiff's word when the pictures differ, and when they are not even the same size. */
const DIFFERENT = 22;
const LAYOUT = 21;
/** A pixel counts as changed past this colour distance (odiff's own default is 0.1): antialiasing is not a diff. */
const THRESHOLD = '0.1';
const ODIFF_MS = 20_000;
// A number starts where its digits do (row 41): from inside a run of them it was read again from each.
const PERCENT = /(?<!\d)(\d+(?:\.\d+)?)\s*%/u;
/** odiff said different and no share: all of it, as far as anyone can tell. */
const ALL = 100;
const DATA_URL = /^data:image\/\w+;base64,/u;

/** Where `odiff` is on this machine, or null: looked for on the PATH once per call, so a later install counts. */
export const odiffOn = (env: NodeJS.ProcessEnv = process.env): string | null => (env['PATH'] ?? '').split(delimiter).map((dir) => join(dir, ODIFF)).find((p) => existsSync(p)) ?? null;

/** A picture of a screen written in its asker's folder, for this account alone: its path. */
const keepPicture = async (image: Image, dir: string): Promise<Result<string, string>> => {
  const kept = join(dir, `${String(Date.now())}-page-${randomUUID()}.${image.mediaType === 'image/jpeg' ? 'jpg' : 'png'}`);
  const wrote = await tryCatch(async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(kept, Buffer.from(image.data, 'base64'), { mode: 0o600, flag: 'wx' });
  });
  return wrote.ok ? ok(kept) : err(`the picture could not be kept: ${wrote.error.message}`);
};

/** A picture kept here before, as a model is shown it; null where it is gone. */
export const keptPicture = async (file: string): Promise<Image | null> => {
  const read = await tryCatch(() => readFile(file));
  return read.ok ? { mediaType: file.endsWith('.jpg') ? 'image/jpeg' : 'image/png', data: read.value.toString('base64') } : null;
};

/** The screen's picture taken now and kept in `dir`: its path. A screen may miss one capture as it draws, so it is
 *  asked once more, then its own word stands. */
export const pictureInto = async (dir: string | undefined, take: () => Promise<Result<Image, string>>): Promise<Result<string, string>> => {
  if (dir === undefined) return err('this caller has no folder for a picture');
  const first = await take(), shot = first.ok ? first : await take();
  return shot.ok ? keepPicture(shot.value, dir) : shot;
};

/** What a comparison came to: the share of pixels that differ, and where the diff image is — or a word for a
 *  comparison that could not be made. */
export type Pixels = { readonly percent: number; readonly file: string } | { readonly percent: null; readonly why: string };

const decoded = (dataUrl: string): Buffer => Buffer.from(dataUrl.replace(DATA_URL, ''), 'base64');

type Ran = { readonly code: number; readonly out: string };
/** odiff run: it answers by its exit code — 0 the same, 22 different, 21 not the same size — and says the share on stdout. */
const odiff = async (bin: string, before: string, after: string, diff: string): Promise<Ran> => {
  try {
    const { stdout } = await run(bin, [before, after, diff, '--threshold', THRESHOLD, '--antialiasing'], { timeout: ODIFF_MS });
    return { code: 0, out: stdout };
  } catch (e: unknown) {
    const code = typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'number' ? e.code : -1;
    const out = typeof e === 'object' && e !== null && 'stdout' in e && typeof e.stdout === 'string' ? e.stdout : '';
    return { code, out };
  }
};

/** Two pictures compared under `<home>/shots/replay/<name>/<step>/`: `before.jpg`, `after.jpg`, `diff.png`. */
export const comparePixels = async (o: { readonly bin: string; readonly name: string; readonly step: number; readonly before: string; readonly after: string }): Promise<Pixels> => {
  const dir = join(paths.home, 'shots', 'replay', o.name, String(o.step));
  mkdirSync(dir, { recursive: true });
  const before = join(dir, 'before.jpg');
  const after = join(dir, 'after.jpg');
  const diff = join(dir, 'diff.png');
  writeFileSync(before, decoded(o.before));
  writeFileSync(after, decoded(o.after));
  const ran = await odiff(o.bin, before, after, diff);
  if (ran.code === 0) return { percent: 0, file: diff };
  if (ran.code === LAYOUT) return { percent: null, why: 'the pictures are not the same size' };
  if (ran.code !== DIFFERENT) return { percent: null, why: `odiff exited ${String(ran.code)}` };
  const share = PERCENT.exec(ran.out)?.[1];
  return { percent: share === undefined ? ALL : Number(share), file: diff };
};
