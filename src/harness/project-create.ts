// Starting a project from a phone (the owner, 2026-11-24): a folder, made a git project with its first commit, and
// listed in the sidebar like any folder added at the desk. The phone has no disk here and must not be able to name
// one: it asks where a project may go (`project.roots`), picks a place by the id this Mac gave it, and sends a name.
// A place is found only by looking its id up in the list as it stands now, so no call can point at a path of its own.
//
// The places are the folders your projects already sit in, because that is where the next one nearly always goes
// (`folders.ts` offers the same ones at the desk). Each is kept only if a project made there would be allowed
// (`refuse-init.ts`), and never when it is itself inside a git project: a repo made there would be a repo in a repo.
import { createHash } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { nearestExisting } from '../core/paths.js';
import { refusedPlace } from '../core/refuse-init.js';
import { repoRoot, underHome } from '../core/repo.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { projectCreateParams, type ProjectCreate, type ProjectCreated, type ProjectRootWire } from '../core/rpc.js';
import { repoKey } from '../core/same-path.js';
import { initRepo } from './init-repo.js';
import type { Inspection } from './inspect.js';
import { codeOf } from './preview.js';
import { identity, refusedFiles, takenAway, writeFiles, type Made } from './start-files.js';

/** A place a project may be made in: its id for the wire, its home-shortened name, and the real folder. The folder
 *  stays on this Mac; only the rest is sent. */
export type ProjectRoot = ProjectRootWire & { readonly path: string };

export type ProjectDeps = {
  /** The repos the daemon knows: its config's, and the ones attached now. */
  readonly known: () => readonly string[];
  /** Brings the new folder in as `/repo add` does, so the sidebar lists it; what comes back holds the key `repos.list`
   *  shows it under. */
  readonly adopt: (folder: string) => Promise<Result<{ readonly repo: string }, string>>;
  /** The person's home; a test names its own. */
  readonly home?: string;
};

const NAME_MAX = 64;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]*$/u;
const ID_CHARS = 16;
/** Where a project goes when this Mac has none yet. Listed without being made: `project.create` makes it on first use. */
const FIRST_PLACE = 'Projects';
/** A stand-in name: a place is offered only if a project of any name made there would be allowed. */
const PROBE = 'new-project';
/** An empty folder has nothing to count and nothing to ignore: what `initRepo` reads off a card, said of nothing. */
const EMPTY: Inspection = { probed: true, takes: 0, skips: [], protected: [], risky: [], nested: [], ignore: '' };

/** Why a name will not do, or null for one that may be a folder. The phone checks the same rules first
 *  (`NewProject.refusal`); this is the check that counts. A slash, `..` and a leading dot all fail the first rule. */
export const refusedName = (name: string): string | null => {
  if (name === '') return 'a project needs a name';
  if (name.length > NAME_MAX) return `a project name is ${String(NAME_MAX)} characters at most`;
  if (!NAME.test(name)) return 'a project name starts with a letter or a number, and uses only letters, numbers, spaces, dots, dashes and underscores — no slashes';
  return name.endsWith('.') || name.endsWith(' ') ? 'a project name does not end with a dot or a space' : null;
};

const isFolder = async (path: string): Promise<boolean> => {
  const read = await tryCatch(() => stat(path));
  return read.ok && read.value.isDirectory();
};

/** Whether a folder is inside a git project, asked of the nearest folder that is there. git not answering counts as
 *  yes: a place is offered only when git says in so many words that it is free. */
const inAProject = async (folder: string): Promise<boolean> => {
  const root = await repoRoot(nearestExisting(folder));
  return !root.ok || root.value !== '';
};

const offered = async (folder: string, home: string): Promise<boolean> => refusedPlace(join(folder, PROBE), home) === null && !(await inAProject(folder));

/** The id is a short hash of the real folder: the same on every call, and it says nothing a caller could turn into a
 *  path. It is only ever looked up in the list below. */
const rootAt = (path: string, home: string): ProjectRoot => ({ id: createHash('sha256').update(path).digest('hex').slice(0, ID_CHARS), label: underHome(path, home), files: true, path });

/** The places a new project may be made, by name. Each is the real folder (`repoKey`), so two spellings of one place
 *  are one row. With none — a Mac with no project yet, or one whose projects all sit where a new one may not —
 *  `~/Projects` is the one place offered. */
export const projectRoots = async (o: { readonly known: readonly string[]; readonly home: string }): Promise<readonly ProjectRoot[]> => {
  const parents = [...new Set(o.known.filter((repo) => repo !== '').map((repo) => repoKey(dirname(repo))))];
  const asked = await Promise.all(parents.map(async (path) => ((await isFolder(path)) && (await offered(path, o.home)) ? [path] : [])));
  const first = repoKey(join(repoKey(o.home), FIRST_PLACE));
  const places = asked.flat().length > 0 ? asked.flat() : (await offered(first, o.home)) ? [first] : [];
  return places.map((path) => rootAt(path, o.home)).sort((a, b) => a.label.localeCompare(b.label));
};

const DENIED = 'this Mac does not let Briefy write there';
const FULL = 'this Mac has no room left on that disk';
const MISSING = 'that place is not there any more';
/** Why the disk refused, in words for a phone. What the OS says itself names a path of this Mac's, and is not sent. */
const WHY: ReadonlyMap<string, string> = new Map([
  ['EACCES', DENIED],
  ['EPERM', DENIED],
  ['EROFS', 'that disk can only be read'],
  ['ENOSPC', FULL],
  ['EDQUOT', FULL],
  ['ENOENT', MISSING],
  ['ENOTDIR', MISSING],
  ['ENAMETOOLONG', 'the name is too long for that disk'],
]);

/** The new folder, made: only as a direct child of the place picked, and only if nothing is there. `mkdir` without
 *  `recursive` is the check and the act in one call, so a folder that is already there is never taken over — and a
 *  call sent twice makes one folder. */
const makeFolder = async (root: ProjectRoot, name: string, home: string): Promise<Result<Made, string>> => {
  // Only `~/Projects` can be missing: every other place was a folder when the list was made, and stays as it is.
  await tryCatch(() => mkdir(root.path));
  const target = join(root.path, name);
  // The place is asked for again, now: it was a real folder when listed, and one swapped for a link since is refused.
  if (repoKey(dirname(target)) !== root.path || basename(target) !== name) return err(`${root.label} is not the place it was when this Mac listed it — ask for the list again`);
  if (refusedPlace(target, home) !== null) return err(`a project cannot be made in ${root.label} under that name — pick another name or place`);
  const made = await tryCatch(async () => {
    await mkdir(target);
    return identity(target);
  });
  if (made.ok) return made;
  const code = codeOf(made.error);
  return err(code === 'EEXIST' ? `there is already a folder named ${name} in ${root.label} — pick another name` : `the folder could not be made in ${root.label}: ${WHY.get(code) ?? 'this Mac refused it'}`);
};

/** The new folder, with its files, made a git project: what was written is taken back when any of it fails. */
const started = async (top: Made, p: ProjectCreate, place: string): Promise<Result<null, string>> => {
  const files = p.files ?? [];
  const writing = { top, written: [] };
  const wrote = await writeFiles(writing, files);
  const born = wrote.ok ? await initRepo(top.path, EMPTY, 'fresh', { files: files.map((f) => f.path) }) : wrote;
  if (born.ok) return ok(null);
  const left = (await takenAway(writing)) ? '' : `. The folder ${p.name} was left in ${place}, because it may hold files that are not Briefy's`;
  return err(wrote.ok ? `${p.name} could not be made a git project on this Mac${left}` : `the files of ${p.name} could not be written: ${WHY.get(wrote.error) ?? 'this Mac refused it'}${left}`);
};

/** A new project: the folder, the files a phone sent for it, `git init` on branch main, the first commit that holds
 *  them (empty with none), and its row in the sidebar. */
export const createProject = async (d: ProjectDeps, p: ProjectCreate): Promise<Result<ProjectCreated, string>> => {
  const home = d.home ?? homedir();
  const bad = refusedName(p.name) ?? refusedFiles(p.files ?? []);
  if (bad !== null) return err(bad);
  const root = (await projectRoots({ known: d.known(), home })).find((r) => r.id === p.root);
  if (root === undefined) return err('that place is not in the list this Mac shows');
  const folder = await makeFolder(root, p.name, home);
  if (!folder.ok) return folder;
  const made = await started(folder.value, p, root.label);
  if (!made.ok) return made;
  const adopted = await d.adopt(folder.value.path);
  return adopted.ok ? ok({ repo: adopted.value.repo, name: p.name }) : err(`${p.name} was made in ${root.label}, but this Mac could not open it — open it at the Mac`);
};

type Answer = (params: unknown) => Promise<Result<unknown, string>>;

/** The two calls, for the daemon's own table (`daemon.ts`): they are about no one repo, so no attachment answers them. */
export const projectRoutes = (d: ProjectDeps): readonly (readonly [string, Answer])[] => [
  ['project.roots', async () => ok((await projectRoots({ known: d.known(), home: d.home ?? homedir() })).map(({ id, label, files }) => ({ id, label, files })))],
  ['project.create', (params) => {
    const p = projectCreateParams.safeParse(params);
    return p.success ? createProject(d, p.data) : Promise.resolve(err('project.create needs {name, root, files?: [{path, text}]}'));
  }],
];
