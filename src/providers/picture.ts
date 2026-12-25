// A picture file as a model is shown it: one dropped on the line (`harness/front-images.ts`), and one the chat opens itself.
import { execFile } from 'node:child_process';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { FRONT } from '../core/budgets.js';
import { PICTURE_ENDS } from '../core/files.js';
import { attempt, err, tryCatch } from '../core/result.js';
import { pngSizeOf } from '../ui/paint/png.js';
import { pdfMessage } from './pdf.js';
import type { ChatMessage, Dispatch, Image, Provider } from './types.js';
import { ownTemp } from '../workers/own-temp.js';

/** Past this a picture is made smaller before it is sent: the vendors refuse one of five megabytes. */
const MAX_BYTES = 4_500_000;
/** The longest side a picture made smaller keeps: a screen's words still read at it. */
const MAX_SIDE = 2000;

/** How the pictures every vendor takes begin: the type sent is the bytes' own, since a vendor refuses one its name got wrong. */
const STARTS = [{ type: 'image/png', at: 0, start: Buffer.from('89504e47', 'hex') }, { type: 'image/jpeg', at: 0, start: Buffer.from('ffd8ff', 'hex') }, { type: 'image/webp', at: 8, start: Buffer.from('WEBP') }] as const;

/** macOS's own picture tool, never waited on longer than this: a small file can name a huge picture. */
const SIPS_MS = 10_000;
const sips = (args: readonly string[]): Promise<{ readonly stdout: string }> => promisify(execFile)('sips', [...args], { timeout: SIPS_MS, killSignal: 'SIGKILL' });

/** A picture no vendor surely takes, a GIF or an iPhone's HEIC, as a PNG: its first frame, and null off macOS. */
const madePng = async (bytes: Buffer): Promise<Image | null> => {
  if (process.platform !== 'darwin') return null;
  const made = await madeDrawable(bytes);
  return 'png' in made ? { mediaType: 'image/png', data: made.png } : null;
};
/** The picture's bytes as a vendor takes them: as they are, or — too big, or of another kind — made so by macOS's own
 *  `sips`; null where that cannot be done here, or it is no picture whatever its name (a Git LFS pointer, an empty
 *  file): a vendor refuses the whole request over one. */
export const pictureAt = async (path: string): Promise<Image | null> => {
  const bytes = await readFile(path);
  const kind = STARTS.find(({ at, start }) => bytes.subarray(at, at + start.length).equals(start));
  if (kind === undefined) return await madePng(bytes);
  if (bytes.length <= MAX_BYTES) return { mediaType: kind.type, data: bytes.toString('base64') };
  if (process.platform !== 'darwin') return null;
  const made = await tryCatch(async () => {
    const dir = await ownTemp('picture'), out = join(dir, 'to.jpg');
    try {
      await sips(['-s', 'format', 'jpeg', '-Z', String(MAX_SIDE), path, '--out', out]);
      return await readFile(out);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  if (!made.ok) return null;
  const small = made.value;
  return small.length <= MAX_BYTES ? { mediaType: 'image/jpeg', data: small.toString('base64') } : null;
};

/** What one picture may weigh on its way to every client of the folder: four on a line stay far under what a client takes. */
const DRAWN_BYTES = 3_000_000;
/** The side a picture still too heavy at `MAX_SIDE` is made: at four bytes a pixel it cannot be over. */
const LAST_SIDE = 850;
const pixelsSaid = /pixel(?:Width|Height): (\d+)/gu;

type Size = { readonly width: number; readonly height: number };
/** A picture as a terminal draws it, a PNG and its size — or why it is not given one, and its size where that is known. */
export type Drawn = (Size & { readonly png: string }) | (Partial<Size> & { readonly undrawn: string });

const drawnAs = (png: Buffer, size: Size): Drawn => ({ png: png.toString('base64'), ...size });
/** A picture as it came, of whatever kind: a tool may give back one no vendor is sent. */
export type Encoded = { readonly mediaType: string; readonly data: string };
const UNDRAWN: Readonly<Record<string, string>> = { 'image/png': 'this kind of PNG is not drawn', 'image/jpeg': 'a JPEG is drawn on macOS only' };
const drawn = async (image: Encoded): Promise<Drawn> => {
  const bytes = Buffer.from(image.data, 'base64');
  const size = image.mediaType === 'image/png' ? pngSizeOf(bytes) : null;
  const light = bytes.length <= DRAWN_BYTES;
  if (size !== null && light && Math.max(size.width, size.height) <= MAX_SIDE) return drawnAs(bytes, size);
  if (process.platform === 'darwin') return await madeDrawable(bytes);
  if (size !== null) return light ? drawnAs(bytes, size) : { ...size, undrawn: 'too heavy to draw here' };
  return { undrawn: UNDRAWN[image.mediaType] ?? 'only a PNG is drawn here' };
};
/** Any picture as a PNG light enough to send, made by macOS's own `sips`: its side only ever made smaller. */
const madeDrawable = async (bytes: Buffer): Promise<Drawn> => {
  const dir = await ownTemp('picture');
  const [from, to] = [join(dir, 'from'), join(dir, 'to.png')];
  const made = await tryCatch(async (): Promise<Drawn> => {
    await writeFile(from, bytes, { flag: 'wx' });
    // An older `sips` fails on a file it cannot read, where a newer one answers with no size: both are the same answer.
    const sized = await tryCatch(() => sips(['-g', 'pixelWidth', '-g', 'pixelHeight', from]));
    const [width, height] = sized.ok ? [...sized.value.stdout.matchAll(pixelsSaid)].map((m) => Number(m[1])) : [];
    if (width === undefined || height === undefined) return { undrawn: 'it could not be read as a picture' };
    for (const side of [MAX_SIDE, LAST_SIDE]) {
      await sips(['-s', 'format', 'png', ...(Math.max(width, height) > side ? ['-Z', String(side)] : []), from, '--out', to]);
      if ((await stat(to)).size > DRAWN_BYTES) continue;
      const png = await readFile(to);
      const size = pngSizeOf(png);
      if (size !== null) return drawnAs(png, size);
    }
    return { width, height, undrawn: 'it could not be made a PNG this draws' };
  });
  await rm(dir, { recursive: true, force: true });
  return made.ok ? made.value : { undrawn: 'it could not be made a PNG' };
};
/** Each picture handed to `draw` by its place, as a terminal draws it or with why not. Never throws: nothing waits on it. */
export const drawnOf = async (images: readonly Encoded[], draw: (picture: Drawn, i: number) => void): Promise<void> => {
  for (const [i, image] of images.entries()) {
    const made = await tryCatch(() => drawn(image));
    attempt(() => { draw(made.ok ? made.value : { undrawn: 'it could not be read' }, i); });
  }
};

/** A file this reads as a picture, by its name. */
const ENDS = new RegExp(`${PICTURE_ENDS}$`, 'iu');
export const isPicture = (path: string): boolean => ENDS.test(path);

/** What `read_file` answers of one: where it is. Its pixels follow the call's answers, as a message of their own. */
const opened = z.object({ picture: z.string() });
const openedIn = (answer: unknown): string | undefined => opened.safeParse(answer).data?.picture;
/** What a goal answers of the pictures it took of its page: where they are. */
const taken = z.object({ pictures: z.array(z.string()) });
/** Every picture an answer names, opened or taken: what is drawn under its call. */
export const drawnIn = (answer: unknown): readonly string[] => [...[openedIn(answer) ?? []].flat(), ...(taken.safeParse(answer).data?.pictures ?? [])];
const openedPdf = z.object({ pdf: z.string() });

/** The characters of pictures and PDFs a conversation holds. */
const weight = (messages: readonly ChatMessage[]): number => messages.reduce((n, m) => n + (m.role === 'user' ? (m.images ?? []).reduce((k, i) => k + i.data.length, m.pdf?.data.length ?? 0) : 0), 0);
const picturesIn = (messages: readonly ChatMessage[]): readonly Image[] => messages.flatMap((m) => (m.role === 'user' ? m.images ?? [] : []));
/** Whether a thread has no room left for the pictures one more line may bring, by count or by weight. */
export const picturesFull = (messages: readonly ChatMessage[]): boolean => {
  return picturesIn(messages).length > FRONT.picturesMost - FRONT.picturesLine || weight(messages) >= FRONT.threadPictures;
};

/** The PDFs these answers opened, one after another, so each is weighed with those before it. */
const pdfsOpened = async (answers: readonly unknown[], before: readonly ChatMessage[]): Promise<readonly ChatMessage[]> => {
  const shown: ChatMessage[] = [];
  for (const a of answers) {
    const p = openedPdf.safeParse(a);
    if (p.success) shown.push(await pdfMessage(p.data.pdf, weight([...before, ...shown])));
  }
  return shown;
};

/** **The pictures and PDFs these answers opened**, shown as an agent's own reader shows them (2026-12-15): the chat on a key was told
 *  it "cannot describe binary content", where its CLI looks at the file. */
export const picturesOpened = async (answers: readonly unknown[], before: readonly ChatMessage[] = []): Promise<readonly ChatMessage[]> => {
  const room = FRONT.picturesMost - picturesIn(before).length;
  const shown = await Promise.all(answers.flatMap((a) => openedIn(a) ?? []).map(async (path, i) => ({ path, late: i >= room, image: i >= room ? null : await pictureAt(path).catch(() => null) })));
  const pictures = shown.map(({ path, late, image }): ChatMessage => ({ role: 'user', content: image === null ? `[${path} ${late ? `is not shown: ${String(FRONT.picturesMost)} pictures at most in one conversation` : 'could not be read as a picture'}]` : `[image: ${basename(path)}]`, ...(image === null ? {} : { images: [image] }) }));
  return [...pictures, ...(await pdfsOpened(answers, [...before, ...pictures]))];
};

const unseen = (path: string): string => `${basename(path)} could not be shown here, so nothing of it was seen: open it with your own file reader`;
/** **A tool door that shows the pictures its calls open**, on a path that runs the tools itself: such a path hands its model
 *  a call's words alone — a Codex chat told only where the file is answered a PIN it had not seen (2026-12-15). Where the
 *  path cannot show one, the call says so, so nothing is made up. */
export const showing = (dispatch: Dispatch, to: () => Pick<Provider, 'show'>): Dispatch => async (name, input, signal) => {
  const r = await dispatch(name, input, signal);
  const pdf = r.ok ? openedPdf.safeParse(r.value).data?.pdf : undefined;
  if (pdf !== undefined) return err(unseen(pdf));
  const path = r.ok ? openedIn(r.value) : undefined;
  if (path === undefined) return r;
  const image = await pictureAt(path).catch(() => null);
  const shown = image !== null && (await to().show?.([image])) === true;
  return shown ? r : err(unseen(path));
};
