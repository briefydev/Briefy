// Files a person drops into a line, copied into its project (the owner, 2026-11-29: "if someone directly drop it some
// files and give instructions it should edit it and save it locally"). A drop is `@<path>` in the line they typed
// (`ui/drop.ts`), and a phone's picture is one kept in Briefy's drops (`sent-pictures.ts`); the chat may name either
// again in its brief. A path written in prose, or one only the chat wrote, is a reference and stays as written. Each
// dropped file gets its copy in the project — video in `Footage/`, sound in `Music/`, the rest in `Sources/` — and every
// word that goes on names the copy by its place there (`Footage/a.mov`), never by where the original lives. A login or
// a key is never one of them: what the jail keeps from every worker is not copied where every worker reads.
//
// A copy, never a move, and never over a file (`copied-in.ts`, made whole under a hidden name and only then named): a
// name already taken by other bytes gets ` 2`. The same bytes are never copied twice: a file whose copy is already in
// the project's safety net as it is (committed, unchanged) is named by that copy. Goal inputs find the files
// (`goal-external-files.ts`), behind the same protected places; their 64 MiB cap is a goal's — one clip is bigger — so
// the copy-in's own limit is the free space of the disk it copies to, git's copy counted, said before anything is copied.
import type { Stats } from 'node:fs';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { cancellationSignal, withoutCancellation } from '../core/abort.js';
import { copyCardId, COPY_THEM } from '../core/init-card.js';
import { log } from '../core/log.js';
import { FOLDER_OF, kindOf, NOUN_OF, type FileKind } from '../core/project-place.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { gitSaid } from '../core/sentences.js';
import { oneAtATime } from '../core/serialize.js';
import { fileSize, plural } from '../core/words.js';
import { ensureCommitIdentity, gitIn } from '../workers/worktree.js';
import type { Asker } from './ask.js';
import { insidePath } from '../core/same-path.js';
import { commitOnly } from './checks.js';
import { CHUNK, copiedInto, copying, COPY_STOPPED, DISKS, leftBehind, NOT_LET, unreadable, type Disks } from './copied-in.js';
import { droppedIn, type Dropped, type Named } from './dropped.js';
import { spelledAs } from './goal-external-files.js';
import { codeOf } from './preview.js';

/** One outside file and its place in the project: `at` is its project path; `copy` false where those bytes are there
 *  already; `keep` false where they are in its safety net as they are — tracked, and the same at HEAD (`inHead`). */
export type Placed = { readonly source: string; readonly at: string; readonly bytes: number; readonly kind: FileKind; readonly copy: boolean; readonly keep: boolean };

/** Past this many names taken by other bytes (`a 2.mov` … ) a file is not given another. */
const NAMES = 100;

/** What is at a path, or null where nothing is. */
const present = async (path: string): Promise<Stats | null> => {
  const r = await tryCatch(() => stat(path));
  return r.ok ? r.value : null;
};

/** Whether two files hold the same bytes, read side by side and stopped at the first difference. */
const sameBytes = async (a: string, b: string): Promise<boolean> => {
  const [x, y] = [await open(a, 'r'), await open(b, 'r')];
  try {
    const [bx, by] = [Buffer.alloc(CHUNK), Buffer.alloc(CHUNK)];
    for (;;) {
      const [rx, ry] = await Promise.all([x.read(bx, 0, CHUNK, null), y.read(by, 0, CHUNK, null)]);
      if (rx.bytesRead !== ry.bytesRead || !bx.subarray(0, rx.bytesRead).equals(by.subarray(0, ry.bytesRead))) return false;
      if (rx.bytesRead === 0) return true;
    }
  } finally {
    await Promise.all([x.close(), y.close()]);
  }
};

/** A file's place: the first name in its folder that is free, or that holds these bytes already. Names are told apart
 *  case-blind, as a Mac's disk tells them: `a.MOV` and `a.mov` from two folders are two names, never one. */
const placeOf = async (project: string, source: string, taken: Set<string>): Promise<Placed> => {
  const info = await stat(source);
  const kind = kindOf(source);
  const ext = extname(source);
  for (let n = 1; n <= NAMES; n += 1) {
    const at = join(FOLDER_OF[kind], n === 1 ? basename(source) : `${basename(source, ext)} ${String(n)}${ext}`);
    const there = taken.has(at.toLowerCase()) ? undefined : await present(join(project, at));
    if (there === null) {
      taken.add(at.toLowerCase());
      return { source, at, bytes: info.size, kind, copy: true, keep: true };
    }
    if (there?.isFile() === true && there.size === info.size && (await sameBytes(source, join(project, at)))) return { source, at, bytes: info.size, kind, copy: false, keep: false };
  }
  throw new Error(`${basename(source)} has no free name left in ${FOLDER_OF[kind]}`);
};

/** Where each named file goes in `project` — which need not exist yet — once each, in the order named. */
export const placedIn = async (project: string, named: Named): Promise<readonly Placed[]> => {
  const taken = new Set<string>();
  const placed: Placed[] = [];
  for (const source of new Set(named.flatMap((n) => n.sources))) placed.push(await placeOf(project, source, taken));
  return placed;
};

/** The names git lists of `at` (`ls-files`: tracked; `diff HEAD`: not as HEAD has them), or null where it could not. */
const listed = async (repo: string, args: readonly string[], at: readonly string[]): Promise<ReadonlySet<string> | null> => {
  const r = await gitIn(repo, ['--literal-pathspecs', ...args, '-z', '--', ...at]);
  return r.ok ? new Set(r.value.split('\0').filter((p) => p !== '')) : null;
};

/** **Already in the project means in its safety net as it is** (the review of 2026-11-29): the same bytes on disk where a
 *  copy's commit failed, or ones put there and never committed, are not in the commit a task forks from. Those are kept
 *  with the new copies; only a file tracked and the same at HEAD is named by its copy with nothing to do. */
const inHead = async (repo: string, placed: readonly Placed[]): Promise<readonly Placed[]> => {
  const there = placed.filter((p) => !p.copy).map((p) => p.at);
  if (there.length === 0) return placed;
  const [tracked, changed] = await Promise.all([listed(repo, ['ls-files'], there), listed(repo, ['diff', '--name-only', 'HEAD'], there)]);
  const clean = (at: string): boolean => tracked?.has(at) === true && changed?.has(at) === false;
  return placed.map((p) => (p.copy || clean(p.at) ? p : { ...p, keep: true }));
};

/** The words, each named file spelled by its place in the project. */
export const inProject = (named: Named, placed: readonly Placed[]): ((words: string) => string) => {
  const at = new Map(placed.map((p) => [p.source, p.at]));
  const found = named.filter((n) => n.sources.every((s) => at.has(s))).map((n) => ({ text: n.text, stored: n.sources.map((s) => at.get(s) ?? s) }));
  return spelledAs(found, (path) => path);
};

/** Words the person typed at a card, gone on with their line: on a line of their own under it — or alone, where nothing
 *  went before them (the first words typed at the card). */
export const withMore = (line: string, more: string): string => {
  if (line === '') return more;
  return more === '' ? line : `${line}\n${more}`;
};

const KINDS: readonly FileKind[] = ['video', 'audio', 'picture', 'other'];
const listedAs = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`);
/** The files a copy-in puts in the project's safety net: those it copies, and those there that are not in it as they are. */
const keeping = (placed: readonly Placed[]): readonly Placed[] => placed.filter((p) => p.keep);
/** `3 clips and 1 track`: the files counted by what they are. */
export const whatOf = (placed: readonly Placed[]): string => listedAs(KINDS.flatMap((k) => {
  const n = placed.filter((p) => p.kind === k).length;
  return n === 0 ? [] : [plural(n, NOUN_OF[k])];
}));
/** `Footage and Music`: the folders they go into. */
export const foldersOf = (placed: readonly Placed[]): string => listedAs([...new Set(KINDS.filter((k) => placed.some((p) => p.kind === k)).map((k) => FOLDER_OF[k]))]);
/** How much a copy-in keeps: the bytes of the files it puts in the project's safety net. */
export const sizeOf = (placed: readonly Placed[]): string => fileSize(keeping(placed).reduce((n, p) => n + p.bytes, 0));
/** The files that could not be read, by name: nothing is copied while one of them cannot be. */
const blockedLine = (blocked: readonly string[]): string => `Briefy could not read ${listedAs(blocked)} — ${NOT_LET}; nothing was copied`;
/** The logins and keys dropped, by name: nothing is copied while one of them is in the line. */
export const secretLine = (names: readonly string[]): string =>
  `${listedAs(names)} ${names.length === 1 ? 'is a login or a key' : 'are logins or keys'}, which Briefy never hands to a worker or keeps in a project’s history — nothing was copied; send the line again without ${names.length === 1 ? 'it' : 'them'}`;
/** The files a person dropped, or why none is copied: a file Briefy may not read, or a login or a key. */
export const namedDrops = (d: Dropped): Result<Dropped['named'], string> => {
  if (d.blocked.length > 0) return err(blockedLine(d.blocked));
  return d.secret.length > 0 ? err(secretLine(d.secret)) : ok(d.named);
};

/** The nearest folder that is there, at or above `path`: where a folder not made yet will be made. */
const nearest = async (path: string): Promise<{ readonly at: string }> => {
  for (let at = path; ; at = dirname(at)) {
    if ((await present(at)) !== null || dirname(at) === at) return { at };
  }
};

/** What a copy-in needs on one disk: its copies, their safety net (git), the task's own copy where its checkout is on it. */
type Room = { readonly copies: number; readonly safety: number; readonly checkout: number; readonly free: number };
const NOTHING_COPIED = 'free some space and drop them again; nothing was copied';
/** `This clip needs` or `These 2 clips need`. */
const theseNeed = (kept: readonly Placed[]): string =>
  kept.length === 1 ? `This ${NOUN_OF[kept[0]?.kind ?? 'other']} needs` : `These ${new Set(kept.map((p) => p.kind)).size === 1 ? whatOf(kept) : plural(kept.length, 'file')} need`;
/** What a copy-in needs, in the words that say every part and the free space: what it takes against what the disk has. */
const roomSaid = (kept: readonly Placed[], n: Room): string => {
  const one = kept.length === 1;
  const its = one ? 'its' : 'their';
  const parts = [...(n.copies === 0 ? [] : [`${fileSize(n.copies)} for the ${one ? 'copy' : 'copies'}`]), `${fileSize(n.safety)} for ${its} safety net (git)`, ...(n.checkout === 0 ? [] : [`${fileSize(n.checkout)} for the task’s own copy`])];
  const why = parts.length === 1 ? ` ${parts[0] ?? ''}` : `: ${listedAs(parts)},`;
  return `${theseNeed(kept)} ${fileSize(n.copies + n.safety + n.checkout)}${why} and your disk has ${fileSize(n.free)} free — ${NOTHING_COPIED}`;
};
/** …and where the task's checkout is on a disk of its own (Briefy's home on another disk than the project). */
const checkoutSaid = (kept: readonly Placed[], bytes: number, free: number): string =>
  `The task’s own copy of ${kept.length === 1 ? 'this file' : 'these files'} needs ${fileSize(bytes)} on the disk Briefy keeps its work on, which has ${fileSize(free)} free — ${NOTHING_COPIED}`;

/** **Said before anything is copied**: what a copy-in takes of the disk it goes to against what that disk has free, or
 *  null where it fits. Git keeps a whole copy of every file it is given (the review of 2026-11-29: 30 GB of clips cloned
 *  onto a disk with 20 GB free filled it at `git add`), so each file counts once for that; a copy from another disk counts
 *  again for itself, where a clone on the same disk shares the bytes of the original; and the task's own checkout writes
 *  each file once more (`workers/cut.ts`: git's checkout never clones), on the disk `work` — Briefy's checkouts — is on. */
/** What a copy-in takes of the disk it goes to (`Room`), and whether the task's checkouts are on another disk. */
const roomOf = async (project: string, kept: readonly Placed[], disks: Disks, work: string): Promise<{ readonly n: Room; readonly bytes: number; readonly apart: boolean; readonly checkouts: string }> => {
  const there = (await nearest(project)).at;
  const here = await disks.disk(there);
  const moved = await Promise.all(kept.map(async (p) => (p.copy && (await disks.disk(p.source)) !== here ? p.bytes : 0)));
  const bytes = kept.reduce((sum, p) => sum + p.bytes, 0);
  const checkouts = (await nearest(work)).at;
  const apart = (await disks.disk(checkouts)) !== here;
  return { n: { copies: moved.reduce((sum, b) => sum + b, 0), safety: bytes, checkout: apart ? 0 : bytes, free: await disks.free(there) }, bytes, apart, checkouts };
};

/** A reading of the room a copy-in's kept files take on `disks` (`roomOf`): null where it keeps none. */
const onKeptRoom = (read: (kept: readonly Placed[], room: Awaited<ReturnType<typeof roomOf>>, disks: Disks) => Promise<string | null> | string | null) =>
  async (project: string, placed: readonly Placed[], disks: Disks = DISKS, work: string = paths.worktrees): Promise<string | null> => {
    const kept = keeping(placed);
    return kept.length === 0 ? null : read(kept, await roomOf(project, kept, disks, work), disks);
  };

export const roomFor = onKeptRoom(async (kept, { n, bytes, apart, checkouts }, disks) => {
  if (n.copies + n.safety + n.checkout > n.free) return roomSaid(kept, n);
  const elsewhere = apart ? await disks.free(checkouts) : bytes;
  return bytes <= elsewhere ? null : checkoutSaid(kept, bytes, elsewhere);
});

/** The owner, 2026-11-30: drops (or a folder's first commit) over 2 GB ask once — and (cards2-12) so does one that would
 *  leave the disk under 10 GB free. */
const ASK_OVER_BYTES = 2_147_483_648;
const FREE_FLOOR_BYTES = 10_737_418_240;

/** The size card's words: the size, and what it takes of the disk against what is free. */
const sizeSaid = (kept: readonly Placed[], o: { readonly bytes: number; readonly takes: number; readonly free: number }): string => {
  const [these, it] = kept.length === 1 ? [`This ${NOUN_OF[kept[0]?.kind ?? 'other']} is`, 'it'] : [`These ${whatOf(kept)} are`, 'them'];
  return `${these} ${fileSize(o.bytes)}. Copying ${it}, keeping ${it} in the project’s safety net (git) and the task’s own copy take about ${fileSize(o.takes)} of your disk, which has ${fileSize(o.free)} free. Copy ${it}?`;
};

/** **The one card a copy-in that fits still raises**: its words, or null for a copy-in that goes on with no card. Read
 *  after `roomFor`, which refuses one that does not fit at all. */
export const sizeAsk = onKeptRoom((kept, { n, bytes }) => {
  const takes = n.copies + n.safety + n.checkout;
  return bytes <= ASK_OVER_BYTES && n.free - takes >= FREE_FLOOR_BYTES ? null : sizeSaid(kept, { bytes, takes, free: n.free });
});

/** What a failed commit leaves, taken back — every file it was to keep out of the index, and off the disk the copies this
 *  call made, never a file of yours — so a retry keeps them afresh, rather than finding their bytes there and filing a task
 *  whose checkout does not have them. */
const takenBack = async (repo: string, placed: readonly Placed[]): Promise<void> => {
  await gitIn(repo, ['--literal-pathspecs', 'reset', '-q', '--', ...keeping(placed).map((p) => p.at)]);
  await Promise.all(copying(placed).map((p) => rm(join(repo, p.at), { force: true })));
};

/** **The copies in the project's safety net before the task forks**, so its checkout has them: one commit of exactly
 *  them, whatever else is waiting in the folder (`checks.ts commitOnly`, literally: `Wedding [4K].mp4` is that file and
 *  never a pattern), past the ignore file — a crash's `app.log` under `*.log` was dropped to be read — taking the
 *  checkout's own turn as a merge does. One that fails takes its copies back. Ok: the commit's sha. */
const committedIn = async (repo: string, placed: readonly Placed[]): Promise<Result<string, string>> => {
  const kept = keeping(placed);
  if (kept.length === 0) return ok('');
  const message = `Add ${whatOf(kept)} to ${foldersOf(kept)}`;
  return oneAtATime(repo, async () => {
    const identity = await ensureCommitIdentity(repo);
    const made = identity.ok ? await commitOnly(repo, kept.map((p) => p.at), message, { force: true }) : err(gitSaid(identity.error.message));
    // The commit's own sha, read inside the checkout's turn: what `files.copied` names and `^Z` rewinds.
    if (made.ok) return ok(made.value);
    await takenBack(repo, placed);
    return err(`the copies could not be kept in the project’s safety net (git): ${made.error}; nothing was copied`);
  });
};

const nth = (name: string, n: number): string => (n === 1 ? name : `${name} ${String(n)}`);

/** The name a new project under `root` is offered with: `Spring Sale`, else `Spring Sale 2` where that one is there — but
 *  not where all it holds is what a copy cut short left, which is taken back first (`copied-in.ts leftBehind`). */
export const freeName = async (root: string, name: string): Promise<string> => {
  for (let n = 1; n <= NAMES; n += 1) {
    const at = join(root, nth(name, n));
    if ((await present(at)) === null || (await leftBehind(at))) return nth(name, n);
  }
  return name;
};

/** A folder made for a new project under `root`, never over one there: `Spring Sale`, else `Spring Sale 2`, and on. */
export const freeFolder = async (root: string, name: string): Promise<Result<string, string>> => {
  const parent = await tryCatch(() => mkdir(root, { recursive: true }));
  if (!parent.ok) return err(`the folder for projects could not be made — ${unreadable(parent.error)}`);
  for (let n = 1; n <= NAMES; n += 1) {
    const at = join(root, nth(name, n));
    const made = await tryCatch(() => mkdir(at));
    if (made.ok) return ok(at);
    if (codeOf(made.error) !== 'EEXIST') return err(`${name} could not be made — ${unreadable(made.error)}`);
  }
  return err(`${name} and ${String(NAMES - 1)} more like it are taken — answer the card with another name`);
};

/** The size card's rows (the owner, 2026-11-30: a copy-in over 2 GB asks once): its yes, and its no. */
const NOT_NOW = 'not now';
const ROWS: readonly string[] = [COPY_THEM, NOT_NOW];
/** What the model and the `+` door hear when the size card was answered no: nothing was copied, the line is in history. */
const NOT_COPIED = 'not filed: the person said not now on the size card — nothing was copied and nothing runs; their line is in their history (↑ brings it back). Say so, and do not call delegate again this turn';
/** **A drop Briefy keeps in its own drops** (a phone's picture, a pasted one, `sent-pictures.ts`): a worker in the person's
 *  own repo reads files where they are, and the jail hides that folder, so it is said rather than lost. */
const IN_DROPS = 'not filed: the picture you sent is kept in Briefy’s own drops, which a worker in your own repo cannot read — send the line where no project lives, and Briefy makes a project with it';

/** What a filing in a project hands the copy-in: the project, the person's home, the card's asker, **whether Briefy made the
 *  repo** (`made`: a project of its own, or a folder whose safety net it set up), the call the card holds up, where a long
 *  copy says how far it is, and who hears that the copy-in went ahead: what follows is the copy's, not the turn's. */
type Taking = { readonly repo: string; readonly home: string; readonly asker: Asker; readonly made: boolean; readonly callId?: string; readonly progress?: (text: string) => void; readonly from?: string; readonly carded?: () => void; /** The copies kept: the commit that keeps them and each one's place, for `files.copied` (`delegated.ts`). */ readonly copied?: (commit: string, files: readonly Copy[]) => void };
/** One copy kept, as `files.copied` names it. */
export type Copy = { readonly at: string; readonly source: string; readonly bytes: number };
/** The files a line dropped, placed; and the words they were named in. */
type Planned = { readonly named: Named; readonly placed: readonly Placed[]; readonly words: readonly string[] };

/** Where a long copy says how far it is. */
const callOf = (o: Taking): { readonly callId?: string; readonly progress?: (text: string) => void } => ({ ...(o.callId === undefined ? {} : { callId: o.callId }), ...(o.progress === undefined ? {} : { progress: o.progress }) });

/** Said where the stop came after the copies were kept: they stay, and the work is not filed. */
const KEPT_STOPPED = 'tool call cancelled — the copies are kept in the project’s safety net (git), and nothing was started';

/** **Copied in and kept, with no card** (the owner, 2026-11-30), on every dial: then the words name the copies. **The copy
 *  hears the call's stop**: before its commit every copy is taken back; after it the copies stay and nothing starts. */
const copiedNow = async (o: Taking, p: Planned, stop: AbortSignal | undefined): Promise<Result<readonly string[], string>> => {
  const copied = await copiedInto(o.repo, p.placed, { ...callOf(o), ...(stop === undefined ? {} : { signal: stop }) });
  if (!copied.ok) return err(copied.error);
  const stopped = (): boolean => stop?.aborted === true;
  if (stopped()) {
    // Nothing is staged yet: the copies go from the disk, and the index — yours too — is left as it is.
    await Promise.all(copying(p.placed).map((c) => rm(join(o.repo, c.at), { force: true })));
    return err(COPY_STOPPED);
  }
  const kept = await committedIn(o.repo, p.placed);
  if (!kept.ok) return err(kept.error);
  if (copying(p.placed).length > 0) o.copied?.(kept.value, copying(p.placed).map((c) => ({ at: c.at, source: c.source, bytes: c.bytes })));
  return stopped() ? err(KEPT_STOPPED) : ok(p.words.map(inProject(p.named, p.placed)));
};

/** **Over 2 GB, or leaving the disk under 10 GB, asks once** — in the turn, so Esc is a no. True: go on and copy. */
const sizeYes = async (o: Taking, p: Planned): Promise<boolean> => {
  const asks = await sizeAsk(o.repo, p.placed);
  if (asks === null) return true;
  const stop = cancellationSignal();
  const answer = await o.asker.ask(asks, ROWS, { kind: 'question', id: copyCardId(o.repo), repo: o.repo, consequences: { [COPY_THEM]: 'copies them, keeps them in the project’s safety net (git) and starts the work', [NOT_NOW]: 'nothing is copied and nothing runs; your line stays in your history (↑)' }, ...(o.callId === undefined ? {} : { callId: o.callId }), ...(stop === undefined ? {} : { signal: stop }) });
  return answer === COPY_THEM;
};

/** What the person dropped, placed in the project; null where they dropped nothing from outside (or it could not be read
 *  at all, which leaves the words as written); the sentence where Briefy may not read a file, or will not copy it. */
const plannedFor = async (o: Taking, words: readonly string[]): Promise<Result<Planned | null, string>> => {
  const found = await tryCatch(() => droppedIn(words, { cwd: o.repo, home: o.home, local: true }));
  if (!found.ok) {
    log(`the files a line names could not be read: ${found.error.message}`);
    return ok(null);
  }
  const named = namedDrops(found.value);
  if (!named.ok) return named;
  if (named.value.length === 0) return ok(null);
  const placed = await tryCatch(async () => inHead(o.repo, await placedIn(o.repo, named.value)));
  return placed.ok ? ok({ named: named.value, placed: placed.value, words }) : err(`the files could not be copied in — ${unreadable(placed.error)}; nothing was copied`);
};

/** The files a line dropped, placed and copied in: the words back, each named by its place in the project. **In a repo
 *  Briefy did not make — your own — nothing is copied or committed** (the owner, 2026-11-30): the worker reads each file
 *  where it is, as a plain read past its checkout passes (`modes.ts`). */
const copiedIn = async (o: Taking, words: readonly string[]): Promise<Result<readonly string[], string>> => {
  const planned = await plannedFor(o, words);
  if (!planned.ok) return planned;
  const p = planned.value;
  if (p === null) return ok(words);
  if (!o.made) return p.named.some((n) => n.sources.some((at) => insidePath(at, join(paths.home, 'drops')))) ? err(IN_DROPS) : ok(words);
  if (keeping(p.placed).length === 0) return ok(words.map(inProject(p.named, p.placed)));
  const full = await roomFor(o.repo, p.placed);
  if (full !== null) return err(full);
  if (!(await sizeYes(o, p))) return err(NOT_COPIED);
  // The copy is the filing's once it goes ahead, not the turn's: what follows is too (`carded`).
  const stop = cancellationSignal();
  const done = await withoutCancellation(() => copiedNow(o, p, stop));
  if (done.ok) o.carded?.();
  return done;
};

/** **A line asking for work in a project, with the files the person dropped into it**: none — it goes on as it is; in your
 *  own repo, as written; else copied in with no card (one over 2 GB asks once). The words — the owner's line first, then
 *  the brief — come back with each named by its place in the project. */
export const takenInto = async (o: Taking, words: readonly string[]): Promise<Result<readonly string[], string>> => {
  // Nothing is dropped without an `@` in the line that was typed: a line of plain words copies nothing.
  if (!(words[0] ?? '').includes('@')) return ok(words);
  // **One copy-in per project at a time**: a second filing meanwhile — two delegate calls of one reply, another client —
  // waits for the first, and then finds the files it copied already there.
  return oneAtATime(copyCardId(o.repo), () => copiedIn(o, words));
};
