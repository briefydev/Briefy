// **Briefy measures a kept file itself.** A worker that renders a video says it is done whatever it rendered: on a
// public test of video-editing agents, 93% of runs claimed full success, 95.5% of the ones that failed a test among
// them. A green render proves a file was written, not that it is the film that was asked for. So a kept file is read
// by the tool that reads its kind — a video by `ffprobe` — and what it is declared to be in `.briefy.json` is held
// against those numbers. A miss is said in the file's own numbers: `is 10.0 s, where it is declared 2.5 to 3.5 s`.
//
// What is read is the copy Briefy made, the bytes its fingerprint names, never the checkout's file a second time:
// a file measured in one place and stored from another could be two files (the review of this change, 2026-11-28).
// The reader runs in a jail of that copy's own room, where it may read the copy and never write it
// (`kept-probe.ts`), never in the daemon.
// Nothing here watches the film: whether it is a good one is a reviewer's and the owner's to say.
// A workbook, a deck and a PDF are read the same way by their own tools (`kept-office.ts`).
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { KeptFacts } from '../core/events.js';
import type { DeclaredKeep } from '../core/prefer.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { plural, secondsSaid, soundSaid } from '../core/words.js';
import { bookOf, deckOf, pagesOf, pagesSheet, unread } from './kept-office.js';

/** One program run in a room of its own: it may write in `dir` and read `film` there, and never write `film`. Whether
 *  it ended well, what it printed on stdout — its answer — and everything it said, for the words of a failure. */
export type Probe = (program: string, args: readonly string[], at: { readonly dir: string; readonly film: string }) => Promise<{ readonly ok: boolean; readonly out: string; readonly said: string }>;

type Film = Extract<KeptFacts, { readonly sound: boolean }>;
type Read = (probe: Probe, file: string) => Promise<Result<KeptFacts, string>>;
const MEASURES = ['seconds', 'width', 'height', 'sound', 'sheets', 'formulas', 'errors', 'slides', 'pages'] as const;
type Measure = (typeof MEASURES)[number];

/** The measures a declaration asks for. */
const askedOf = (keep: DeclaredKeep): readonly Measure[] => MEASURES.filter((measure) => keep[measure] !== undefined);
/** Whether a declaration says anything a measure must meet. */
export const declaresMeasures = (keep: DeclaredKeep): boolean => askedOf(keep).length > 0;

const READER = 'ffprobe';
const READ = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '--'];
/** A length as `ffprobe` writes one — a number in a string — or none: a recording cut while still open says `N/A`,
 *  or leaves it out. */
const length = z.preprocess((said) => { const seconds = Number(said); return said === undefined || !Number.isFinite(seconds) ? undefined : seconds; }, z.number().optional());
const read = z.object({ format: z.object({ duration: length }), streams: z.array(z.object({ codec_type: z.string(), width: z.number().optional(), height: z.number().optional(), duration: length })) });

/** The film's length: the file's own, else its longest track's, else none written. */
const secondsOf = (said: z.infer<typeof read>): number | null => {
  const tracks = said.streams.flatMap((stream) => (stream.duration === undefined ? [] : [stream.duration]));
  return said.format.duration ?? (tracks.length === 0 ? null : Math.max(...tracks));
};

/** A video's measures, read by `ffprobe` through `probe` — or why it has none: no reader on this machine, a file that
 *  does not read as a video, one with no picture in it. */
const filmOf: Read = async (probe, file) => {
  const ran = await probe(READER, [...READ, file], { dir: dirname(file), film: file });
  if (!ran.ok) return err(unread({ program: READER, kind: 'a video', file }, ran.said));
  const json = attempt((): unknown => JSON.parse(ran.out));
  const said = json.ok ? read.safeParse(json.value) : null;
  if (said?.success !== true) return err(`could not be measured: ${READER} did not answer as it is asked to`);
  const picture = said.data.streams.find((stream) => stream.codec_type === 'video' && stream.width !== undefined && stream.height !== undefined);
  if (picture?.width === undefined || picture.height === undefined) return err('holds no picture');
  return ok({ seconds: secondsOf(said.data), width: picture.width, height: picture.height, sound: said.data.streams.some((stream) => stream.codec_type === 'audio') });
};

/** The kinds of file Briefy measures, by how a name ends: the measures each has, and its reader. */
const KINDS: readonly { readonly named: RegExp; readonly has: readonly Measure[]; readonly read: Read }[] = [
  { named: /\.(?:mp4|m4v|mov|webm|mkv)$/iu, has: ['seconds', 'width', 'height', 'sound'], read: filmOf },
  { named: /\.xls[xm]$/iu, has: ['sheets', 'formulas', 'errors'], read: bookOf },
  { named: /\.pptx$/iu, has: ['slides'], read: deckOf },
  { named: /\.pdf$/iu, has: ['pages'], read: pagesOf },
];
const kindOf = (path: string): (typeof KINDS)[number] | undefined => KINDS.find((kind) => kind.named.test(path));
/** Whether Briefy has a measure for this kind of file. */
export const measurable = (path: string): boolean => kindOf(path) !== undefined;
/** Whether every measure a declaration asks is one its kind of file has: a deck has no length, a film no slides. */
export const measuresFit = (keep: DeclaredKeep): boolean => askedOf(keep).every((measure) => kindOf(keep.file)?.has.includes(measure) === true);

/** A file's measures, read by its kind's own tool through `probe` — or why it has none. */
export const factsOf = async (probe: Probe, file: string): Promise<Result<KeptFacts, string>> => (await kindOf(file)?.read(probe, file)) ?? err('is of a kind Briefy does not measure');

const differs = <T>(value: T, declared: T | undefined): boolean => declared !== undefined && value !== declared;

/** A film's length against the span it is declared to fall in: said in its own number, or that it has none written. */
const lengthMiss = (seconds: number | null, span: readonly [number, number] | undefined): readonly string[] => {
  if (span === undefined || (seconds !== null && seconds >= span[0] && seconds <= span[1])) return [];
  return [`${seconds === null ? 'has no length written in it' : `is ${secondsSaid(seconds)}`}, where it is declared ${String(span[0])} to ${String(span[1])} s`];
};

/** A count against what it is declared to be — that number, or a span it falls in — said in its own number. */
const countMiss = (count: number, declared: number | readonly [number, number] | undefined, one: string): readonly string[] => {
  const [from, to] = typeof declared === 'number' ? [declared, declared] : declared ?? [count, count];
  return count >= from && count <= to ? [] : [`has ${plural(count, one)}, where it is declared ${from === to ? String(from) : `${String(from)} to ${String(to)}`}`];
};

/** A workbook's counts against its declaration. Errors are declared of the values the file stores: with a formula
 *  stored unworked, the program that opens it decides what it comes to, and the declaration is not met. */
const bookMisses = (book: Extract<KeptFacts, { readonly sheets: number }>, keep: DeclaredKeep): readonly string[] => [
  ...countMiss(book.sheets, keep.sheets, 'sheet'),
  ...countMiss(book.formulas, keep.formulas, 'formula'),
  ...(keep.errors !== undefined && book.unworked > 0 ? [`has ${plural(book.unworked, 'formula')} with no worked-out value, so its errors cannot be counted`] : countMiss(book.errors, keep.errors, 'error')),
];

/** A film's measures against its declaration. */
const filmMisses = (facts: Film, keep: DeclaredKeep): readonly string[] => {
  const each: readonly (readonly [boolean, string])[] = [
    [differs(facts.width, keep.width), `is ${String(facts.width)} wide, where it is declared ${String(keep.width)}`],
    [differs(facts.height, keep.height), `is ${String(facts.height)} high, where it is declared ${String(keep.height)}`],
    [differs(facts.sound, keep.sound), `has ${soundSaid(facts)}, where it is declared to have ${soundSaid({ sound: keep.sound === true })}`],
  ];
  return [...lengthMiss(facts.seconds, keep.seconds), ...each.filter(([missed]) => missed).map(([, said]) => said)];
};

/** Where a file's measures leave what it is declared to be, each in its own numbers; none where they meet it. */
export const missesOf = (facts: KeptFacts, keep: DeclaredKeep): readonly string[] => {
  if ('sheets' in facts) return bookMisses(facts, keep);
  if ('slides' in facts) return countMiss(facts.slides, keep.slides, 'slide');
  return 'pages' in facts ? countMiss(facts.pages, keep.pages, 'page') : filmMisses(facts, keep);
};

/** The sheet's name, beside the film it is of. */
export const SHEET = 'sheet.png';
/** Nine frames, three to a row, each this wide: a sheet a model reads in one look and a person at a glance. A first
 *  cut, not a measurement: a long film's nine frames are far apart. */
const SHEET_SIDE = 3;
const FRAME_WIDTH = 480;

/** **A sheet of the film's frames, made of the stored copy and written beside it**: evenly spread over its length — one
 *  a second where no length is written. What stands in for watching: nobody reviewing a change sits through the film,
 *  and a worker's own check of its render looks for faults, not at the film (the same test of video agents: 5.5% of
 *  what agents fixed after looking was pace, story or shot choice, against 66% of human editors' notes). The path of
 *  the sheet, or null where `ffmpeg` is not there or made none. A PDF's sheet is of its pages (`kept-office.ts`); a
 *  workbook and a deck have none. */
export const sheetOf = async (probe: Probe, file: string, facts: KeptFacts): Promise<string | null> => {
  const to = join(dirname(file), SHEET);
  if ('pages' in facts) return (await pagesSheet(probe, { file, to }, facts)) ? to : null;
  if (!('sound' in facts)) return null;
  const rate = facts.seconds === null || facts.seconds <= 0 ? '1' : `${String(SHEET_SIDE * SHEET_SIDE)}/${String(facts.seconds)}`;
  // `-reinit_filter 0`: a film joined from pieces can change its stream's colour tags mid-film, and ffmpeg then starts
  // its filters afresh and drops the tiles it held — seen live, 2026-11-29: a right six-second cut drew a sheet of its
  // last four seconds, six frames and three black, and read as a wrong film.
  const made = await probe('ffmpeg', ['-v', 'error', '-y', '-reinit_filter', '0', '-i', file, '-vf', `fps=${rate},scale=${String(FRAME_WIDTH)}:-2,tile=${String(SHEET_SIDE)}x${String(SHEET_SIDE)}`, '-frames:v', '1', to], { dir: dirname(file), film: file });
  return made.ok ? to : null;
};
