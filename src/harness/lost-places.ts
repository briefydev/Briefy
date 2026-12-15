// **What a line deletes or replaces past the project** (the review of #572): the temp folders and the tool caches are a
// typed line's to write, never to empty — `rm -rf /tmp/*` takes what other programs keep there. A line that loses or
// replaces a file (`shell.ts losesOrReplaces`), or runs a program written on it, is kept first and run only where
// everything it aims at — and every file its `>` writes over — lies in the project, in the turn's own folder
// (`turn-scratch.ts`), below a tool cache, or in a place this line, or an earlier line or edit of the same turn, made
// itself (`mkdir`, `touch`, a new file's `>`); else it takes the card, as before #572.
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, resolve, sep } from 'node:path';
import { OPENING, segmentLoses, shellWords } from './shell.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { tryCatch } from '../core/result.js';
import { within } from '../core/files.js';

const ASSIGN = /^\w+=/u;
const programOf = (word: string): string => basename(word.replace(/^\\/u, ''));
/** **A redirect is no word of the program's** (the fourth 17-job matrix, 2026-12-01: `sips … >/dev/null` took the card,
 *  `/dev/null` read as a file sips overwrites): `>`, `>>`, `<` and a file descriptor's `2>&1`, each with its target. */
const REDIRECTED = /\d?(?:>>?\|?|<)\s*(?:&\d+|&-|"(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|<>()'"]+)/gu;
/** A file descriptor sent to another (`2>&1`, `>&2`, `<&-`): none names a place, and its `&` cuts no segment. */
const FD_SENT = /\d?[<>]&(?:\d+|-)/gu;
/** Where nothing is kept: no line loses anything there. */
const SINKS: ReadonlySet<string> = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/zero']);
const commandWords = (one: string): readonly string[] => {
  const words = shellWords(one.replace(REDIRECTED, ' '));
  const at = words.findIndex((w) => !OPENING.has(w) && !ASSIGN.test(w));
  return at < 0 ? [] : words.slice(at);
};
const operands = (rest: readonly string[]): readonly string[] => rest.filter((w) => !w.startsWith('-'));
/** Words that are no flag and no flag's value: ffmpeg's outputs, its inputs (after `-i`) left out. */
const unflagged = (rest: readonly string[]): readonly string[] => rest.filter((w, i) => !w.startsWith('-') && !(rest[i - 1] ?? '').startsWith('-'));
/** A number: a size, a count, an angle — never a place. */
const NUMBER = /^[\d.]+$/u;
const valueOf = (rest: readonly string[], flag: string): readonly string[] => { const at = rest.indexOf(flag); return at < 0 ? [] : [rest[at + 1] ?? '']; };

/** What each program that loses a file aims at: what it deletes, moves away, or writes over. Any other: the folder it runs in. */
const AIMS: Readonly<Record<string, (rest: readonly string[]) => readonly string[]>> = {
  find: (rest) => { const starts = rest.slice(0, Math.max(0, rest.findIndex((w) => /^[-(!]/u.test(w)))); return starts.length === 0 ? ['.'] : starts; },
  cp: (rest) => operands(rest).slice(-1),
  ln: (rest) => operands(rest).slice(-1),
  dd: (rest) => rest.filter((w) => w.startsWith('of=')).map((w) => w.slice('of='.length)),
  // A size, an angle or a property's name is no place sips writes: only its files, or its `--out`.
  sips: (rest) => { const out = [...valueOf(rest, '-o'), ...valueOf(rest, '--out')]; return out.length > 0 ? out : operands(rest).filter((w) => !NUMBER.test(w)); },
  // A stash lies in git's store, which no copy of the project holds.
  git: (rest) => { const [dir = '.'] = valueOf(rest, '-C'); return [rest.includes('stash') ? `${dir}/.git` : dir]; },
  ffmpeg: unflagged,
  unzip: (rest) => { const to = valueOf(rest, '-d'); return to.length > 0 ? to : ['.']; },
};
const DELETES: ReadonlySet<string> = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'truncate', 'mogrify', 'rsync', 'trash', 'mv', 'tee', 'perl', 'sed']);
const aimsOf = (words: readonly string[]): readonly string[] => {
  const [head = '', ...rest] = words;
  const program = programOf(head);
  const aim = AIMS[program];
  if (aim !== undefined) return aim(rest);
  return DELETES.has(program) ? operands(rest) : ['.'];
};

/** **A variable the line sets only to flags** (the fifth 17-job matrix's dzresize: `case "$f" in *.jpg) q="-q:v 2";; *)
 *  q="";; esac; ffmpeg … $q … "$TMPDIR/out/$f"` was read as writing over a place `$q` could not be placed in): each
 *  `name=value` on the line is flags holding no place (no `=`, no `/`) and numbers, or nothing, and no other word of
 *  the line names it (`for q in`, `read q`). Its expansion is flags, never a place. One the line does not set is read
 *  as before. */
const ASSIGNED = /^([A-Za-z_]\w*)=([\s\S]*)$/u;
const EXPANDED = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/u;
const flagsOnly = (value: string): boolean => shellWords(value).every((w) => (w.startsWith('-') && !/[=/]/u.test(w)) || NUMBER.test(w));
const flagVariables = (command: string): ReadonlySet<string> => {
  const words = shellWords(command);
  const set = new Map<string, boolean>();
  for (const w of words) { const m = ASSIGNED.exec(w); if (m?.[1] !== undefined) set.set(m[1], (set.get(m[1]) ?? true) && flagsOnly(m[2] ?? '')); }
  return new Set([...set].filter(([name, flags]) => flags && !words.includes(name)).map(([name]) => name));
};
const flagsIn = (flags: ReadonlySet<string>) => (word: string): boolean => { const m = EXPANDED.exec(word); return flags.has(m?.[1] ?? m?.[2] ?? ''); };

/** **Variables the line sets that place a word** (the sixth 17-job matrix: `P=/private/tmp/…/dzpptx; cd "$TMPDIR" && …`
 *  and `for f in clip1 clip2 clip3; do ffmpeg -y … $f.wav` were read as aiming at no place). One set once on the line to
 *  a plain path, `$TMPDIR` first or not (`P=/private/tmp/x`, `D="$TMPDIR/build"`), stands for that path; a loop's over
 *  plain names (`for f in clip1 clip2`, `for f in *.jpg`) for its first, since none holds a `/` and so every one lies in
 *  the same folder. One set twice, read (`read f`), or set to anything else is read as before. */
const PLAIN = /^(?:\$\{?(?:TMPDIR|TMP|TEMP)\}?(?=\/|$))?[^\s'"`$*?[\]{}~;&|<>()\\]*$/u;
const NAME_ONLY = /^[^\s'"`$/\\;&|<>()]+$/u;
const FOR_LIST = /\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n]*)/gu;
type Sets = ReadonlyMap<string, readonly string[]>;
const setsOf = (words: readonly string[]): Sets => {
  const sets = new Map<string, string[]>();
  for (const w of words) { const m = ASSIGNED.exec(w); if (m?.[1] !== undefined) sets.set(m[1], [...(sets.get(m[1]) ?? []), m[2] ?? '']); }
  return sets;
};
const bareIn = (words: readonly string[], name: string): number => words.filter((w) => w === name).length;
const plainName = (v: string): boolean => NAME_ONLY.test(v) && v !== '.' && v !== '..';
/** Each name set once to a plain path, and named nowhere else. */
const setOnce = (words: readonly string[], sets: Sets): readonly (readonly [string, string])[] =>
  [...sets].flatMap(([name, values]) => { const [value = ''] = values; return values.length === 1 && value !== '' && PLAIN.test(value) && bareIn(words, name) === 0 ? [[name, value] as const] : []; });
/** Each loop's name over plain names, set nowhere else, and its first. */
const loopedOver = (command: string, words: readonly string[], sets: Sets): readonly (readonly [string, string])[] =>
  [...command.matchAll(FOR_LIST)].flatMap((m) => {
    const name = m[1] ?? '';
    const values = shellWords((m[2] ?? '').split(/\bdo\b/u)[0] ?? '');
    return !sets.has(name) && bareIn(words, name) === 1 && values.length > 0 && values.every(plainName) ? [[name, values[0] ?? ''] as const] : [];
  });
const lineVariables = (command: string): ReadonlyMap<string, string> => {
  const words = shellWords(command);
  const sets = setsOf(words);
  return new Map([...setOnce(words, sets), ...loopedOver(command, words, sets)]);
};
/** A segment with each such variable written out as the shell will have it. */
const spelledOut = (vars: ReadonlyMap<string, string>) => (one: string): string =>
  vars.size === 0 ? one : one.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/gu, (all: string, braced?: string, plain?: string) => vars.get(braced ?? plain ?? '') ?? all);

/** The turn's temp folder as a line names it (`turn-scratch.ts scratchEnv`): `$TMPDIR`, `${TMPDIR}`, `${TMPDIR:-/tmp}`. */
const TEMP_SAID = /^(?:\$(?:TMPDIR|TMP|TEMP)\b|\$\{(?:TMPDIR|TMP|TEMP)(?::?-[^}]*)?\})(?=\/|$)/u;
/** `~` and `$HOME` as the home, and the turn's temp folder where it has one; a word holding any other expansion is
 *  placed by the folder written before it (`/tmp/x/f_$t.jpg` is in `/tmp/x`), and one with none written is placed
 *  nowhere (null). */
const placed = (word: string, base: string | null, temp?: string): string | null => {
  const named = temp === undefined ? word : word.replace(TEMP_SAID, temp);
  const home = named.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u, homedir());
  const cut = home.indexOf('$');
  const fixed = cut < 0 ? home : home.slice(0, cut).endsWith('/') ? home.slice(0, cut) : dirname(home.slice(0, cut));
  if (cut === 0) return null;
  if (fixed.startsWith('/')) return resolve(fixed);
  return base === null ? null : resolve(base, fixed);
};
/** What a line makes: the folders `mkdir` makes, the files `touch` and a `>` make. */
const MADE_BY: ReadonlySet<string> = new Set(['mkdir', 'touch']);
/** A redirect and its word, quoted or not: `>`, `>>`, `>|` (which writes over a file `noclobber` keeps). */
const REDIRECT = /(>>?\|?)\s*("(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|<>()'"]+)/gu;
/** What is at a path now: a file a `>` writes over; nothing, what a line makes — the turn's own. */
const kindAt = async (path: string): Promise<'file' | 'other' | null> => {
  const s = await tryCatch(() => lstat(path));
  return !s.ok ? null : s.value.isFile() ? 'file' : 'other';
};

/** Where a `cd` leaves the line: its folder, the home with none named — or no place it can read where the `cd` may not
 *  run, or may fail with the line going on (`a || cd x`, `cd x; rm *`), or goes back (`cd -`). */
const movedTo = (words: readonly string[], base: string | null, o: { readonly temp?: string; readonly sure: boolean }): string | null => {
  const to = operands(words.slice(1))[0];
  if (!o.sure || words[1] === '-') return null;
  return to === undefined ? homedir() : placed(to, base, o.temp);
};
/** What one segment makes — what `mkdir`, `touch` and a `>` name that is not there yet (`mkdir -p` of a folder that is
 *  there makes nothing of the turn's own, nor does `2>/dev/null`) — and the files its `>` writes over. */
const madeBy = async (one: string, words: readonly string[], base: string | null, temp?: string): Promise<{ readonly made: readonly string[]; readonly over: readonly string[] }> => {
  const at = (w: string): readonly string[] => { const p = placed(w, base, temp); return p === null ? [] : [p]; };
  const sent = await Promise.all([...one.matchAll(REDIRECT)].filter((m) => !SINKS.has(shellWords(m[2] ?? '')[0] ?? '')).flatMap((m) => at(shellWords(m[2] ?? '')[0] ?? '').map(async (p) => ({ p, writes: m[1] !== '>>', kind: await kindAt(p) }))));
  const named = MADE_BY.has(programOf(words[0] ?? '')) ? await Promise.all(operands(words.slice(1)).flatMap(at).map(async (p) => ({ p, kind: await kindAt(p) }))) : [];
  return { made: [...sent, ...named].filter((x) => x.kind === null).map((x) => x.p), over: sent.filter((x) => x.writes && x.kind === 'file').map((x) => x.p) };
};

/** The split keeps its separators: a segment, then the separator after it. */
const SEGMENT_AND_SEPARATOR = 2;
/** A line's segments, each with the separators before and after it, as `shell-line.ts segmentsOf` cuts them. */
const piecesOf = (command: string): readonly { readonly one: string; readonly before: string; readonly after: string }[] => {
  const parts = command.replace(FD_SENT, ' ').replaceAll('$(', ';').replaceAll('`', ';').replaceAll(')', ' ').split(/([;&|\n\r]+)/u);
  return parts.flatMap((one, i) => (i % SEGMENT_AND_SEPARATOR === 0 ? [{ one, before: parts[i - 1] ?? '', after: parts[i + 1] ?? '' }] : []));
};

/** Whether a `cd` between these separators runs before what follows it, or the line stops: `&&` or nothing on both
 *  sides, or only names set before it. */
const surely = (o: { readonly settled: boolean; readonly before: string; readonly after: string }): boolean => (o.settled || ['', '&&'].includes(o.before.trim())) && ['', '&&'].includes(o.after.trim());

/** The places a line makes and what it aims its losing programs and its `>` over a file at, each as the disk will have
 *  it (null: no place). `temp`, the turn's temp folder, places `$TMPDIR`. */
export const linePlaces = async (cwd: string, command: string, temp?: string): Promise<{ readonly made: readonly string[]; readonly aimed: readonly (string | null)[] }> => {
  let base: string | null = cwd;
  const made: string[] = [], aimed: (string | null)[] = [];
  const flag = flagsIn(flagVariables(command));
  const spell = spelledOut(lineVariables(command));
  // Only names set before it (`S=…; P=…; cd "$TMPDIR" && …`): a `cd` after them runs as surely as one first on the line.
  let settled = true;
  for (const piece of piecesOf(command)) {
    const [one, before, after] = [spell(piece.one), piece.before, piece.after];
    const words = commandWords(one);
    const program = programOf(words[0] ?? '');
    const sure = surely({ settled, before, after });
    settled &&= words.length === 0;
    if (program === 'cd' || program === 'pushd') { base = movedTo(words, base, { ...(temp === undefined ? {} : { temp }), sure }); continue; }
    const by = await madeBy(one, words, base, temp);
    made.push(...by.made);
    aimed.push(...by.over);
    if (await segmentLoses(base ?? cwd, words)) aimed.push(...aimsOf(words).filter((w) => !SINKS.has(w) && !flag(w)).map((w) => placed(w, base, temp)).map((p) => (program === 'rm' && p !== null && onDiskSoFar(p) === onDiskSoFar(cwd) ? null : p)));
  }
  return { made: made.map(onDiskSoFar), aimed: aimed.map((p) => (p === null ? null : onDiskSoFar(p))) };
};

/** Where a line may lose what it aims at, past the project: `own`, the places this turn made (the root of one too), and
 *  `inside`, folders that are the turn's to write in but never to remove whole (its tool caches); `temp` places `$TMPDIR`. */
export type Owned = { readonly own: ReadonlySet<string>; readonly inside?: readonly string[]; readonly temp?: string };
/** Whether everything a line deletes or writes over is the project's, a place made by this line or the turn's own —
 *  never a place it cannot read. */
export const losesOnlyItsOwn = async (cwd: string, command: string, o: Owned): Promise<boolean> => {
  const { made, aimed } = await linePlaces(cwd, command, o.temp);
  const project = onDiskSoFar(cwd);
  const own = [...made, ...o.own];
  const inside = (o.inside ?? []).map(onDiskSoFar);
  // No copy of the project holds its git store (`snapshot.ts skipped`): its history is never a line's own to lose.
  const kept = (p: string): boolean => within(p, project) && !p.slice(project.length).split(sep).includes('.git');
  return aimed.every((p) => p !== null && (kept(p) || own.some((d) => within(p, d)) || inside.some((d) => p !== d && within(p, d))));
};
