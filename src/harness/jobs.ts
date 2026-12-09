// The daemon's half of the jobs thread (`jobs-thread.ts`, scale step 1): each job is asked on the thread and the loop
// goes on answering everyone else while it runs (`workers/thread-hub.ts askThread`). Every job has a time limit: one
// still running past it is answered with that and said in the daemon's log, and the thread goes on without it once
// nobody else is asking. The same job asked again while one runs shares it (design §4.3: "coalesce the same job").
import { err, ok, type Result } from '../core/result.js';
import { askThread, threadHub, type Ear } from '../workers/thread-hub.js';
import type { EditsAsk, EditsRead, SweepAsk, SweepRead } from './edits-read.js';
import type { FromThread, TapeAsk, ToThread } from './jobs-wire.js';
import type { Line, TapeBytes } from '../memory/tape.js';
import type { Store } from '../memory/store.js';
import type { TipAsk, TipRead } from './main-tip.js';

const hub = threadHub<ToThread, FromThread, Ear<FromThread>>({ path: 'harness/jobs-thread', named: 'the jobs thread', closed: 'the jobs thread closed before it answered' });

/** What a thread answering some other question than the one asked is told as: never taken for the answer. */
const ASKED_ELSE = 'the jobs thread answered another question';

/** The longest an edited-after look may read: a whole look of the owner's week took seconds on the loop at worst,
 *  under swap; ten times the worst seen leaves a slow disk its time and still frees a thread a hung git holds. */
const EDITS_MS = 600_000;
/** The longest the main watch's read of its tip may take: a fetch on a slow network, and a declaration read. */
const TIP_MS = 300_000;
/** The longest a picture may take to be checked and written: a full screen is a few megabytes. */
const FRAME_MS = 30_000;
/** The longest a tape may take to be made or read: #543's 26,468 events took about 50 ms on the loop. */
const TAPE_MS = 120_000;
const MS_PER_S = 1000;

/** The jobs running now, by what they are: a second ask of the same one joins it. */
const running = new Map<string, Promise<Result<FromThread, string>>>();

/** One job on the thread, joined where the same one runs; a job the thread says failed is that failure. */
const job = (key: string, question: (k: number) => ToThread, limitMs: number): Promise<Result<FromThread, string>> => {
  const already = running.get(key);
  if (already !== undefined) return already;
  const asked = askThread(hub, question, { ms: limitMs, said: `the jobs thread: ${key} ran past ${String(limitMs / MS_PER_S)} s; it was left to finish alone` }).then((r) => (r.ok && r.value.t === 'failed' ? err(r.value.why) : r));
  running.set(key, asked);
  void asked.finally(() => running.delete(key));
  return asked;
};

/** One edited-after look's reading of a repo (`edits-read.ts readEdits`). */
export const editsOff = async (ask: EditsAsk): Promise<Result<EditsRead, string>> => {
  const r = await job(`edited-after look of ${ask.cwd}`, (k) => ({ k, t: 'edits', ask }), EDITS_MS);
  if (!r.ok) return r;
  return r.value.t === 'edits' ? ok(r.value.read) : err(ASKED_ELSE);
};

/** The edited-after watch's one-time sweep of a repo (`edits-read.ts sweepEdits`). */
export const sweepOff = async (ask: SweepAsk): Promise<Result<SweepRead, string>> => {
  const r = await job(`edited-after sweep of ${ask.cwd}`, (k) => ({ k, t: 'sweep', ask }), EDITS_MS);
  if (!r.ok) return r;
  return r.value.t === 'sweep' ? ok(r.value.read) : err(ASKED_ELSE);
};

/** The main watch's read of the default branch's tip (`main-tip.ts readTip`). */
export const tipOff = async (ask: TipAsk): Promise<Result<TipRead, string>> => {
  const r = await job(`main-watch tip of ${ask.cwd}`, (k) => ({ k, t: 'tip', ask }), TIP_MS);
  if (!r.ok) return r;
  return r.value.t === 'tip' ? ok(r.value.read) : err(ASKED_ELSE);
};

/** A folder's picture being written, and the newest one asked for since — written next, any between it dropped — with
 *  everyone waiting on it (design 4.3: "screen frames: keep the newest only"). */
type Framing = { next: unknown; readonly waiting: ((kept: Result<string, string>) => void)[] };
const framing = new Map<string, Framing>();
const NONE = Symbol('none');

const folderOf = (params: unknown): string => (typeof params === 'object' && params !== null && 'folder' in params && typeof params.folder === 'string' ? params.folder : '');

/** The client's picture for its next start (`client.frame`), checked and written on the thread; while one of the folder's
 *  is written, a newer one waits in its place and the one it replaces is never written. */
export const frameOff = (params: unknown): Promise<Result<string, string>> => {
  const folder = folderOf(params);
  const line = framing.get(folder);
  if (line !== undefined) {
    line.next = params;
    return new Promise((resolve) => line.waiting.push(resolve));
  }
  const mine: Framing = { next: NONE, waiting: [] };
  framing.set(folder, mine);
  const write = async (picture: unknown): Promise<Result<string, string>> => {
    const r = await job(`picture of ${folder}`, (k) => ({ k, t: 'frame', ask: picture }), FRAME_MS);
    if (!r.ok) return r;
    return r.value.t === 'frame' ? r.value.kept : err(ASKED_ELSE);
  };
  return (async () => {
    let kept = await write(params);
    while (mine.next !== NONE) {
      const next = mine.next;
      mine.next = NONE;
      kept = await write(next);
    }
    framing.delete(folder);
    for (const told of mine.waiting) told(kept);
    return kept;
  })();
};

/** A finished task's tape made on the thread from what it had and the rows moving in (`memory/tape.ts tapeOf`). */
export const tapeOff = async (ask: TapeAsk): Promise<Result<TapeBytes & { readonly events: number }, string>> => {
  const r = await job(`tape of #${ask.taskId}`, (k) => ({ k, t: 'tape', ask }), TAPE_MS);
  if (!r.ok) return r;
  return r.value.t === 'tape' ? ok(r.value.made) : err(ASKED_ELSE);
};

/** A task's tape read back on the thread, line by line with each one's seq and type (`memory/tape.ts decoded`). */
const decodeOff = async (taskId: string, tape: TapeBytes): Promise<Result<readonly Line[], string>> => {
  const r = await job(`reading #${taskId}'s tape`, (k) => ({ k, t: 'decode', ask: { ...tape, taskId } }), TAPE_MS);
  if (!r.ok) return r;
  return r.value.t === 'decode' ? ok(r.value.lines) : err(ASKED_ELSE);
};

/** A task's tape read on the thread before a page of it is read on the loop (`task.timeline`, a pane opened or paged):
 *  the loop then pages what the thread decoded, never decompresses, fingerprints and parses the tape itself. Nothing
 *  where it is not sealed, is read already, or the thread could not read it — the page is then read as ever. */
export const warmTape = async (store: Pick<Store, 'tapeRead' | 'adoptDecoded' | 'decodedNow'>, taskId: string): Promise<void> => {
  if (store.decodedNow(taskId)) return;
  const tape = store.tapeRead(taskId);
  if (!tape.ok || tape.value === null) return;
  const lines = await decodeOff(taskId, tape.value);
  if (lines.ok) store.adoptDecoded(taskId, tape.value.hash, lines.value);
};
