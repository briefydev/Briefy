// **Whether a line takes a file of the person's** (2026-12-16): one it deletes or writes over that is there, past the
// project, the temp folders and the tool caches, and that this turn did not make. A word is read as the shell hands it
// on: after the line's own `cd`s, with the names it sets. A place only the shell can know (`cd $(mktemp -d)`) is no
// reason to ask: every such line was a card, and 198 lines of cases tried to follow the rest.
import { lstat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { within } from '../core/files.js';
import { tryCatch } from '../core/result.js';
import { commandsOf, programsIn } from '../core/shell-pieces.js';
import { segmentLoses } from '../harness/shell.js';
import { toolCaches } from '../harness/typed-reach.js';
import { onDiskSoFar } from '../workers/jail-paths.js';

type Words = readonly string[];
const named = (rest: Words): Words => rest.filter((w) => !w.startsWith('-'));
const after = (rest: Words, ...flags: Words): Words => rest.filter((_w, i) => flags.includes(rest[i - 1] ?? ''));
/** A copy's own place, and where it lies in a folder by its name: the files it is made from are only read. */
const lands = (rest: Words): Words => { const to = named(rest).at(-1) ?? ''; return named(rest).slice(0, -1).map((f) => join(to, basename(f))).concat(`=${to}`); };
/** The words each program loses, where they are not all it names. One after `=` counts only as a file. */
const TAKES: Readonly<Record<string, (rest: Words) => Words>> = {
  cp: lands,
  ln: lands,
  dd: (rest) => rest.filter((w) => w.startsWith('of=')).map((w) => w.slice('of='.length)),
  ffmpeg: (rest) => rest.filter((w, i) => !w.startsWith('-') && rest[i - 1] !== '-i'),
  find: (rest) => (rest.some((w) => /^(?:-delete|rm|rmdir|unlink|shred|mv|trash)$/u.test(w)) ? rest.slice(0, rest.findIndex((w) => /^[-(!]/u.test(w))) : []),
  rsync: (rest) => (rest.some((w) => w.startsWith('--del')) ? named(rest).slice(-1) : []),
  sips: (rest) => (rest.includes('-o') || rest.includes('--out') ? after(rest, '-o', '--out') : named(rest)),
  unzip: (rest) => after(rest, '-d').map((to) => `=${to}`),
};

const SETS = /^([A-Za-z_]\w*)=([\s\S]*)$/u;
const GLOB = /[$`*?[{]/u;
type Place = { readonly at: string; /** Counts only where it is a file: what a `>` or a copy writes over. */ readonly file: boolean };

/** A shell's folder and names as a line goes on, and a word of it as a place. */
const followed = (cwd: string, temp: string | null): { readonly cd: (to: string) => void; readonly set: (words: Words) => void; readonly filled: (word: string) => string; readonly placed: (word: string) => string | null; readonly here: () => string } => {
  const names = new Map([['HOME', homedir()], ['PWD', cwd], ['TMPDIR', temp ?? tmpdir()]]);
  let base: string | null = cwd;
  const filled = (word: string): string => word.replace(/^~(?=\/|$)/u, homedir()).replace(/\$(?:\{(\w+)\}|(\w+))/gu, (all: string, braced?: string, bare?: string) => names.get(braced ?? bare ?? '') ?? all);
  // Up to the first thing only the shell can fill: `~/x/*.txt` is in `~/x`, and `$f.wav` is nowhere this can read.
  const placed = (word: string): string | null => {
    const said = filled(word), cut = said.search(GLOB);
    const plain = cut < 0 ? said : said.slice(0, said.lastIndexOf('/', cut) + 1);
    if (/^[$`]/u.test(said) || (base === null && !plain.startsWith('/'))) return null;
    return resolve(base ?? sep, plain);
  };
  return {
    cd: (to) => { base = to === '-' ? null : placed(to); },
    set: (words) => { for (const w of words) { const [, name, value = ''] = SETS.exec(w) ?? []; if (name !== undefined) names.set(name, filled(value)); } },
    filled, placed, here: () => base ?? cwd,
  };
};

/** The places a line deletes or writes over, as far as its words say. */
const takenBy = async (cwd: string, command: string, temp: string | null): Promise<readonly Place[]> => {
  const shell = followed(cwd, temp);
  const places = (words: Words, o: { readonly file: boolean }): readonly Place[] => words.flatMap((w) => { const at = shell.placed(w); return at === null ? [] : [{ at, file: o.file }]; });
  const lost = (program: string, rest: Words): readonly Place[] => {
    const said = (TAKES[program] ?? named)(rest);
    // A folder deleted whole goes with its git store, which no copy of the project holds.
    const whole = program === 'rm' && named(rest).some((w) => !GLOB.test(shell.filled(w)) && shell.placed(w) === resolve(cwd));
    return [...places(said.filter((w) => !w.startsWith('=')), { file: false }), ...places(said.filter((w) => w.startsWith('=')).map((w) => w.slice(1)), { file: true }), ...(whole ? [{ at: join(cwd, '.git'), file: false }] : [])];
  };
  const taken: Place[] = [];
  for (const c of commandsOf(command)) {
    const words = c.words.map((w) => w.said);
    const program = basename(programsIn(command.slice(c.from, c.to)).at(-1)?.said ?? '');
    const rest = words.slice(words.findIndex((w) => basename(w) === program) + 1);
    if (program === '') shell.set(words);
    taken.push(...places(c.targets.filter(([, how]) => how === '>' || how === '>|').map(([to]) => to.said), { file: true }));
    if (program === 'cd') shell.cd(rest[0] ?? '~');
    else if (await segmentLoses(shell.here(), words)) taken.push(...lost(program, rest));
  }
  return taken;
};

/** Where nothing is kept, so nothing is lost. */
const SINK = /^\/dev\/(?:null|std(?:in|out|err)|tty|fd\/\d+)$/u;

/** Whether `command` deletes or writes over a file of the person's. `since`: when the turn began. */
export const takesYours = async (cwd: string, command: string, o: { readonly temp: string | null; readonly since: number }): Promise<boolean> => {
  const project = onDiskSoFar(cwd);
  const open = [tmpdir(), '/tmp', '/var/tmp', ...toolCaches()].map(onDiskSoFar);
  const free = (p: string): boolean => (within(p, project) ? !p.slice(project.length).split(sep).includes('.git') : open.some((d) => p !== d && within(p, d)));
  const yours = async ({ at, file }: Place): Promise<boolean> => {
    const p = onDiskSoFar(at);
    if (SINK.test(at) || free(p)) return false;
    const is = await tryCatch(() => lstat(p));
    return is.ok && (!file || is.value.isFile()) && is.value.birthtimeMs < o.since;
  };
  return (await Promise.all((await takenBy(cwd, command, o.temp)).map(yours))).some(Boolean);
};
