// **What a task makes lands in your project folder** (the owner, 2026-11-29: "people who are editing videos will not need
// github, they will want the videos on their device locally with well managed folder", then "cant we directly save it by
// default in a user system as per your research in a well managed folder"). A file a check kept sat only in Briefy's
// store, named by its fingerprint (`kept.ts`): the evidence, and nothing a person finds in Finder. So each version whose
// completion passed all its checks is saved at once into `Exports/Drafts/`, and the version taken — the merge — into
// `Exports/Final/`: drafts and finals apart by folder, "final" a folder and never a word in a name (the conventions
// research: MASV's "[Project]_[CutStage]_…_[Version###]", PremiumBeat's hyphenated words, Clipchamp's Exports folder).
//
// **Only ever added to.** The folder is fixed here, never named by a repository file or a worker; it must be a real folder,
// kept out of git by the repo's own ignore list before anything is written: the whole of it where git tracks nothing there,
// and where git tracks files of yours in it, each file Briefy writes by its own exact line, so your files stay yours to
// commit and a film of Briefy's is never committed — not by the merge card's `git add -A` either. A copy goes to a hidden
// temporary, is held to its fingerprint and size and flushed to the disk, and gets its name by a link, which never
// replaces anything — or, on a disk with no hard links, by a rename onto an empty file Briefy has just made under that
// name where none was: a name taken — yours, an earlier version, one git tracks — is the next version. Nothing here replaces, moves or
// deletes a file of yours; the only files it removes in `Exports` are its own: a name it made a moment before, where its
// time ran out or its rename failed, and a gone daemon's hidden temporaries. A save never breaks the completion or the
// merge it follows: what failed is said, and the file stays in Briefy's store. What a task made is read and said by
// `core/made.ts` alone.
import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { EventBus, KeptFile } from '../core/events.js';
import { CARRIED_UNCHECKED, carriedSave, checkedAt, CHECKS_RED, isSaved, keptAny, keptOf, keptOnce, landedDraft, madeTail, namesMade, NO_CHECKED_COMMIT, NOT_CHECKED, NOT_CHECKED_ALONE, type Saved } from '../core/made.js';
import { fixIdsOf } from '../core/fixes.js';
import { git } from '../core/git-output.js';
import { madeOf } from './made-of.js';
import { paths, writeWhole } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { inSeries } from '../core/series.js';
import { oneAtATime } from '../core/serialize.js';
import { localDate } from '../core/time.js';
import { taskRows, type Store } from '../memory/store.js';
import { excludeOwnFiles } from '../workers/own-files.js';
import { leftOver, namesIn } from './copied-in.js';
import { trackedInExports } from './exports-guard.js';
import { placeOf } from './kept.js';
import { codeOf } from './preview.js';
import { familyOf, nameOf, projectOf, stemsOf, type Stem } from './exports-names.js';
import type { Verification } from './verify.js';

/** The folder, at the top of the project you opened Briefy in, and its two rooms. */
const EXPORTS = 'Exports';
type As = 'draft' | 'final';
const ROOM: Readonly<Record<As, string>> = { draft: 'Drafts', final: 'Final' };
const OTHER: Readonly<Record<As, As>> = { draft: 'final', final: 'draft' };
/** A saved file is the person's to open like any file they made; the store's copy is the owner's alone (`kept.ts`). */
const SHARED = 0o644;
/** Names tried past the newest version before a save gives up: each taken meanwhile is one more. */
const TRIES = 100;
const KB = 1024;
/** How much of a file is read and fingerprinted at a time. */
const READ_BYTES = KB * KB;
/** **A save gives up rather than hold its lock for ever** — a stuck disk, a network share gone — so no later save of the
 *  repo waits on it: a minute, and a second more for each 10 MB, for a disk slower than an old USB stick has stopped
 *  answering (a guess, not a measurement). Past it the save says so, and a copy that lands later is named and removed
 *  again at once, never left under a version's name. */
const SAVE_MS = 60_000;
const BYTES_PER_MS = 10_000;
const LATE = 'the disk did not answer in time';
const deadlineOf = (bytes: number): number => SAVE_MS + bytes / BYTES_PER_MS;
/** How many saves of a task a take reads to find the version that landed. */
const SAVES_READ = 100;
/** Where a disk with no hard links says so (exFAT under bun says ENOTSUP, the second review of PR #513): the name is
 *  then taken by an empty file of Briefy's own, and the temporary renamed onto it. */
const NO_LINKS: ReadonlySet<string> = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
/** Why a write failed, in words that name no path: an error's own message names this machine's. */
const WHY: Readonly<Record<string, string>> = { ENOSPC: 'the disk is full', EDQUOT: 'the disk quota is used up', EACCES: 'Briefy may not write there', EPERM: 'Briefy may not write there', EROFS: 'the disk is read-only' };

type SavedFile = Saved['files'][number];
/** The calls a save writes with: the real ones, or a test's, which can stop at any one of them. */
type Calls = {
  /** Each of `names` on the repo's own ignore list (`own-files.ts`), `/Exports/` or one file's exact path: whether all
   *  are there now. */
  readonly exclude: (repo: string, names: readonly string[]) => Promise<boolean>;
  /** One exact line taken off the repo's own ignore list again: a name no file was made under. */
  readonly unexclude: (repo: string, line: string) => Promise<void>;
  readonly copy: (from: string, to: string) => Promise<void>;
  readonly chmod: (file: string) => Promise<void>;
  readonly link: (from: string, to: string) => Promise<void>;
  /** An empty file made at `file` only where nothing is there, never through a link. */
  readonly reserve: (file: string) => Promise<void>;
  readonly rename: (from: string, to: string) => Promise<void>;
  readonly remove: (file: string) => Promise<void>;
};
const CALLS: Calls = {
  exclude: (repo, names) => excludeOwnFiles(repo, names),
  unexclude: async (repo, line) => {
    const where = await git(repo, ['rev-parse', '--git-path', 'info/exclude']), file = resolve(repo, where.ok ? where.value.trim() : '.git/info/exclude');
    await writeWhole(file, (await readFile(file, 'utf8')).split('\n').filter((one) => one !== line).join('\n'));
  },
  // EXCL: never onto a file that is there. FICLONE: the disk shares the bytes where it can, and copies them where not —
  // the copy is fingerprinted either way, so nothing rests on which (`native-runtime.ts` makes the same call).
  copy: (from, to) => copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE),
  chmod: (file) => chmod(file, SHARED),
  link: (from, to) => link(from, to),
  reserve: async (file) => {
    const made = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, SHARED);
    await made.close();
  },
  rename: (from, to) => rename(from, to),
  remove: (file) => rm(file, { force: true }),
};
/** Where kept files are, the clock a save's day is read off and the process its temporaries are named for — Briefy's own,
 *  or a test's — and the calls it writes with. */
type Saving = { readonly store?: string; readonly now?: () => number; readonly pid?: number; readonly calls?: Partial<Calls>; /** The most a save of these many bytes may take, in ms. */ readonly deadline?: (bytes: number) => number };
type Take = { readonly as: As; readonly store: string; readonly folder: string; readonly other: string; readonly day: string; readonly pid: number; readonly calls: Calls; /** The save's time is up: nothing more is named. */ readonly late: () => boolean; readonly mine: Mine | null };
/** **A folder git tracks files of yours in**: its project's top, and every path git tracks there in lower case. Each name
 *  Briefy gives a file there is kept out of git first, by its own line; a name git tracks is never one Briefy takes. */
type Mine = { readonly root: string; readonly tracked: ReadonlySet<string> };
type Deps = { readonly store: Pick<Store, 'events'>; readonly bus: EventBus };
type Said = { readonly folder: string; readonly files: readonly SavedFile[] };

const refusedBy = (error: Error): string => WHY[codeOf(error)] ?? `the disk refused it (${codeOf(error) === '' ? 'no reason given' : codeOf(error)})`;
/** A file as Briefy kept it, an earlier save's own fields left behind: a draft found already there is no final already there. */
const keptFileOf = (f: KeptFile): KeptFile => ({ path: f.path, sha256: f.sha256, bytes: f.bytes, ...(f.facts === undefined ? {} : { facts: f.facts }), ...(f.at === undefined ? {} : { at: f.at }), ...(f.sheet === undefined ? {} : { sheet: f.sheet }) });
const asFile = (file: KeptFile, as: As, done: { readonly saved: string | null; readonly why?: string; readonly already?: boolean; readonly gone?: boolean }): SavedFile =>
  ({ ...keptFileOf(file), as, saved: done.saved, why: done.why ?? '', ...(done.already === true ? { already: true } : {}), ...(done.gone === true ? { gone: true } : {}) });

/** A file's SHA-256 and size, read once, never through a link — and, `sync`, flushed to the disk before it is named. */
const fingerprintOf = async (file: string, o: { readonly sync?: boolean } = {}): Promise<{ readonly sha256: string; readonly bytes: number }> => {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const sum = createHash('sha256'), piece = Buffer.allocUnsafe(READ_BYTES);
    let bytes = 0;
    for (;;) {
      const { bytesRead } = await handle.read(piece, 0, READ_BYTES, null);
      if (bytesRead === 0) break;
      sum.update(piece.subarray(0, bytesRead));
      bytes += bytesRead;
    }
    if (o.sync === true) await handle.sync();
    return { sha256: sum.digest('hex'), bytes };
  } finally {
    await handle.close();
  }
};
/** The member of a family that is a plain file holding these very bytes — the same size, then the same fingerprint. */
const holder = async (folder: string, family: readonly { readonly name: string }[], file: KeptFile): Promise<string | null> => {
  for (const one of family) {
    const at = join(folder, one.name), seen = await tryCatch(() => lstat(at));
    if (!seen.ok || !seen.value.isFile() || seen.value.size !== file.bytes) continue;
    const print = await tryCatch(() => fingerprintOf(at));
    if (print.ok && print.value.sha256 === file.sha256) return one.name;
  }
  return null;
};

/** Why a folder as it stands takes nothing — a link, a file — or null where it is a real folder or not there yet. A merge
 *  can bring in a link a worker committed, so this is asked after the merge. */
const unfit = (there: Result<Stats, Error>, said: string): string | null => {
  if (!there.ok) return codeOf(there.error) === 'ENOENT' ? null : `${said} could not be read: ${refusedBy(there.error)}`;
  if (there.value.isSymbolicLink()) return `${said} is a link, so Briefy wrote nothing there`;
  return there.value.isDirectory() ? null : `${said} is a file, not a folder, so Briefy wrote nothing there`;
};
/** A folder made where it is not there — a draft and a final may make Exports at once — and then a real folder. */
const madeDir = async (dir: string, said: string): Promise<string | null> => {
  const made = await tryCatch(() => mkdir(dir));
  if (!made.ok && codeOf(made.error) !== 'EEXIST') return `${said} could not be made: ${refusedBy(made.error)}`;
  return unfit(await tryCatch(() => lstat(dir)), said);
};
type Ready = { readonly folder: string; readonly other: string; readonly project: string; readonly name: string; readonly mine: Mine | null };
/** git's wildcards in an ignore line, escaped: a file's line names that file alone. */
const WILDCARD = /[*?[\]\\]/gu;
/** **The room, made ready**: real folders of the project, kept out of git before anything is written — the whole of
 *  Exports where git tracks nothing in it; where it tracks files of yours, only the room's hidden temporaries now, and
 *  each file by its own line as it is named (`keptOut`) — or why nothing is. */
const roomFor = async (repo: string, as: As, calls: Calls): Promise<Result<Ready, string>> => {
  const root = await tryCatch(() => realpath(repo));
  if (!root.ok) return err(`the project folder could not be read: ${refusedBy(root.error)}`);
  const exports = join(root.value, EXPORTS), folder = join(exports, ROOM[as]), said = `${EXPORTS}/${ROOM[as]}`;
  const tracked = await trackedInExports(root.value);
  if (!tracked.ok) return err(`git could not say whether it tracks ${EXPORTS}, so Briefy wrote nothing there`);
  const why = unfit(await tryCatch(() => lstat(exports)), EXPORTS) ?? unfit(await tryCatch(() => lstat(folder)), said);
  if (why !== null) return err(why);
  const mine = tracked.value.length === 0 ? null : { root: root.value, tracked: new Set(tracked.value.map((path) => path.toLowerCase())) };
  const excluded = await tryCatch(() => calls.exclude(root.value, mine === null ? [`${EXPORTS}/`] : [`${said}/.briefy-*.part`]));
  if (!excluded.ok || !excluded.value) return err(`Briefy could not keep ${EXPORTS} out of git, so it wrote nothing there`);
  const made = (await madeDir(exports, EXPORTS)) ?? (await madeDir(folder, said));
  return made === null ? ok({ folder, other: join(exports, ROOM[OTHER[as]]), project: projectOf(root.value), name: basename(root.value), mine }) : err(made);
};
/** **A name kept out of git before it is given** (a folder git tracks files of yours in): `taken` where git tracks that
 *  path or something is there — never a line that would hide a file of yours from git — else its line, now on the ignore
 *  list ('' where none is needed: the whole of Exports is kept out), or null where it could not be written. Asked before
 *  the name is made, so no `git add -A` between the two ever sees Briefy's file. */
const keptOut = async (t: Take, to: string): Promise<{ readonly line: string } | 'taken' | null> => {
  const { mine } = t;
  if (mine === null) return { line: '' };
  const path = relative(mine.root, to).split(sep).join('/');
  if (mine.tracked.has(path.toLowerCase()) || (await tryCatch(() => lstat(to))).ok) return 'taken';
  const name = path.replace(WILDCARD, '\\$&'), kept = await tryCatch(() => t.calls.exclude(mine.root, [name]));
  return kept.ok && kept.value ? { line: `/${name}` } : null;
};
/** **A line given back where no file was made under it** (the read of PR #563): left, it would hide a file the person later
 *  saves under that name from git — never committed, and refused by the merge guard. A daemon stopped between the two
 *  leaves it; the hidden temporaries' one line stays, as it names only Briefy's own. */
const letGo = async (t: Take, { line }: { readonly line: string }): Promise<void> => { const { mine } = t; if (line !== '' && mine !== null) await tryCatch(() => t.calls.unexclude(mine.root, line)); };
/** Each of this save's room's hidden temporaries whose daemon is gone (`copied-in.ts leftOver`, a copy cut short by a stop),
 *  removed: a living one's, this daemon's among them, is another save's and stays. Never a file under a version's name, not
 *  even an empty one a stop left before its rename (`madeName`): nothing tells Briefy's from yours (the review of round
 *  2), so it stays and counts as a used version. */
const swept = async (folder: string, calls: Calls): Promise<void> => {
  for (const name of await namesIn(folder)) if (await leftOver(join(folder, name))) await tryCatch(() => calls.remove(join(folder, name)));
};

/** The store's copy of a kept file, where it lies inside the store as a plain file (`kept-shown.ts folderIn`'s rule). */
const sourceOf = async (store: string, file: KeptFile): Promise<Result<string, string>> => {
  const from = resolve(store, file.at ?? placeOf(file).at);
  if (!from.startsWith(`${resolve(store)}${sep}`)) return err(`Briefy’s record of ${file.path} names a place outside its store, so nothing was copied`);
  const seen = await tryCatch(() => lstat(from));
  if (!seen.ok) return err(`Briefy’s copy of ${file.path} is gone from its store`);
  return seen.value.isFile() ? ok(from) : err(`Briefy’s copy of ${file.path} is not a plain file in its store, so nothing was copied`);
};
/** A name made under `to` for the temporary: a link, which never replaces a file (macOS link(2): "[EEXIST] The link named
 *  by path2 already exists"). On a disk with no hard links the name is taken first by an empty file made only where none
 *  is (O_EXCL fails on a name that is there), and the temporary — whole, held to its fingerprint, flushed — is renamed
 *  onto that file of Briefy's own: a stop never leaves part of a film under a name (the second review of PR #513: an
 *  exclusive copy did, for as long as it ran, and copied the film twice). */
const madeName = async (t: Take, temp: string, to: string): Promise<Result<void, Error>> => {
  const linked = await tryCatch(() => t.calls.link(temp, to));
  if (linked.ok || !NO_LINKS.has(codeOf(linked.error))) return linked;
  const held = await tryCatch(() => t.calls.reserve(to));
  if (!held.ok) return held;
  const moved = await tryCatch(() => t.calls.rename(temp, to));
  if (!moved.ok) await dropHolder(t, to);
  return moved;
};
/** The empty file a rename failed onto, removed — only while it is a plain file that still holds nothing. */
const dropHolder = async (t: Take, at: string): Promise<void> => {
  const seen = await tryCatch(() => lstat(at));
  if (seen.ok && seen.value.isFile() && seen.value.size === 0) await tryCatch(() => t.calls.remove(at));
};
/** The temporary given the first free name of `names`, then removed. A name made after the save's time ran out is
 *  Briefy's own new file, made a moment ago, and is removed again: the record already says it was not saved. */
const named = async (t: Take, temp: string, o: { readonly names: readonly string[]; readonly file: KeptFile }): Promise<Result<string, string>> => {
  for (const name of o.names) {
    const to = join(t.folder, name), out = await keptOut(t, to);
    if (out === 'taken') continue;
    if (out === null) return err(`Briefy could not keep ${name} out of git, so it wrote nothing there`);
    const made = await madeName(t, temp, to);
    if (!made.ok) await letGo(t, out);
    if (!made.ok) { if (codeOf(made.error) === 'EEXIST') continue; return err(refusedBy(made.error)); }
    await tryCatch(() => t.calls.remove(temp));
    if (!t.late()) return ok(name);
    await tryCatch(() => t.calls.remove(to));
    await letGo(t, out);
    return err(LATE);
  }
  return err(`every name for it in ${EXPORTS} was taken`);
};
/** Why a copy into the room failed, and whether Briefy's own copy is gone or spoilt — what a final may then take the
 *  draft's bytes for. The copy it came from can go between its look and its copy (the store's clean-up, PR #514). */
const copyFailed = async (o: { readonly from: string; readonly file: KeptFile }, made: Result<boolean, Error>): Promise<{ readonly why: string; readonly gone: boolean }> => {
  if (made.ok) return { why: `Briefy’s copy of ${o.file.path} no longer matches its fingerprint, so it was not saved`, gone: true };
  const vanished = codeOf(made.error) === 'ENOENT' && !(await tryCatch(() => lstat(o.from))).ok;
  return vanished ? { why: `Briefy’s copy of ${o.file.path} is gone from its store`, gone: true } : { why: refusedBy(made.error), gone: false };
};
/** One file copied in: to a hidden temporary of this save's own, held to its fingerprint and size and flushed, opened to
 *  you where the disk keeps modes, and named. A copy that fails or does not match leaves no temporary behind. */
const copiedIn = async (t: Take, o: { readonly from: string; readonly file: KeptFile; readonly names: readonly string[] }): Promise<Result<string, { readonly why: string; readonly gone: boolean }>> => {
  const temp = join(t.folder, `.briefy-${String(t.pid)}-${randomUUID()}.part`);
  const made = await tryCatch(async () => {
    await t.calls.copy(o.from, temp);
    const print = await fingerprintOf(temp, { sync: true });
    return print.sha256 === o.file.sha256 && print.bytes === o.file.bytes;
  });
  // A disk that keeps no modes (FAT, exFAT) refuses the mode with EPERM: the file is as good without it.
  if (made.ok && made.value) await tryCatch(() => t.calls.chmod(temp));
  const name = t.late() ? err({ why: LATE, gone: false }) : made.ok && made.value ? await named(t, temp, o).then((n) => (n.ok ? n : err({ why: n.error, gone: false }))) : err(await copyFailed(o, made));
  if (name.ok) return ok(name.value);
  await tryCatch(() => t.calls.remove(temp));
  return name;
};
/** A copy into the room — and, where Briefy's copy went or spoilt under it, the draft's very bytes instead. */
const copiedFrom = async (t: Take, o: { readonly from: string; readonly file: KeptFile; readonly names: readonly string[]; readonly draft: string | null }): Promise<Result<string, { readonly why: string; readonly gone: boolean }>> => {
  const first = await copiedIn(t, o);
  return !first.ok && first.error.gone && o.draft !== null && o.draft !== o.from ? copiedIn(t, { ...o, from: o.draft }) : first;
};
/** The names a file may take, in turn: its draft's, for a final; then each version past the highest of both rooms. */
const namesFor = (t: Take, s: Stem, o: { readonly draft: string | null; readonly next: number }): readonly string[] =>
  [...(o.draft === null ? [] : [o.draft]), ...Array.from({ length: TRIES }, (_, i) => nameOf(s, t.day, o.next + i))];
/** **One kept file, saved**: the same bytes already in the room are said, never written again; a final takes its draft's
 *  name, and its draft's bytes where Briefy's own copy is gone (the store keeps a file 30 days after its task ends). */
const savedOne = async (t: Take, file: KeptFile, s: Stem): Promise<SavedFile> => {
  const here = familyOf(await namesIn(t.folder), s), there = familyOf(await namesIn(t.other), s), room = `${EXPORTS}/${ROOM[t.as]}`;
  const held = await holder(t.folder, here, file);
  if (held !== null) return asFile(file, t.as, { saved: `${room}/${held}`, already: true });
  const draft = t.as === 'final' ? await holder(t.other, there, file) : null;
  const store = await sourceOf(t.store, file);
  const from = store.ok || draft === null ? store : ok(join(t.other, draft));
  if (!from.ok) return asFile(file, t.as, { saved: null, why: from.error, gone: true });
  const next = Math.max(0, ...here.map((v) => v.version), ...there.map((v) => v.version)) + 1;
  const saved = await copiedFrom(t, { from: from.value, file, names: namesFor(t, s, { draft, next }), draft: draft === null ? null : join(t.other, draft) });
  return saved.ok ? asFile(file, t.as, { saved: `${room}/${saved.value}` }) : asFile(file, t.as, { saved: null, why: saved.error.why, gone: saved.error.gone || !store.ok });
};
/** `work`, given until `ms` pass: `late` is told the moment the time is up, before anything else of the save runs. */
const within = async (work: Promise<void>, ms: number, late: () => void): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const up = new Promise<void>((resolve) => { timer = setTimeout(() => { late(); resolve(); }, ms); });
  try {
    await Promise.race([work.catch(() => undefined), up]);
  } finally {
    clearTimeout(timer);
  }
};
const keyOf = (f: KeptFile): string => `${f.path}\0${f.sha256}`;
/** Every file of one save into a room, one after another, within the save's time; a file its time ran out on says so. */
const savedAll = async (repo: string, files: readonly KeptFile[], o: Saving & { readonly as: As }): Promise<Said> => {
  const done = new Map<string, SavedFile>();
  let folder = '', over = false;
  const work = async (): Promise<void> => {
    const calls = { ...CALLS, ...o.calls }, ready = await roomFor(repo, o.as, calls);
    if (!ready.ok) {
      for (const f of files) done.set(keyOf(f), asFile(f, o.as, { saved: null, why: ready.error }));
      return;
    }
    folder = ready.value.name;
    await swept(ready.value.folder, calls);
    const take: Take = { as: o.as, store: o.store ?? paths.artifacts, folder: ready.value.folder, other: ready.value.other, day: localDate(o.now?.() ?? Date.now()), pid: o.pid ?? process.pid, calls, late: () => over, mine: ready.value.mine };
    await inSeries(stemsOf(ready.value.project, files), async ({ file, stem }) => { if (!over) done.set(keyOf(file), await savedOne(take, file, stem)); });
  };
  await within(work(), (o.deadline ?? deadlineOf)(files.reduce((n, f) => n + f.bytes, 0)), () => { over = true; });
  return { folder, files: files.map((f) => done.get(keyOf(f)) ?? asFile(f, o.as, { saved: null, why: LATE })) };
};
/** Each file a save did not write, said `gone` where Briefy's own copy is not in its store either — its record then
 *  promises no copy the store's clean-up let go (the read of PR #514's fix round: a take a month on did). */
const goneMarked = async (store: string, files: readonly SavedFile[]): Promise<SavedFile[]> =>
  Promise.all(files.map(async (f) => (f.saved !== null || f.gone === true || (await sourceOf(store, f)).ok ? f : { ...f, gone: true as const })));
/** The record said: one `task.saved`, whose paths are from the project folder only. A store that cannot keep it loses
 *  the record, never the save. */
const said = (d: Deps, e: { readonly taskId: string; readonly head: string; readonly passed: boolean } & Said): void => {
  attempt(() => d.bus.emit({ type: 'task.saved', ...e, files: [...e.files] }));
};

/** **A draft of what a completion kept**, saved at once into `Exports/Drafts` (`completion-run.ts`, `room-done.ts`) — one
 *  save of a repo at a time, never inside the merge's lock, never from the progress watch or the merge gate's runs. A
 *  completion accepted over a red check saves nothing, and its record says why. Where none of the project's checks
 *  vouched (`ungated`), what a passing check of the task's own kept (`own`, `verify.ts Verification`) is saved all the
 *  same: that check built it and Briefy measured it, so a 30-second Short whose project render did not apply reaches
 *  Drafts — it is only full-auto that will not take such work; a project check that did not run kept nothing. Each file
 *  is saved once by its path and bytes (`core/made.ts keptOnce`): one both kept was saved twice, and its second save,
 *  finding the first's copy, said the new film was one already in the folder. */
export const saveDraft = (d: Deps, repo: string, at: { readonly taskId: string; readonly head: string; readonly v: Pick<Verification, 'passed' | 'ungated' | 'checks' | 'own'> }, o: Saving = {}): Promise<void> => {
  const kept = keptOnce(at.v);
  const passed = at.v.passed && [...at.v.checks, ...(at.v.own ?? [])].every((c) => c.ok);
  return kept.length === 0 ? Promise.resolve() : oneAtATime(`${repo}\0exports`, async () => {
    const record = passed ? await savedAll(repo, kept, { ...o, as: 'draft' }) : { folder: '', files: kept.map((f) => asFile(f, 'draft', { saved: null, why: CHECKS_RED })) };
    said(d, { taskId: at.taskId, head: at.head, passed, ...record, files: await goneMarked(o.store ?? paths.artifacts, record.files) });
  });
};

/** The record of a take whose landed version no completion checked: the newest draft's files, kept as nothing. */
const notChecked = (saves: readonly Saved[]): Said => {
  const files = saves.findLast((e) => e.files.some((f) => f.as === 'draft'))?.files ?? [];
  const drafted = saves.some((e) => e.files.some((f) => f.as === 'draft' && f.saved !== null));
  return { folder: saves.at(-1)?.folder ?? '', files: files.map((f) => asFile(f, 'final', { saved: null, why: drafted ? NOT_CHECKED : NOT_CHECKED_ALONE })) };
};
/** The take's record where drafts were saved: the landed version kept as final, or why nothing is. */
const landedRecord = async (repo: string, saves: readonly Saved[], o: Saving & { readonly tip: string; readonly taskId: string }): Promise<Said & { readonly passed: boolean }> => {
  const landed = landedDraft(saves, o.tip);
  // Nothing checked the tip: what is said not kept is the task's own version — its own drafts and what was carried onto
  // it — never a fix's that stayed off its branch (the review of round 2).
  if (landed === undefined) return { passed: false, ...notChecked(saves.filter((e) => e.taskId === o.taskId).toSorted((a, b) => a.seq - b.seq)) };
  return landed.passed ? { passed: true, ...(await savedAll(repo, landed.files, { ...o, as: 'final' })) } : { passed: false, folder: landed.folder, files: landed.files.map((f) => asFile(f, 'final', { saved: null, why: CHECKS_RED })) };
};
/** The take's record where no draft was saved — a task finished before drafts: what the completion that checked the tip
 *  kept, the task's own or a fix's (`made.ts checkedAt`), kept as final from Briefy's own copy, or why not; where no
 *  completion checked the tip — or none says which commit it checked — nothing kept, and said so; null where the task
 *  made nothing. */
const beforeDrafts = async (d: { readonly store: Pick<Store, 'events' | 'tasks'> }, repo: string, ids: readonly string[], o: Saving & { readonly tip: string }): Promise<(Said & { readonly passed: boolean }) | null> => {
  const checked = checkedAt(ids.flatMap((id) => {
    const read = d.store.events(id, SAVES_READ, ['task.done', 'task.verified']);
    return read.ok ? read.value : [];
  }), o.tip);
  const own = keptOf(madeOf(d.store, ids[0] ?? ''));
  if (typeof checked === 'string') return own.length === 0 ? null : { passed: false, folder: '', files: own.map((f) => asFile(f, 'final', { saved: null, why: checked === 'none' ? NOT_CHECKED_ALONE : NO_CHECKED_COMMIT })) };
  if (checked.passed) return checked.files.length === 0 ? null : { passed: true, ...(await savedAll(repo, checked.files, { ...o, as: 'final' })) };
  const red = checked.files.length === 0 ? own : checked.files;
  return red.length === 0 ? null : { passed: false, folder: '', files: red.map((f) => asFile(f, 'final', { saved: null, why: CHECKS_RED })) };
};
/** A task's saves and those of `ids` with it, as the store holds them now. */
const savesOf = (store: Pick<Store, 'events'>, ids: readonly string[]): readonly Saved[] => ids.flatMap((id) => {
  const read = store.events(id, SAVES_READ, ['task.saved']);
  return (read.ok ? read.value : []).filter(isSaved);
});
/** **The version taken, kept as final** in `Exports/Final` — right after the merged row, inside the merge's lock
 *  (`results.ts mergedSaid`). It is the version whose completion checked the tip that landed: the task's own, or a fix's
 *  (`made.ts landedDraft`) — `with` names a work's fix that is no review's, a conflict's (`land-fix.ts carried`); a
 *  landing no completion checked keeps nothing as final, and says so. A task finished before drafts were saved has none:
 *  its final comes from Briefy's own copy of what its checks kept, and says so. Every take of a task that made a file says
 *  where its final went, or why not (`made.ts madeTail`); '' only where it made none. A goal keeps nothing yet. The saves
 *  are read inside the lock, after every save of the repo queued before this one has said its record. */
export const saveFinal = async (d: { readonly store: Pick<Store, 'events' | 'tasks'>; readonly bus: EventBus }, repo: string, row: { readonly id: string; readonly kind: 'task' | 'goal' }, o: Saving & { readonly tip: string; readonly with?: readonly string[] }): Promise<string> => {
  if (row.kind !== 'task') return '';
  const ids = [row.id, ...fixIdsOf(taskRows(d.store), row.id), ...(o.with ?? [])];
  // Work that made no file — most code — has nothing to keep, and never waits on another task's copy for the lock (the
  // second review of PR #513). A file's own save has said its record by now: a completion's draft before its done.
  const made = ids.some((id) => {
    const read = d.store.events(id, SAVES_READ, ['task.saved', 'task.verified']);
    return read.ok && read.value.some((e) => namesMade(e));
  });
  if (!made) return '';
  // One save of a repo's Exports at a time, a draft's or a final's: two never count the same next version.
  return oneAtATime(`${repo}\0exports`, async () => {
    const saves = savesOf(d.store, ids);
    // The road is the task's own: a fix's draft counts only where its commit is the one that landed (the read of round 3:
    // an uncarried fix's draft sent a task finished before drafts down the drafts road, to an empty record).
    const noDraft = !keptAny(saves.filter((e) => e.taskId === row.id)) && landedDraft(saves, o.tip) === undefined;
    const record = noDraft ? await beforeDrafts(d, repo, ids, o) : await landedRecord(repo, saves, { ...o, taskId: row.id });
    if (record === null || record.files.length === 0) return '';
    const e = { taskId: row.id, head: o.tip, ...record, files: await goneMarked(o.store ?? paths.artifacts, record.files) };
    said(d, e);
    return madeTail(e, { noDraft });
  });
};

/** **A fix carried onto the task it fixes is that task's version now** (`round-check.ts takeFix`): the fix's draft of the
 *  very commit carried is written on the task, already in your folder, so every surface reading the task's record
 *  (`core/made.ts madeBy`) says the version its branch holds — and never a fix's that stayed off it (the second review of
 *  PR #513). Written the moment the branch moves, never behind another save (the review of round 2): it copies nothing,
 *  and the fix's own draft said its record before its done, which its re-check waits for. Where no completion of the
 *  fix checked that commit, its newest draft is written saved nowhere, and why — under no commit, so a take of that
 *  commit says it was not checked, never that its checks failed. */
export const carriedDraft = (d: Deps, at: { readonly taskId: string; readonly fixId: string; readonly head: string }): void => {
  const carried = carriedSave(savesOf(d.store, [at.fixId]), at.head);
  if (carried === undefined) return;
  const { save, checked } = carried;
  const files = checked ? save.files.map((f) => (f.saved === null ? f : { ...f, already: true as const })) : save.files.map((f) => asFile(f, 'draft', { saved: null, why: CARRIED_UNCHECKED }));
  said(d, { taskId: at.taskId, head: checked ? at.head : '', passed: checked && save.passed, folder: save.folder, files });
};
