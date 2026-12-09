// **What a file Briefy saves is called** (`kept-saved.ts`): the project, what the file is, a film's shape, the day and a
// version — `Spring-Sale_9x16_2026-11-29_v01.mp4` — from the conventions research (MASV's "[Project]_[CutStage]_…_
// [Version###]", PremiumBeat's hyphenated words), and how the versions of one name are found in a folder.
import { basename, extname } from 'node:path';
import type { KeptFile } from '../core/events.js';

const PROJECT_CHARS = 40;
/** A film's shape past this term says less than its size: 21:9 is the widest screen anyone names. */
const SHAPE_TERM = 21;
const VERSION_DIGITS = 2;
/** Words that say how far along a file is, never what it is: a Part of only one of these is left out. */
const STATUS: ReadonlySet<string> = new Set(['final', 'draft', 'new', 'latest', 'output', 'out', 'result', 'render', 'export', 'copy', 'untitled', 'temp', 'tmp']);
/** "Final" is never said in a name at all — the folder says it (PremiumBeat: "NEVER use the word "final""). */
const FINAL = /^final\d*$/iu;
/** What cannot be seen or is not text, as `core/task-name.ts` drops it. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
/** What a file of a take is called but for its day and version: the project, what it is, a film's shape — and its extension. */
export type Stem = { readonly stem: string; readonly ext: string };

/** A name's words: every run of what is not a letter or a digit, in any script, one `-`; none at either end. */
const wordsOf = (said: string): string => said.normalize('NFC').replace(INVISIBLE, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/gu, '');
const sansFinal = (said: string): string => wordsOf(said).split('-').filter((word) => !FINAL.test(word)).join('-');
/** The project's own name, the folder's, on every file of it, so each take sorts together; "Briefy" where none is left. */
export const projectOf = (root: string): string => {
  // Cut between letters as a reader sees them, never inside one (a letter and its accent, a pair of halves).
  const name = Array.from(new Intl.Segmenter().segment(wordsOf(basename(root))), (part) => part.segment).slice(0, PROJECT_CHARS).join('').replace(/-$/u, '');
  return name === '' ? 'Briefy' : name;
};
/** What the file is, by its own name: left out where that only says how far along it is, or is only a number. */
const partOf = (path: string): string => {
  const part = sansFinal(basename(path, extname(path)));
  return STATUS.has(part.toLowerCase()) || /^\p{N}*$/u.test(part) ? '' : part;
};
const whole = (n: number): boolean => Number.isInteger(n) && n > 0;
const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
/** A film's shape in its lowest terms, from the size Briefy measured itself (`kept-facts.ts`): 1080×1920 is 9x16 whatever
 *  the pixels, since sizes differ where 9:16 holds. Past 21 a term says less than the size, so the size is said. */
const shapeOf = (facts: KeptFile['facts']): string => {
  if (facts === undefined || !('width' in facts) || !whole(facts.width) || !whole(facts.height)) return '';
  const d = gcd(facts.width, facts.height), [w, h] = [facts.width / d, facts.height / d];
  return w > SHAPE_TERM || h > SHAPE_TERM ? `${String(facts.width)}x${String(facts.height)}` : `${String(w)}x${String(h)}`;
};
const extOf = (path: string): string => {
  const ext = extname(path).slice(1).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return ext === '' ? '' : `.${ext}`;
};
const stemOf = (project: string, file: KeptFile, part: string): Stem => ({ stem: [project, part, shapeOf(file.facts)].filter((one) => one !== '').join('_'), ext: extOf(file.path) });
/** Each file of one take with its stem: two that would share a name are told apart by their paths instead. */
export const stemsOf = (project: string, files: readonly KeptFile[]): readonly { readonly file: KeptFile; readonly stem: Stem }[] => {
  const plain = files.map((file) => ({ file, stem: stemOf(project, file, partOf(file.path)) }));
  const key = (s: Stem): string => `${s.stem}${s.ext}`.toLowerCase();
  return plain.map(({ file, stem }) => ({ file, stem: plain.filter((other) => key(other.stem) === key(stem)).length > 1 ? stemOf(project, file, sansFinal(file.path.slice(0, file.path.length - extname(file.path).length))) : stem }));
};
export const nameOf = (s: Stem, day: string, version: number): string => `${s.stem}_${day}_v${String(version).padStart(VERSION_DIGITS, '0')}${s.ext}`;
const literal = (said: string): string => said.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');
/** The versions of a stem in a folder, of any day and either letter case: the next is the highest of both rooms plus one. */
export const familyOf = (names: readonly string[], s: Stem): readonly { readonly name: string; readonly version: number }[] => {
  const shape = new RegExp(`^${literal(s.stem)}_\\d{4}-\\d{2}-\\d{2}_v(\\d{2,})${literal(s.ext)}$`, 'iu');
  return names.flatMap((name) => {
    const found = shape.exec(name);
    return found === null ? [] : [{ name, version: Number(found[1] ?? 0) }];
  });
};
