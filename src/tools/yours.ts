// **Whether a line takes a file of the person's** (2026-12-16): one it deletes or writes over that is there, past the
// project, the temp folders and the tool caches, and that this turn did not make. A word is read as the shell hands it
// on: after the line's own `cd`s, with the names it sets. Where a deletion's place is one only the shell can know
// (`rm -rf "$d"`, `… | xargs rm`), it may be any the line names, and each of those is read; a line that names none asks nothing.
import { lstat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { within } from '../core/files.js';
import { tryCatch } from '../core/result.js';
import { bodiless } from '../core/shell-line.js';
import { commandsOf, literal, programsIn, type Piece } from '../core/shell-pieces.js';
import { scan } from '../core/shell-scan.js';
import { segmentLoses } from '../harness/shell.js';
import { toolCaches } from '../harness/typed-reach.js';
import { daemonGit } from '../workers/daemon-git.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { patchChanges } from '../workers/tool-calls.js';
import { worktreesOf } from './call-place.js';

type Words = readonly string[];
const named = (rest: Words): Words => rest.filter((w) => !w.startsWith('-'));
const after = (rest: Words, ...flags: Words): Words => rest.filter((_w, i) => flags.includes(rest[i - 1] ?? ''));
/** A copy's own place, and where it lies in a folder by its name: the files it is made from are only read. */
const lands = (rest: Words): Words => { const to = named(rest).at(-1) ?? ''; return named(rest).slice(0, -1).map((f) => join(to, basename(f))).concat(`=${to}`); };
/** The words each program loses, where they are not all it names. One after `=` counts only as a file. */
const TAKES: ReadonlyMap<string, (rest: Words) => Words> = new Map(Object.entries<(rest: Words) => Words>({
  cp: lands,
  ln: lands,
  dd: (rest) => rest.filter((w) => w.startsWith('of=')).map((w) => w.slice('of='.length)),
  ffmpeg: (rest) => rest.filter((w, i) => !w.startsWith('-') && rest[i - 1] !== '-i'),
  find: (rest) => {
    const from = rest.findIndex((w) => /^[-(!]/u.test(w)), acts = rest.slice(from);
    const loses = acts.some((w) => w === '-delete' || FOUND_LOST.test(w)) || (acts.some((w) => /^-\w*i/u.test(w)) && acts.some((w) => ['sed', 'perl'].includes(basename(w))));
    return !loses ? [] : from === 0 ? ['.'] : rest.slice(0, from);
  },
  git: (rest) => [after(rest, '-C')[0] ?? '.'],
  // A folder copied by its contents (`src/`), or kept in step, is written over the one it lands in.
  rsync: (rest) => (rest.some((w) => w.startsWith('--del')) || named(rest).slice(0, -1).some((w) => w.endsWith('/')) ? named(rest).slice(-1) : lands(rest)),
  // A sed's script is no file: the first word that is no flag, where no `-e` or `-f` gave one. BSD's `-i ''` names nothing.
  sed: (rest) => named(rest).filter((w, i) => w !== '' && !['-e', '-f'].includes(rest[rest.indexOf(w) - 1] ?? '') && (rest.some((f) => /^-[a-zE]*[ef]$/u.test(f)) || i > named(rest).findIndex((n) => n !== ''))),
  sips: (rest) => (rest.includes('-o') || rest.includes('--out') ? after(rest, '-o', '--out') : named(rest)),
  unzip: (rest) => [after(rest, '-d')[0] ?? '.'],
}));
/** A program `find` hands what it finds to, or a shell's line with one in it, that deletes it. */
const FOUND_LOST = /(?:^|[\s/;&|])(?:rm|rmdir|unlink|shred|mv|trash)(?:\s|$)/u;
/** Programs that only copy: where their place cannot be read, the files the line names are what they read. */
const COPIES: ReadonlySet<string> = new Set(['cp', 'ln', 'ffmpeg']);
/** The words that apply a patch: what it takes away is named in the patch alone, their heredoc or an argument. */
const PATCHES: ReadonlySet<string> = new Set(['apply_patch', 'applypatch']);
/** A folder `mktemp` makes, wherever the line puts it. */
const MADE_TEMP = /\$\(\s*mktemp\b[^()]*\)|`\s*mktemp\b[^`]*`/gu;

/** Programs that delete the places they name, or some of what is in them (`IN_PART`). */
const IN_PART: ReadonlySet<string> = new Set(['find', 'git']);
const DELETES: ReadonlySet<string> = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', ...IN_PART]);

const SETS = /^([A-Za-z_]\w*)=([\s\S]*)$/u;
const GLOB = /[$`*?[{]/u;
type Place = { readonly at: string; /** What the shell alone fills in past `at`: `*.txt`. */ readonly tail: string; /** Counts only where it is a file: what a `>` or a copy writes over. */ readonly file: boolean; /** In another worktree of the project, of which no copy is kept. */ readonly apart?: boolean };

/** A worktree by the file that ties it to its repository. */
const storeOf = (tree: string): Place => ({ at: join(tree, '.git'), tail: '', file: false });

/** Whether a worktree holds what no commit has, or cannot say: what git refuses to remove it over without `--force`. */
const unsavedIn = async (tree: string): Promise<boolean> => {
  const said = await daemonGit(tree, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none']);
  return !said.ok || said.value.trim() !== '';
};

/** What of a word only the shell can fill, from the folder it is in: nothing where the word is whole. */
const tailOf = (said: string): string => { const cut = said.search(GLOB); return cut < 0 ? '' : said.slice(said.lastIndexOf('/', cut) + 1); };
/** Where a folder named outright is, from a base that may not be known. */
const entered = (base: string | null, folder: string): string | null => (base === null && !isAbsolute(folder) ? null : resolve(base ?? sep, folder));
/** A shell's folder and names as a line goes on, and a word of it as a place. */
const followed = (cwd: string, temp: string | null): { readonly cd: (line: string, to: Piece | undefined) => void; readonly set: (words: Words) => void; readonly filled: (word: string) => string; readonly placed: (word: string) => string | null; readonly here: () => string } => {
  const names = new Map([['HOME', homedir()], ['PWD', cwd], ['TMPDIR', temp ?? tmpdir()]]);
  let base: string | null = cwd;
  const filled = (word: string): string => word.replace(/^~(?=\/|$)/u, homedir()).replace(/\$(?:\{(\w+)\}|(\w+))/gu, (all: string, braced?: string, bare?: string) => names.get(braced ?? bare ?? '') ?? process.env[braced ?? bare ?? ''] ?? all);
  // Up to the first thing only the shell can fill: `~/x/*.txt` is in `~/x`, and `$f.wav` is nowhere this can read.
  const placed = (word: string): string | null => {
    const said = filled(word), cut = said.search(GLOB);
    const plain = cut < 0 ? said : said.slice(0, said.lastIndexOf('/', cut) + 1);
    if (/^[$`]/u.test(said) || (base === null && !plain.startsWith('/'))) return null;
    return resolve(base ?? sep, plain);
  };
  return {
    cd: (line, to) => {
      const folder = to?.said ?? '~';
      if (folder === '-') base = null;
      else base = to !== undefined && literal(line, to) ? entered(base, folder) : placed(folder);
    },
    set: (words) => { for (const w of words) { const [, name, value = ''] = SETS.exec(w) ?? []; if (name !== undefined) names.set(name, filled(value)); } },
    filled, placed, here: () => base ?? cwd,
  };
};

/** Each place a line names, its programs left out: where a deletion whose own place cannot be read may reach. */
const namedOn = (command: string): Words => {
  const programs = new Set(programsIn(command).map((p) => p.said));
  const said = new Set([...commandsOf(command).flatMap((c) => c.words.map((w) => w.said)), ...command.split(/[\s'"=;|&()<>`]+/u)]);
  return [...said].filter((w) => w !== '' && w !== '/' && !w.startsWith('-') && !programs.has(w));
};

/** The places a line deletes or writes over, as far as its words say; `unsure` where only the shell knows which. */
const takenBy = async (cwd: string, line: string, o: { readonly project: string; readonly temp: string | null; readonly emptied: (place: string) => boolean }): Promise<{ readonly places: readonly Place[]; readonly unsure: boolean }> => {
  const command = line.replace(MADE_TEMP, join(tmpdir(), 'made'));
  const shell = followed(cwd, o.temp);
  const code = bodiless(command), { heredocs } = scan(command);
  /** Programs that lose a place only the shell can know. */
  const unread: string[] = [];
  const places = (words: Words, o: { readonly file: boolean }): readonly Place[] => words.flatMap((w) => { const at = shell.placed(w); return at === null ? [] : [{ at, tail: tailOf(shell.filled(w)), file: o.file }]; });
  const lost = (program: string, rest: Words): readonly Place[] => {
    const said = (TAKES.get(program) ?? named)(rest);
    if (!COPIES.has(program) && said.some((w) => shell.placed(w) === null)) unread.push(program);
    // A folder deleted whole goes with its git store, which no copy of the project holds.
    const whole = program === 'rm' && named(rest).some((w) => !GLOB.test(shell.filled(w)) && shell.placed(w) === resolve(o.project));
    return [...places(said.filter((w) => !w.startsWith('=')), { file: false }), ...places(said.filter((w) => w.startsWith('=')).map((w) => w.slice(1)), { file: true }), ...(whole ? [{ at: join(o.project, '.git'), tail: '', file: false }] : [])];
  };
  /** What a deletion takes of the project's other worktrees, which no copy of the project holds: a place in one as itself,
   *  and a worktree that goes whole by its `.git`. `whole`: a folder it names goes with all in it; otherwise the project's
   *  own folder counts for none. */
  const treesIn = async (gone: readonly Place[], { whole }: { readonly whole: boolean }): Promise<readonly Place[]> => {
    if (gone.length === 0) return [];
    const project = onDiskSoFar(o.project), others = (await worktreesOf(o.project)).filter((tree) => !within(project, tree));
    const takes = (place: Place, tree: string): readonly Place[] => {
      const at = onDiskSoFar(place.at), all = whole && place.tail === '';
      if (within(at, tree) && !(all && at === tree)) return [{ ...place, apart: true }];
      return within(tree, at) && (all || at !== project) ? [storeOf(tree)] : [];
    };
    return others.flatMap((tree) => gone.flatMap((place) => takes(place, tree)));
  };
  /** The worktrees with something to lose that `git worktree remove` takes: the one it names, by its path or the end of
   *  it, or any listed where only the shell knows the name or the folder it is read from. */
  const treeRemoved = async (rest: Words): Promise<readonly Place[]> => {
    const folder = after(rest, '-C')[0] ?? '.', at = shell.placed(folder), from = at ?? o.project, listed = await worktreesOf(from);
    const [name = ''] = named(rest.slice(rest.indexOf('remove') + 1)).map(shell.filled);
    const told = at !== null && name !== '' && ![folder, name].map(shell.filled).some((w) => GLOB.test(w));
    if (!told) unread.push('git worktree');
    const meant = told ? listed.filter((tree) => tree === onDiskSoFar(resolve(from, name)) || tree.endsWith(`${sep}${name}`)) : listed;
    return (await Promise.all(meant.map(async (tree) => ((await unsavedIn(tree)) ? [storeOf(tree)] : [])))).flat();
  };
  /** What a program that loses files takes. */
  const lostBy = async (program: string, words: Words, rest: Words): Promise<readonly Place[]> => {
    if (program === 'git' && rest[rest.indexOf('remove') - 1] === 'worktree') return treeRemoved(rest);
    if (words.includes('xargs') && !COPIES.has(program)) unread.push(program);
    const gone = lost(program, rest);
    return DELETES.has(program) ? [...gone, ...(await treesIn(gone, { whole: !IN_PART.has(program) }))] : gone;
  };
  /** What one program of the line takes: what it loses, or a file it moves where the temp folder is emptied. */
  const takenIn = async (program: string, words: Words, rest: Words): Promise<readonly Place[]> => {
    if (await segmentLoses(shell.here(), words.map(shell.filled))) return lostBy(program, words, rest);
    // The flags of an `xargs` stand before the git it runs.
    const gitAt = words.includes('xargs') ? words.findIndex((w) => basename(w) === 'git') : -1;
    if (gitAt > 0) return takenIn(basename(words[gitAt] ?? ''), words.slice(gitAt), words.slice(gitAt + 1));
    const to = program === 'mv' ? shell.placed(named(rest).at(-1) ?? '') : null;
    return to !== null && o.emptied(to) ? places(named(rest).slice(0, -1), { file: false }) : [];
  };
  /** The files a patch takes away, each by its name as it is, in the folder the line is in by then. */
  const patched = ({ words, from, to }: ReturnType<typeof commandsOf>[number]): readonly Place[] => {
    const { removed } = patchChanges([...words.map((w) => w.said), ...heredocs.filter((h) => h.at >= from && h.at < to).map((h) => command.slice(h.body + 1, h.close))].join('\n'));
    if (removed.length > 0 && shell.placed('.') === null) unread.push('a patch');
    return removed.map((name) => ({ at: resolve(shell.here(), name), tail: '', file: false }));
  };
  const taken: Place[] = [];
  for (const c of commandsOf(code)) {
    const words = c.words.map((w) => w.said);
    const program = basename(programsIn(code.slice(c.from, c.to)).at(-1)?.said ?? '');
    const rest = words.slice(words.findIndex((w) => basename(w) === program) + 1);
    if (program === '') shell.set(words);
    taken.push(...places(c.targets.filter(([, how]) => ['>', '>|', '&>', '>&'].includes(how)).map(([to]) => to.said), { file: true }));
    if (PATCHES.has(program)) taken.push(...patched(c));
    if (program === 'cd') shell.cd(code, c.words[words.length - rest.length]);
    else taken.push(...(await takenIn(program, words, rest)));
  }
  if (unread.length === 0) return { places: taken, unsure: false };
  const may = places(namedOn(code), { file: false });
  return { places: [...taken, ...may, ...(unread.some((program) => DELETES.has(program)) ? await treesIn(may, { whole: false }) : [])], unsure: true };
};

/** Where nothing is kept, so nothing is lost. */
const SINK = /^\/dev\/(?:null|std(?:in|out|err)|tty|fd\/\d+)$/u;

/** A place as the card names it: under `~` where it is, and where the disk has it, if a link leads elsewhere. */
const homed = (path: string): string => (within(path, homedir()) ? `~${path.slice(homedir().length)}` : path);
const nameOf = ({ at, tail }: Place): string => {
  const real = onDiskSoFar(at);
  return `${homed(tail === '' ? at : join(at, tail))}${real === at ? '' : ` (on disk ${homed(tail === '' ? real : join(real, tail))})`}`;
};

export type Taken = { readonly names: readonly string[]; /** Only the shell knows which: the names are those the line could mean. */ readonly unsure: boolean };
/** **The files of the person's `command` deletes or writes over**, or null for none. `since`: when the turn began.
 *  `project`: the folder kept for `^Z`, where the command runs in another (`cwd`). */
export const takesYours = async (cwd: string, command: string, o: { readonly temp: string | null; readonly since: number; readonly project?: string }): Promise<Taken | null> => {
  const kept = o.project ?? cwd, project = onDiskSoFar(kept);
  const open = [tmpdir(), '/tmp', '/var/tmp', ...toolCaches()].map(onDiskSoFar);
  const emptied = (p: string): boolean => open.some((d) => p !== d && within(p, d));
  // A home opened as the project is no project: none of it is kept for `^Z` (`snapshot.ts keepable`).
  const held = !within(onDiskSoFar(homedir()), project);
  const free = (p: string, { apart }: { readonly apart: boolean }): boolean => (held && within(p, project) ? !apart && !p.slice(project.length).split(sep).includes('.git') : emptied(p));
  const yours = async ({ at, file, apart = false }: Place): Promise<boolean> => {
    const p = onDiskSoFar(at);
    if (SINK.test(at) || free(p, { apart })) return false;
    const is = await tryCatch(() => lstat(p));
    return is.ok && (!file || is.value.isFile()) && is.value.birthtimeMs < o.since;
  };
  const { places, unsure } = await takenBy(cwd, command, { project: kept, temp: o.temp, emptied: (p) => emptied(onDiskSoFar(p)) });
  const lost = await Promise.all(places.map(async (place) => ((await yours(place)) ? [nameOf(place)] : [])));
  const names = [...new Set(lost.flat())];
  return names.length === 0 ? null : { names, unsure };
};
/** Why such a line asks: every file it names, however many. */
export const takenSaid = ({ names, unsure }: Taken): string =>
  unsure ? `it may delete or replace files of yours past the project. Briefy cannot tell which; the command names ${names.join(', ')}` : `it deletes or replaces ${names.length === 1 ? 'a file' : 'files'} of yours past the project: ${names.join(', ')}`;
