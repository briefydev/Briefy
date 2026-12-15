// A picture file as a model is shown it: one dropped on the line (`harness/front-images.ts`), and one the chat opens itself.
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { err } from '../core/result.js';
import type { ChatMessage, Dispatch, Image, Provider } from './types.js';

/** Past this a picture is made smaller before it is sent: the vendors refuse one of five megabytes. */
const MAX_BYTES = 4_500_000;
/** The longest side a picture made smaller keeps: a screen's words still read at it. */
const MAX_SIDE = 2000;

const mediaOf = (path: string): Image['mediaType'] => (/\.png$/iu.test(path) ? 'image/png' : 'image/jpeg');

/** The picture's bytes as a vendor takes them: as they are, or — too big — a JPEG made smaller by macOS's own
 *  `sips`; null where it is too big and cannot be made smaller here. */
export const pictureAt = async (path: string): Promise<Image | null> => {
  const bytes = await readFile(path);
  if (bytes.length <= MAX_BYTES) return { mediaType: mediaOf(path), data: bytes.toString('base64') };
  if (process.platform !== 'darwin') return null;
  const out = join(tmpdir(), `briefy-${String(process.pid)}-${basename(path)}.jpg`);
  const made = spawnSync('sips', ['-s', 'format', 'jpeg', '-Z', String(MAX_SIDE), path, '--out', out], { encoding: 'utf8' });
  if (made.status !== 0) return null;
  const small = await readFile(out);
  return small.length <= MAX_BYTES ? { mediaType: 'image/jpeg', data: small.toString('base64') } : null;
};

/** A file this reads as a picture, by its name. */
export const isPicture = (path: string): boolean => /\.(?:png|jpe?g)$/iu.test(path);

/** What `read_file` answers of one: where it is. Its pixels follow the call's answers, as a message of their own. */
const opened = z.object({ picture: z.string() });

/** **The pictures these answers opened**, shown as an agent's own reader shows them (2026-12-15): the chat on a key was told
 *  it "cannot describe binary content", where its CLI looks at the file. */
export const picturesOpened = async (answers: readonly unknown[]): Promise<readonly ChatMessage[]> => {
  const shown = await Promise.all(answers.flatMap((a) => { const p = opened.safeParse(a); return p.success ? [p.data.picture] : []; }).map(async (path) => ({ path, image: await pictureAt(path).catch(() => null) })));
  return shown.map(({ path, image }) => ({ role: 'user', content: image === null ? `[${path} could not be read as a picture]` : `[image: ${basename(path)}]`, ...(image === null ? {} : { images: [image] }) }));
};

/** **A tool door that shows the pictures its calls open**, on a path that runs the tools itself: such a path hands its model
 *  a call's words alone — a Codex chat told only where the file is answered a PIN it had not seen (2026-12-15). Where the
 *  path cannot show one, the call says so, so nothing is made up. */
export const showing = (dispatch: Dispatch, to: () => Pick<Provider, 'show'>): Dispatch => async (name, input, signal) => {
  const r = await dispatch(name, input, signal);
  const path = r.ok ? opened.safeParse(r.value).data?.picture : undefined;
  if (path === undefined) return r;
  const image = await pictureAt(path).catch(() => null);
  const shown = image !== null && (await to().show?.([image])) === true;
  return shown ? r : err(`${basename(path)} could not be shown here, so nothing of it was seen: open it with your own file reader`);
};
