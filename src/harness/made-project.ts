// The project Briefy makes for work asked for where no project lives, with no card, on every dial. Briefy makes the folder,
// copies the files in, gives a line typed at this machine the settings of the folder it was typed in and sets up the safety
// net; the filing that asked files the line there in the same call (`delegated.ts`). Only drops over 2 GB, or
// ones that would leave the disk too little room, ask once. Out of `offer-init.ts`, which births what it makes (`born`).
import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { cancellationSignal, withoutCancellation } from '../core/abort.js';
import { hashOf } from '../core/prefix.js';
import { FILES_FOLDER, finderWords, projectFor } from '../core/project-place.js';
import { refusedPlace, startsProject } from '../core/refuse-init.js';
import { err, ok, tryCatch, valuesOf, type Result } from '../core/result.js';
import { repoKey } from '../core/same-path.js';
import { plainly } from '../core/sentences.js';
import type { Store } from '../memory/store.js';
import { copiedInto, emptied } from './copied-in.js';
import { droppedIn, type Named } from './dropped.js';
import { lineUndone } from '../memory/line-log.js';
import type { Inspection } from './inspect.js';
import type { Asked, Birth, OfferDeps, Raised } from './offer-init.js';
import { freeFolder, freeName, inProject, namedDrops, placedIn, roomFor, secretLine, sizeAsk, sizeOf, whatOf, withMore, type Placed } from './project-files.js';

/** The size card's yes, and its no. */
const COPY = 'copy them';
export const NOT_NOW = 'not now';
/** What the model and the `+` door hear when the size card was answered no, or stopped: nothing was made. */
const NOT_COPIED_BIG = 'nothing was copied and no project was made — the line is in the person’s history (↑ brings it back). Say so; do not call delegate again this turn';
/** What is said once a made project whose first commit failed for good is taken back (`givenBack`). */
const GIVEN_BACK = 'nothing was kept: Briefy took back the folder it made and all it put there, and your originals stay where they are';
/** Said of a project made for a line the user did not type at this machine. */
const ON_DEFAULTS = 'It starts on the default dial and models, as the line was not typed at this machine. ';
/** How many of the latest births are read for the projects Briefy made (`madeFolders`). */
const BIRTHS_READ = 200;

/** Why nobody was asked, for the one line the transcript gets: the dial, a rule of the user's, or the dial arriving
 *  under an open card (`ask.ts UNASKED`). The reference CLI's rule is that the mode decides who is asked, and a
 *  line that does not say the mode decided reads as a repo made behind the user's back. */
export const unaskedBy = (by: 'dial' | 'moved' | 'line'): string => {
  if (by === 'line') return 'it is Briefy’s own setup for your line';
  return by === 'moved' ? 'you moved to full-auto' : 'the dial is at full-auto';
};

/** The front's call a card holds up, where a call filed the line, and the folder whose chat that is. */
export const callOf = (by: Asked): Asked => ({ ...(by.callId === undefined ? {} : { callId: by.callId }), ...(by.turnId === undefined ? {} : { turnId: by.turnId }), ...(by.here === true ? { here: true } : {}), ...(by.raisedIn === undefined ? {} : { raisedIn: by.raisedIn }) });
/** An outcome known now: no card went up, and it is already settled. */
export const settledNow = (r: Result<string, string>): Result<Raised, string> => (r.ok ? ok({ asked: false, settled: Promise.resolve(r) }) : r);

/** The folders Briefy set up and the lines taken back, as the log has them, oldest first. */
const birthsOf = (store: Pick<Store, 'recent'>) => valuesOf(store.recent(['repo.initialised'], BIRTHS_READ)).filter((e) => e.type === 'repo.initialised');
const linesUndone = (store: Pick<Store, 'recent'>) => valuesOf(store.recent(['line.undone'], BIRTHS_READ)).filter((e) => e.type === 'line.undone');
/** The newest of these folders that is still there. */
const newestThere = async (births: ReturnType<typeof birthsOf>): Promise<string | null> => {
  for (const { folder } of births.toReversed()) if ((await tryCatch(() => stat(folder))).ok) return folder;
  return null;
};

/** **The project a line made already, by the line's key** (cards2-4): every call of one line files in one project, the
 *  calls of a later round too, long after the first one's answer. Never one taken back — the line undone (`line.undone`),
 *  or its folder gone, given back after a stop (`delegated.ts filedThere`): the call makes a project anew. */
export const lineMade = async (store: Pick<Store, 'recent'>, line: string): Promise<Result<string | null, string>> => {
  const undone = lineUndone(store, line);
  if (!undone.ok || undone.value) return undone.ok ? ok(null) : undone;
  // Read by the line's key, however old the birth: only births are walked for it, never the whole log.
  const births = store.recent(['repo.initialised'], Number.MAX_SAFE_INTEGER, undefined, { line });
  if (!births.ok) return err(births.error.message);
  return ok(await newestThere(births.value.filter((e) => e.type === 'repo.initialised').filter((e) => e.made?.key === line)));
};

/** **Whether Briefy made this repo**: a project of its own, or a folder whose safety net it set up — a birth Briefy ran
 *  itself in its history. Any other repo is the person's: what they drop is read where it is. */
export const briefyMade = (store: Pick<Store, 'recent'>, repo: string): boolean =>
  birthsOf(store).some((e) => e.how === 'card' && e.folder === repo);

/** The names `madeNamed` knows. */
export const madeNames = (store: Pick<Store, 'recent'>): readonly string[] =>
  [...new Set(birthsOf(store).filter((e) => e.made !== undefined).map((e) => basename(e.folder)))];

/** **A project Briefy made, by its name** (the delegate's `project`, piece 5 of the cards step): the newest one of that
 *  name whose folder is still there, any case. Null for a name Briefy never gave a project. */
export const madeNamed = async (store: Pick<Store, 'recent'>, name: string): Promise<string | null> => {
  const wanted = name.trim().toLowerCase();
  return newestThere(birthsOf(store).filter((e) => e.made !== undefined && basename(e.folder).toLowerCase() === wanted));
};

/** **A folder whose safety net a line undo took back** (cards2-10): its next birth asks, as the person said no to one. */
export const netUndone = (store: Pick<Store, 'recent'>, folder: string): boolean =>
  linesUndone(store).some((e) => e.folder === folder);

/** The project the words ask for: the folder they were typed in, where it goes and what it is called, its files' places. */
type Wanted = { readonly cwd: string; readonly root: string; readonly name: string; readonly named: Named; readonly placed: readonly Placed[]; readonly by: Asked };
/** The folder just made, filled: git's look at it, the line as it goes there, the files placed in it and those copied. */
type Filled = { readonly what: Inspection; readonly line: string; readonly placed: readonly Placed[]; readonly copies: readonly string[] };

/** The files placed in a folder made a moment ago and copied there; where that fails, the folder taken back (`emptied`). */
const copiedTo = async (folder: string, want: Wanted): Promise<Result<readonly Placed[], string>> => {
  const placed = await tryCatch(() => placedIn(folder, want.named));
  if (!placed.ok) {
    await emptied(folder, [], { copied: false });
    return err(`the files could not be copied — ${plainly(placed.error.message)}; nothing was made`);
  }
  const copied = await copiedInto(folder, placed.value, want.by.progress === undefined ? {} : { progress: want.by.progress });
  if (copied.ok) return ok(placed.value);
  await emptied(folder, placed.value, { copied: false });
  return copied;
};
/** The line as it goes in the project: its files named by their places there. */
const lineOf = (want: Wanted, placed: readonly Placed[]): string => withMore(inProject(want.named, placed)(want.by.words?.[0] ?? ''), want.by.more ?? '');
/** What the made project's event says of its line: where it is, the line as it goes there, the line as typed, hashed, the
 *  line's key — and what `^Z` there takes back: each copy with its original and size, and the ignore file Briefy wrote. */
const madeOf = (want: Wanted, o: { readonly place: string; readonly full: Filled }): NonNullable<Birth['made']> => ({
  place: o.place, line: o.full.line, asked: hashOf(want.by.words?.[0] ?? ''), ...(want.by.line === undefined ? {} : { key: want.by.line }),
  copies: o.full.placed.filter((p) => p.copy).map((p) => ({ at: p.at, source: p.source, bytes: p.bytes })), ignore: o.full.what.ignore,
});

/** What making a project takes of the offer: its deps, the birth that makes a folder a repo (`offer-init.ts born`), git's
 *  look at one, and what a look that failed says of a folder named as the person reads it. */
type MadeDeps = OfferDeps & { readonly born: (folder: string, what: Inspection, b: Birth) => Promise<Result<string, string>>; readonly probed: (folder: string) => Promise<Inspection>; readonly unread: (where: string, failure: Inspection['failure']) => string };
/** Work asked for where no project lives (`elsewhere`, null where the folder is a place a project may be). */
type Made = { readonly elsewhere: (folder: string, by: Asked) => Promise<Result<Raised, string>> | null; /** A project of its own for this line, wherever it was typed (the delegate's `project: "new"`). */ readonly anew: (folder: string, by: Asked) => Promise<Result<Raised, string>> };

export const createMade = (d: MadeDeps): Made => {
  /** The project the line asks for, before anything is made: where, what the chat called it, the files it copies in — and, said
   *  before anything is written, when those files do not fit on the disk or Briefy may not read one. */
  const wantedFor = async (cwd: string, by: Asked): Promise<Result<Wanted, string>> => {
    const words = by.words ?? [];
    const found = await tryCatch(() => droppedIn(words, { cwd, home: d.home, local: false }));
    if (!found.ok) return err(`the files the line names could not be read — ${plainly(found.error.message)}; nothing was made`);
    const named = namedDrops(found.value);
    if (!named.ok) return named;
    const project = projectFor(by.name ?? '', { home: d.home, at: Date.now() });
    const want = { cwd, root: project.root, name: await freeName(project.root, project.name), named: named.value, by };
    const placed = await tryCatch(() => placedIn(join(want.root, want.name), want.named));
    if (!placed.ok) return err(`the files the line names could not be copied — ${plainly(placed.error.message)}; nothing was made`);
    const full = await roomFor(join(want.root, want.name), placed.value);
    return full === null ? ok({ ...want, placed: placed.value }) : err(full);
  };

  /** The folder just made, filled: the files copied in, the line that asked named by their places, and git's look. **A
   *  secret is never its first commit** (bugs.md row 4): the copy-in takes none (`dropped.ts droppedIn`), and should
   *  git's look find one — the ⚠ card's case in any folder — nothing is made, rather than a commit nobody was asked about.
   *  Filling that fails takes back only what it made (`copied-in.ts emptied`), never `rm -r` of the folder. */
  const filled = async (folder: string, want: Wanted): Promise<Result<Filled, string>> => {
    const placed = await copiedTo(folder, want);
    if (!placed.ok) return placed;
    const what = await d.probed(folder);
    const secrets = what.probed ? [...what.risky, ...what.protected] : [];
    const refused = what.probed && (what.unread ?? []).length === 0 ? (secrets.length > 0 ? secretLine(secrets.map((s) => basename(s))) : null) : d.unread(finderWords(folder, d.home), what.failure);
    if (refused !== null) {
      await emptied(folder, placed.value, { copied: true });
      return err(refused);
    }
    // The folder holds the copies and nothing else, so its first commit is every one of them (`drops`).
    const copies = placed.value.filter((p) => p.copy).map((p) => p.at);
    return ok({ what: { ...what, takes: copies.length }, line: lineOf(want, placed.value), placed: placed.value, copies });
  };

  /** A made project whose first commit failed for good, taken back: its safety net, the ignore file Briefy wrote, the
   *  copies, then each folder while empty (`emptied`) — and nothing else. Where anything stays, where it is is said. */
  const givenBack = async (folder: string, full: Filled, where: string): Promise<string> =>
    (await emptied(folder, full.placed, { copied: true, ignore: full.what.ignore })) ? GIVEN_BACK : `${where} stays: Briefy took back what it made there, and what is left in it is not Briefy’s`;

  /** The project made: its folder (never over one: `Spring Sale 2`), the files copied in, the safety net set up by the same
   *  first commit as any folder's, and, for a line the user typed at this machine, the settings of the folder it was typed in
   *  (`from`). The filing that asked is told where (`Asked.made`) and files the line there itself, in the same call
   *  (`delegated.ts`) — with the way to take the folder back where that call was stopped before it filed. A first commit
   *  that fails for good takes the folder back (`givenBack`). */
  const madeFor = async (want: Wanted): Promise<Result<string, string>> => {
    const made = await freeFolder(want.root, want.name);
    if (!made.ok) return made;
    const folder = repoKey(made.value);
    const full = await filled(folder, want);
    if (!full.ok) return full;
    const where = finderWords(folder, d.home);
    const birth = await d.born(folder, full.value.what, { state: 'fresh', unasked: 'line', made: madeOf(want, { place: where, full: full.value }), drops: full.value.copies, from: want.cwd, own: want.by.own, atMachine: want.by.atMachine });
    if (!birth.ok) return err(`${birth.error} — ${await givenBack(folder, full.value, where)}`);
    want.by.made?.({ folder, place: where, takeBack: () => givenBack(folder, full.value, where) });
    const copies = full.value.placed.length === 0 ? '' : ` and copied your ${whatOf(full.value.placed)} (${sizeOf(full.value.placed)}) into its ${FILES_FOLDER} folder. Your originals stay where they are`;
    return ok(`Made the folder ${basename(folder)} in ${finderWords(want.root, d.home)}${copies}. ${want.by.atMachine === true ? '' : ON_DEFAULTS}^Z there takes it all back.`);
  };

  /** **Over 2 GB, or leaving the disk too little room, asks once**: in the turn, so Esc is a no. Its no makes
   *  nothing. */
  const bigEnough = async (want: Wanted): Promise<boolean> => {
    const asks = await sizeAsk(join(want.root, want.name), want.placed);
    if (asks === null) return true;
    const stop = cancellationSignal();
    const answer = await d.asker.ask(asks, [COPY, NOT_NOW], { kind: 'question', repo: want.cwd, ...callOf(want.by), ...(stop === undefined ? {} : { signal: stop }), consequences: { [COPY]: 'makes the project, copies them in and starts the work there', [NOT_NOW]: 'nothing is made; your line stays in your history (↑)' } });
    return answer === COPY;
  };

  /** Work asked for where no project lives: the project this line made already, else one made now — made outside the
   *  turn that asked, as a stop in the middle left half a project nobody heard of (the read of the drop build's third
   *  round); the filing takes it back where it was stopped before it filed (`delegated.ts filedThere`). */
  const started = async (cwd: string, by: Asked): Promise<Result<Raised, string>> => {
    const made = by.line === undefined ? ok(null) : ((await d.lineMade?.(by.line)) ?? ok(null));
    // Unread is not "none": a second project for one line is what reading it prevents.
    if (!made.ok) return err(`nothing was made: which project this line made could not be read (${made.error})`);
    if (made.value !== null) return settledNow(again(made.value, by));
    const want = await wantedFor(cwd, by);
    if (!want.ok) return want;
    if (!(await bigEnough(want.value))) return err(NOT_COPIED_BIG);
    return settledNow(await withoutCancellation(() => madeFor(want.value)));
  };

  /** The project this line made already: the call files there too, and nothing more is made. */
  const again = (folder: string, by: Asked): Result<string, string> => {
    const place = finderWords(folder, d.home);
    by.made?.({ folder, place, takeBack: () => Promise.resolve(`${place} stays: an earlier call of this line made it`) });
    return ok(`${place} is this line's project already`);
  };

  /** **Work asked for where no project lives starts one**: home, one of its folders, a disk. Asked for no work there
   *  (`/init`, an attach), the refusal stands. Null: the folder is a place a project may be. */
  const elsewhere = (folder: string, by: Asked): Promise<Result<Raised, string>> | null => {
    const place = refusedPlace(folder, d.home);
    if (place === null) return null;
    return by.words === undefined || !startsProject(folder, d.home) ? Promise.resolve(err(place)) : started(folder, by);
  };

  const anew = (folder: string, by: Asked): Promise<Result<Raised, string>> => (by.words === undefined ? Promise.resolve(err('a new project needs the line it is for; nothing was made')) : started(folder, by));

  return { elsewhere, anew };
};
