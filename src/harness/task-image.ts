// A task's picture, for a client with no disk here (the owner, 2026-11-24: see a task's pictures from the phone). A
// worker's screenshot, a mock-up in the checkout, the photo a phone sent with a line: the thread names each by its
// path, and a phone can open none of them. So the Mac reads the one asked for and sends it, made small enough to cross
// the relay in one sealed message.
//
// What it reads is narrow on purpose (`repo.read` stays off the phone, `core/relay.ts`): a regular file that really is
// a picture, and only from the task's own checkout — by its real path, so a link pointing out of the checkout is
// refused — or from the pictures a phone sent (`sent-pictures.ts`), by the names that file gives them. It is opened once
// (`picture-file.ts`), and its declared size is read (`picture-header.ts`) before any program decodes it.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { PICTURE_ENDS } from '../core/files.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { imageParams, TASK_IMAGE_CHARS, type TaskImage } from '../core/rpc.js';
import type { Store } from '../memory/store.js';
import { NOT_A_REPO } from './booted.js';
import { pictureBytes } from './picture-file.js';
import { kindOf, sizeOf, type Kind, type Size } from './picture-header.js';
import { realInside } from './preview.js';
import { SENT_NAME } from './sent-pictures.js';
import { paths } from '../core/paths.js';
import { FACTS_DIR } from '../workers/browser-asks.js';
import { taking, type Handler } from './taking.js';

const run = promisify(execFile);

/** The program that makes a picture smaller, and how long one call may take in all. */
type Shrinker = { readonly program: string; readonly ms: number };

export type ImageDeps = {
  readonly store: Pick<Store, 'tasks'>;
  /** The folder a phone's pictures are kept in: the daemon home's `drops`. */
  readonly drops: string;
  /** The folder agents' homes sit in: the daemon home's `vendor`. */
  readonly vendor?: string;
  /** macOS's `sips`; a test names its own. */
  readonly shrinker?: Shrinker;
};

type Sent = Pick<TaskImage, 'mediaType' | 'base64' | 'width' | 'height'>;
type Picture = Sent & Pick<TaskImage, 'bytes'>;
type Found = { readonly bytes: Buffer; readonly kind: Kind; readonly size: Size };

/** The endings a picture's name may have: the same list the phone asks by (`TaskImage.names`). */
const ENDING = new RegExp(`${PICTURE_ENDS}$`, 'iu');
/** A picture file larger than this is not read at all. */
const SOURCE_BYTES = 40_000_000;
/** A picture that says it has more pixels than this is not decoded, here or on the phone: it is a gigabyte unpacked. */
const MOST_PIXELS = 100_000_000;
/** The longest side a picture made smaller keeps, tried in turn: a phone's width, then half of it. */
const PHONE_SIDE = 1024;
const HALF_SIDE = 512;
const SIDES = [PHONE_SIDE, HALF_SIDE] as const;
/** The relay gives a call up at ten seconds; the answer, waiting its turn included, comes before that. */
const CALL_MS = 7_000;
const SIPS: Shrinker = { program: '/usr/bin/sips', ms: CALL_MS };
const OWNER_ONLY = 0o600;
const TOO_LARGE = 'that picture is too large to send to a phone';
const UNREADABLE = 'that picture could not be read as a picture on this Mac';
const LATE = 'that picture took too long to make ready — try again';

/** The bytes as a phone takes them, or null when they are over what one picture may carry. Base64 is longer than the
 *  bytes it holds, so bytes over the characters allowed are not turned into it to find that out. */
const fitting = (bytes: Buffer, mediaType: Sent['mediaType'], size: Size): Sent | null => {
  if (bytes.length > TASK_IMAGE_CHARS) return null;
  const base64 = bytes.toString('base64');
  return base64.length <= TASK_IMAGE_CHARS ? { mediaType, base64, ...size } : null;
};

/** A PNG or JPEG already small enough goes as it is; anything else is made smaller first. */
const asItIs = (p: Found): Sent | null => (p.kind === 'png' || p.kind === 'jpeg' ? fitting(p.bytes, p.kind === 'png' ? 'image/png' : 'image/jpeg', p.size) : null);

type Job = { readonly program: string; /** The moment the call must have answered by. */ readonly by: number };

/** One run of the program, killed outright when the call's time is up. */
const shrunk = async (o: Job, from: string, to: string, side: number): Promise<Result<Sent | null, string>> => {
  const left = o.by - Date.now();
  if (left <= 0) return err(LATE);
  const made = await tryCatch(() => run(o.program, ['-s', 'format', 'jpeg', '-Z', String(side), from, '--out', to], { timeout: left, killSignal: 'SIGKILL' }));
  if (!made.ok) return err(Date.now() >= o.by ? LATE : UNREADABLE);
  const bytes = await readFile(to);
  const size = sizeOf(bytes, 'jpeg');
  return size === null ? err(UNREADABLE) : ok(fitting(bytes, 'image/jpeg', size));
};

/** A JPEG made smaller by macOS's own `sips`, at a phone's width, then at half of it. It is given a copy of the bytes
 *  that were checked, in a folder of its own that is removed whatever happens — never the file in the checkout, which
 *  may be another by now. */
const smaller = async (o: Job, p: Found): Promise<Result<Sent, string>> => {
  const dir = await mkdtemp(join(tmpdir(), 'briefy-picture-'));
  try {
    const from = join(dir, `from.${p.kind}`);
    await writeFile(from, p.bytes, { mode: OWNER_ONLY, flag: 'wx' });
    for (const side of SIDES) {
      const made = await shrunk(o, from, join(dir, `to-${String(side)}.jpg`), side);
      if (!made.ok) return made;
      if (made.value !== null) return ok(made.value);
    }
    return err(TOO_LARGE);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** The work's answer, or that it took too long, by this moment. */
const answeredBy = async <T>(by: number, work: Promise<Result<T, string>>): Promise<Result<T, string>> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Result<T, string>>((resolve) => {
    timer = setTimeout(() => {
      resolve(err(LATE));
    }, Math.max(0, by - Date.now()));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
};

/** Pictures read and made smaller one at a time, for the whole daemon: each may be a gigabyte while it is open. A turn
 *  ends at its call's own time, so a file that never answers holds up no other for longer. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(by: number, work: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const mine = turn.then(() => (Date.now() >= by ? err(LATE) : answeredBy(by, tryCatch(work).then((r) => (r.ok ? r.value : err(UNREADABLE))))));
  turn = mine;
  return mine;
};

/** Only macOS has `sips`. Elsewhere a picture that is not already a small PNG or JPEG cannot be sent. */
const madeSmaller = (program: string | undefined, by: number, p: Found): Promise<Result<Sent, string>> => {
  if (program !== undefined) return smaller({ program, by }, p);
  return Promise.resolve(err(p.kind === 'png' || p.kind === 'jpeg' ? TOO_LARGE : `a ${p.kind} picture can only be sent to a phone from a Mac`));
};

/** The picture in a file already found to be one a phone may ask for, checked on the bytes that will be used. */
const foundAt = async (file: string, name: string): Promise<Result<Found, string>> => {
  const read = await pictureBytes(file, SOURCE_BYTES);
  if (!read.ok) return err(read.error === 'too large' ? TOO_LARGE : read.error === 'moved' ? `${name} changed while it was being read — try again` : `${name} is not a file to read`);
  const kind = kindOf(read.value);
  if (kind === null) return err(`${name} is named like a picture, but it is not one`);
  const size = sizeOf(read.value, kind);
  if (size === null) return err(`${name} does not say how large a picture it is, so it was not opened`);
  return size.width * size.height > MOST_PIXELS ? err(TOO_LARGE) : ok({ bytes: read.value, kind, size });
};

const pictureAt = async (d: ImageDeps, by: number, file: string, name: string): Promise<Result<Picture, string>> => {
  if (!ENDING.test(file)) return err(`${name} is not a picture: a phone is sent png, jpg, jpeg, gif, webp and heic files`);
  const program = d.shrinker?.program ?? (process.platform === 'darwin' ? SIPS.program : undefined);
  return inTurn(by, async () => {
    const found = await foundAt(file, name);
    if (!found.ok) return found;
    const whole = asItIs(found.value);
    const sent = whole === null ? await madeSmaller(program, by, found.value) : ok(whole);
    return sent.ok ? ok({ ...sent.value, bytes: found.value.bytes.length }) : sent;
  });
};

/** A picture a phone sent, by its real place: a file directly in `drops`, under a name `sent-pictures.ts` gives.
 *  Null for anything else — a dropped screenshot of the desk's, a link in `drops` pointing somewhere else. */
const sentPicture = async (drops: string, path: string): Promise<string | null> => {
  if (!isAbsolute(path)) return null;
  const real = await tryCatch(async () => ({ file: await realpath(path), dir: await realpath(drops) }));
  return real.ok && dirname(real.value.file) === real.value.dir && SENT_NAME.test(basename(real.value.file)) ? real.value.file : null;
};

/** The task's checkout — null once it has been given back — and whether it is an agent's, or that there is no such task. */
const checkoutOf = (store: ImageDeps['store'], taskId: string): Result<{ readonly checkout: string | null; readonly agent: boolean }, string> => {
  const rows = store.tasks();
  const row = rows.ok ? rows.value.find((r) => r.id === taskId) : undefined;
  if (row === undefined) return err(`no task #${taskId}`);
  return ok({ checkout: row.worktree === null || row.worktree === '' ? null : row.worktree, agent: row.room !== '' });
};

/** **An agent's own pictures** (the owner, 2026-12-02, wanting its screenshots in its stream on the phone): the folder
 *  its home keeps beside the checkout, where Briefy's browser saves the screenshots its conversation reads by path
 *  (`room-home.ts`, `browser.ts`). Only that folder, only for an agent, and only a path that names it: by its real
 *  place, so a link out of it is refused as one out of the checkout is. */
const agentPicture = async (d: ImageDeps, p: Asked): Promise<Result<string, string> | null> => {
  const own = join(d.vendor ?? join(paths.home, 'vendor'), `room-${p.taskId}`, FACTS_DIR);
  if (!isAbsolute(p.path) || !p.path.startsWith(`${own}/`)) return null;
  return realIn(own, p);
};

type Asked = { readonly taskId: string; readonly path: string };

/** Why a path was not found in the checkout, by the picture's name alone: what the Mac said may hold a path of its own. */
const notFound = (said: string, name: string): string => {
  if (said.startsWith('no such file')) return `no such file in the task's checkout: ${name}`;
  if (said.endsWith('points outside the repo')) return `${name} points outside the task's checkout`;
  return said.startsWith('path leaves the repo') ? `${name} is outside the task's checkout` : `${name} could not be read on this Mac`;
};

/** The real file a path names inside the task's checkout, a link followed to where it ends (`preview.ts realInside`). */
const inCheckout = async (checkout: string | null, p: Asked): Promise<Result<string, string>> => {
  if (checkout === null) return err(`task #${p.taskId} has no checkout any more, so its pictures cannot be read`);
  return realIn(checkout, p);
};

/** The real file a path names inside `root`, or why not, said by the picture's name alone. */
const realIn = async (root: string, p: Asked): Promise<Result<string, string>> => {
  const file = await realInside(root, p.path);
  return file.ok ? file : err(notFound(file.error, basename(p.path)));
};

const answer = async (d: ImageDeps, by: number, p: Asked): Promise<Result<TaskImage, string>> => {
  const checkout = checkoutOf(d.store, p.taskId);
  if (!checkout.ok) return checkout;
  const sent = await sentPicture(d.drops, p.path);
  const own = sent === null && checkout.value.agent ? await agentPicture(d, p) : null;
  const file = sent !== null ? ok(sent) : (own ?? (await inCheckout(checkout.value.checkout, p)));
  if (!file.ok) return file;
  const picture = await pictureAt(d, by, file.value, basename(p.path));
  return picture.ok ? ok({ path: p.path, ...picture.value }) : picture;
};

/** The calls being answered now: one asked again while it is still being answered shares the answer. */
const asking = new WeakMap<ImageDeps, Map<string, Promise<Result<TaskImage, string>>>>();

/** `task.image`: one picture of a task's, as a JPEG or a PNG in base64 no longer than `TASK_IMAGE_CHARS`. A picture the
 *  phone sent is read for a task whose checkout was given back too; a task that is not there has none. */
export const taskImage = (d: ImageDeps, p: Asked): Promise<Result<TaskImage, string>> => {
  const now = asking.get(d) ?? new Map<string, Promise<Result<TaskImage, string>>>();
  asking.set(d, now);
  const key = JSON.stringify([p.taskId, p.path]);
  const by = Date.now() + (d.shrinker ?? SIPS).ms;
  const answered = now.get(key) ?? answeredBy(by, answer(d, by, p)).finally(() => now.delete(key));
  now.set(key, answered);
  return answered;
};

/** The call, for an attachment's table (`handlers.ts`), beside `task.diff`. A folder that is no repo has no task to
 *  read a picture of, and says so in the words every other call about a repo does. */
export const imageHandlers = (d: ImageDeps, repo: string): readonly (readonly [string, Handler])[] => [
  ['task.image', taking(imageParams, 'task.image needs {taskId, path}', (p) => (repo === '' ? err(NOT_A_REPO) : taskImage(d, p)))],
];
