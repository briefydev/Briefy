// Where Briefy will not offer to make a repo, and why — checked before any card is raised.
//
// Nothing guarded this until now: `cd ~ && briefy` offered to `git init` the home directory and `git add -A`
// it, and a non-technical user's folders are mostly under `~/Documents`. This is the one path in the offer that
// can destroy something, so it is a refusal with a sentence, never a card — a card invites a yes, and there is
// no yes that makes initialising `$HOME` correct (R11: what cannot be undone is asked, and what should not be
// asked at all is refused before the asking).
//
// Comparison is on the folder's *real* path, case-blind where the filesystem is — `same-path.ts` owns that rule: a
// symlink pointing into `~/Documents` walked straight through the display prefix rewrite, and APFS is
// case-insensitive by default so `~/documents` is the same directory. **Only the folder and home are read**: every
// other place here is a name of the machine's or of home's, compared as text (`sameSpelling`), because resolving
// one opened it — and `/home` is a mount macOS guards with a privacy prompt (proof run 12, 2026-09-26).
import { dirname, join } from 'node:path';
import { projectRoots } from './project-place.js';
import { linkedSpellings, repoKey, sameSpelling, spelledInside } from './same-path.js';

/** Direct children of home that are the operating system's, not a project. */
const HOME_DIRS: readonly string[] = ['Documents', 'Desktop', 'Downloads', 'Movies', 'Music', 'Pictures', 'Public', 'Library', 'Applications'];

/** Roots that belong to the machine. `/Volumes` and its own children are mount points: a repo at the root of an
 *  external disk is somebody's whole backup. Spelled as the disk answers them too, since the folder is compared
 *  resolved: macOS's `/home` is `/System/Volumes/Data/home` (`/tmp`'s `/private` is `canonicalPath`'s). */
const MACHINE: readonly string[] = ['/', '/Users', '/home', '/System/Volumes/Data/home', '/tmp', '/var', '/etc', '/opt', '/usr', '/srv', '/Volumes', '/mnt', '/media', '/Applications', '/Library'];

/** Roots whose *children* are each a whole disk or a whole other operating system, not a project: `/Volumes/Data`
 *  on macOS, and `/mnt/c` on WSL2 — which is the Windows user's entire profile, and is refused by nothing else
 *  here (it is not `$HOME`, which is `/home/<user>`). v1 targets macOS · Linux · WSL2 (§26). */
const MOUNTS: readonly string[] = ['/Volumes', '/mnt', '/media'];

/** A `.git` inside a folder two machines are writing to corrupts: the index and the ref store are not written
 *  atomically from the sync client's point of view, and the loser is whichever side wrote second. */
const SYNCED: readonly string[] = ['Library/Mobile Documents', 'Library/CloudStorage', 'Dropbox', 'Google Drive', 'OneDrive', 'Sync', 'pCloudDrive', 'Nextcloud', 'SynologyDrive', 'Box', 'Box Sync', 'MEGA', 'MEGAsync', 'Resilio Sync', 'Creative Cloud Files'];

export type RefuseInput = {
  readonly home: string;
  /** How many files the folder holds outside the ignorable directories, counted up to the cap and no further. */
  readonly files: number;
  /** The cap itself, so the sentence can name it. */
  readonly cap: number;
  /** Paths of nested repositories found inside, if any: `git add -A` would commit each as a gitlink with no
   *  `.gitmodules`, which is a broken repository nobody asked for. */
  readonly nested?: readonly string[];
};

const listed = (names: readonly string[], n: number): string => {
  const shown = names.slice(0, n);
  return [...shown, ...(names.length > shown.length ? [`and ${String(names.length - shown.length)} more`] : [])].join(', ');
};
const NAMED = 3;

/** A name of home's, in each spelling it answers to (`linkedSpellings`): `~/Dropbox` is a link to
 *  `~/Library/CloudStorage/Dropbox` today, and a folder resolved through it must still read as inside it. */
const isHomes = (home: string, name: string, test: (spelling: string) => boolean): boolean => linkedSpellings(join(home, name)).some(test);

/** What kind of place no project lives in: `synced` is the one a new project elsewhere does not answer — the folder
 *  may be a project somebody keeps there — and every other is a place to start one from (`startsProject`). */
type Place = { readonly kind: 'home' | 'machine' | 'disk' | 'homes' | 'projects' | 'synced'; readonly said: string };

/** The folder is somewhere no project lives: home, a machine root, a disk, one of home's own folders, a folder Briefy
 *  keeps projects in. `at` and `home` arrive resolved; nothing else is read. */
const wrongPlace = (at: string, home: string): Place | null => {
  if (sameSpelling(at, home)) return { kind: 'home', said: 'this is your home folder — briefy will not make it a repo. Open briefy in a project folder inside it instead' };
  if (MACHINE.some((m) => sameSpelling(at, m))) return { kind: 'machine', said: `${at} belongs to the machine, not to a project — briefy will not make it a repo` };
  const mount = MOUNTS.find((m) => sameSpelling(dirname(at), m));
  if (mount !== undefined) return { kind: 'disk', said: `${at} is a whole disk — briefy will not make it a repo. Open briefy in a project folder on it instead` };
  const homeDir = HOME_DIRS.find((d) => isHomes(home, d, (s) => sameSpelling(at, s)));
  if (homeDir !== undefined) return { kind: 'homes', said: `${homeDir} holds everything, not one project — briefy will not make it a repo. Open briefy in a folder inside it instead` };
  if (projectRoots(home).some((root) => linkedSpellings(root).some((s) => sameSpelling(at, s)))) return { kind: 'projects', said: 'Briefy keeps your projects here, one folder each — briefy will not make the whole of it a repo. Open one of them instead' };
  const synced = SYNCED.find((d) => isHomes(home, d, (s) => spelledInside(at, s) || sameSpelling(at, s)));
  return synced === undefined ? null : { kind: 'synced', said: `${at} is inside ${synced}, which syncs in the background — a repo here would be corrupted by it. Move the project somewhere local first` };
};

/** The folder is a plausible place, but not one thing: it holds repos, or it holds too much. */
const wrongShape = (o: RefuseInput): string | null => {
  const nested = o.nested ?? [];
  if (nested.length > 0) return `this folder already holds ${String(nested.length)} repo${nested.length === 1 ? '' : 's'} of its own (${listed(nested, NAMED)}) — committing it would swallow ${nested.length === 1 ? 'it' : 'them'} as an empty link. Open briefy inside the one you mean`;
  return o.files < o.cap ? null : `this folder holds at least ${String(o.cap)} files outside the usual generated ones — too many to commit without knowing what they are. Open briefy in the project you mean, or add a .gitignore first`;
};

/** The reason this folder may not become a repo, or `null` when it may. The sentence is what the surface
 *  prints, so it says what to do instead rather than only what went wrong (R17). */
/** The folder and home through `repoKey`; the names they are compared with in every spelling they answer to. Only
 *  resolving the input once skipped the refusal where `~/Documents` or `~/Dropbox` is itself a symlink, and on macOS
 *  `/tmp` is `/private/tmp` (R20 review) — the link is read as a link now, and the machine's names spelled both ways. */
export const refusedInit = (path: string, o: RefuseInput): string | null => wrongPlace(repoKey(path), repoKey(o.home))?.said ?? wrongShape(o);

/** The half of the refusal that belongs to the **pick** (§4b): home, a machine root, a whole disk, one of home's
 *  own folders, a synced folder. No yes makes any of those right, so they are answered where the folder is
 *  chosen and the folder is not added at all. The other half — a folder holding repos, a folder holding too
 *  much — is a `set it up` refusal, said on the card, because both are fine to *be in* and only wrong to commit. */
export const refusedPlace = (path: string, home: string): string | null => wrongPlace(repoKey(path), repoKey(home))?.said ?? null;

/** **A place to start a project from** (the owner, 2026-11-29): home, one of its own folders, a whole disk, a machine root
 *  or a folder of Briefy's projects. Work asked for there is not refused: one card offers a new project for it
 *  (`offer-init.ts`). A synced folder is not one — the folder may be a project somebody keeps there. */
export const startsProject = (path: string, home: string): boolean => {
  const place = wrongPlace(repoKey(path), repoKey(home));
  return place !== null && place.kind !== 'synced';
};

/** What happens now where a project starts (the review of 2026-11-29: a new user in home was told to leave by the
 *  welcome card and by `briefy doctor`, and went looking for a "project folder" they did not have). */
export const STARTS_HERE = 'no project here yet — say what to make (drop files in too) and Briefy starts one in Movies › Briefy or Briefy';

/** **A folder git has never seen, in one sentence** (the welcome card's ready line, `briefy doctor`): where work asked for
 *  starts a project, what happens now; where no repo may be made and none starts, why (a synced folder); null anywhere
 *  else — a folder the first task offers to make a repo. */
export const placeSaid = (path: string, home: string): string | null => {
  const place = wrongPlace(repoKey(path), repoKey(home));
  if (place === null) return null;
  return place.kind === 'synced' ? place.said : STARTS_HERE;
};
