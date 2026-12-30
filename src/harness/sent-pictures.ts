// Pictures sent with a line by a client that shares no disk with the daemon (a phone, 2026-11-23: "Photos in a task.
// Your Mac only accepts words for a new task"). A picture dropped on the composer here is a file the line mentions as
// `@<path>` (`ui/drop.ts`, `front-images.ts`); a phone has no path to give. So the bytes ride the call, are kept
// under the home's `drops` — the folder a passing screenshot is already copied to, emptied by the same reclaim
// (`earlier-life.ts`) — and the line gains the same mentions. Everything after that is the one existing road: in a line
// asking for work, a picture is copied into the project's `Files/` as any dropped file is (`project-files.ts`).
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { underHome } from '../core/repo.js'; import { NOT_A_PICTURE, PICTURES_NOT_KEPT, PICTURES_TOO_LARGE, TOO_MANY_PICTURES } from '../core/sent-refusals.js';
import { LOCAL_PICTURE_CHARS } from '../browser/channel.js'; import { atWindow, type Who } from '../core/hello.js';
import { err, ok, toError, type Result } from '../core/result.js';

/** At most this many pictures ride one line, as a dropped line's do (`front-images.ts MAX_IMAGES`). */
const SENT_PICTURES = 4;
/** All of one line's pictures together, in base64 characters: the call crosses the relay sealed, in one message. */
export const SENT_PICTURE_CHARS = 600_000;

/** How each kind of file begins. */
export const BEGINS = { 'image/jpeg': Buffer.from('ffd8ff', 'hex'), 'image/png': Buffer.from('89504e47', 'hex') } as const;
export const starts = (bytes: Buffer, magic: Buffer): boolean => bytes.subarray(0, magic.length).equals(magic);

/** How a kept picture is named: the moment it came, and its place in the line. `task.image` sends back only these. */
export const SENT_NAME = /^\d+-sent-\d\.(?:jpg|png)$/u;

type Sent = readonly { readonly mediaType: keyof typeof BEGINS; readonly data: string }[];
/** Why a line's pictures are more than it carries, by count or by `cap` base64 characters together; null where they fit. */
const tooMany = (images: Sent, cap: number): string | null => (images.length > SENT_PICTURES ? `${TOO_MANY_PICTURES} ${String(SENT_PICTURES)} pictures` : images.reduce((n, i) => n + i.data.length, 0) > cap ? PICTURES_TOO_LARGE : null);
/** The cap on a line's pictures: a window of Briefy's on this machine sends over its own socket, any other over the relay. */
export const pictureCap = (who: Who | undefined): number => (atWindow(who) ? LOCAL_PICTURE_CHARS : SENT_PICTURE_CHARS);
/** The line with a mention for each picture kept, or why one was refused: nothing is kept unless all are pictures. */
export const withSentPictures = async (home: string, input: string, images: Sent | undefined, { now = Date.now(), cap = SENT_PICTURE_CHARS } = {}): Promise<Result<string, string>> => {
  if (images === undefined || images.length === 0) return ok(input);
  const over = tooMany(images, cap); if (over !== null) return err(over);
  const files = images.map((image, i) => {
    const bytes = Buffer.from(image.data, 'base64');
    return starts(bytes, BEGINS[image.mediaType]) ? { bytes, name: `${String(now)}-sent-${String(i + 1)}.${image.mediaType === 'image/png' ? 'png' : 'jpg'}` } : null;
  });
  if (files.some((f) => f === null)) return err(NOT_A_PICTURE);
  const dir = join(home, 'drops');
  try {
    await mkdir(dir, { recursive: true });
    const kept = files.filter((f) => f !== null).map((f) => ({ bytes: f.bytes, path: join(dir, f.name) }));
    for (const f of kept) await writeFile(f.path, f.bytes, { mode: 0o600 });
    // `~/…`, as a drop's own mention is spelled (`ui/drop.ts`): the line reaches the model and the phone, and a home's
    // path names its owner. The daemon reads `~/` back wherever it reads a mention.
    return ok(`${input} ${kept.map((f) => `@${underHome(f.path, homedir())}`).join(' ')}`);
  } catch (cause) {
    return err(`${PICTURES_NOT_KEPT}: ${toError(cause).message}`);
  }
};
