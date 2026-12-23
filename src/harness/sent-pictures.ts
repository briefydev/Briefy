// Pictures sent with a line by a client that shares no disk with the daemon (a phone, 2026-11-23: "Photos in a task.
// Your Mac only accepts words for a new task"). A picture dropped on the composer here is a file the line mentions as
// `@<path>` (`ui/drop.ts`, `front-images.ts`); a phone has no path to give. So the bytes ride the call, are kept
// under the home's `drops` — the folder a passing screenshot is already copied to, emptied by the same reclaim
// (`earlier-life.ts`) — and the line gains the same mentions. Everything after that is the one existing road: in a line
// asking for work, a picture is copied into the project's `Files/` as any dropped file is (`project-files.ts`).
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { underHome } from '../core/repo.js';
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

/** The line with a mention for each picture kept, or why one was refused: nothing is kept unless all are pictures. */
export const withSentPictures = async (home: string, input: string, images: readonly { readonly mediaType: keyof typeof BEGINS; readonly data: string }[] | undefined, now = Date.now()): Promise<Result<string, string>> => {
  if (images === undefined || images.length === 0) return ok(input);
  if (images.length > SENT_PICTURES) return err(`a line carries at most ${String(SENT_PICTURES)} pictures`);
  if (images.reduce((n, i) => n + i.data.length, 0) > SENT_PICTURE_CHARS) return err('the pictures are too large to send together: send fewer, or smaller ones');
  const files = images.map((image, i) => {
    const bytes = Buffer.from(image.data, 'base64');
    const png = image.mediaType === 'image/png';
    return starts(bytes, BEGINS[image.mediaType]) ? { bytes, name: `${String(now)}-sent-${String(i + 1)}.${png ? 'png' : 'jpg'}` } : null;
  });
  if (files.some((f) => f === null)) return err('one of the pictures is not a JPEG or PNG image');
  const dir = join(home, 'drops');
  try {
    await mkdir(dir, { recursive: true });
    const paths: string[] = [];
    for (const f of files) {
      if (f === null) continue;
      await writeFile(join(dir, f.name), f.bytes, { mode: 0o600 });
      paths.push(join(dir, f.name));
    }
    // `~/…`, as a drop's own mention is spelled (`ui/drop.ts`): the line reaches the model and the phone, and a home's
    // path names its owner. The daemon reads `~/` back wherever it reads a mention.
    return ok(`${input} ${paths.map((p) => `@${underHome(p, homedir())}`).join(' ')}`);
  } catch (cause) {
    return err(`the pictures could not be kept: ${toError(cause).message}`);
  }
};
