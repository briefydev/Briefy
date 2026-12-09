// **Briefy measures a kept workbook, deck and PDF itself** (`kept-facts.ts`), as it does a film: by the tool that reads
// the kind, run on Briefy's own copy in that copy's room (`kept-probe.ts`). A worker that builds a spreadsheet says it
// is done whatever it built — on a public test of agents building business models, 44% of the wrong numbers came from
// reading an input wrong, and a run that ends without an error proves a file was written, not that its formulas hold.
//
// What is counted is what the file stores, by the tools every Mac and most Linux machines carry:
//  · a workbook (`.xlsx`, `.xlsm`): its sheets, its formulas, the cells that hold an error (`#DIV/0!`, `#REF!`…), and
//    the formulas stored with no worked-out value — a program that opens the file works those out itself, so Briefy
//    cannot say what they come to, and a declaration of its errors is then not met;
//  · a deck (`.pptx`): its slides;
//  · a PDF: its pages, and a sheet of them — what stands in for leafing through it.
//
// Nothing here opens the file in an office program: none runs in the jail on macOS, where it needs the window server.
// So a deck's slides are counted and not drawn; a deck built as a PDF is drawn.
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { KeptFacts } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { Probe } from './kept-facts.js';

type Read = Promise<Result<KeptFacts, string>>;
type Pages = Extract<KeptFacts, { readonly pages: number }>;

const firstLine = (text: string): string => text.split('\n').find((line) => line.trim() !== '')?.trim() ?? 'it printed nothing';
/** The shell's own word for a program that is not on this machine, as `sh`, `bash` and `dash` say it. */
const missing = (program: string, said: string): boolean => new RegExp(String.raw`${program}: (?:command )?not found`, 'u').test(said);
/** Why a reader gave no measures: it is not on this machine, or the file is not of its kind — in the reader's own first
 *  words, or in `why` where those name nothing (`unzip` begins with the file's path). The copy is said by its name
 *  alone: its path is under Briefy's home, and a check's evidence travels to every client. */
export const unread = (o: { readonly program: string; readonly kind: string; readonly file: string; readonly why?: string }, said: string): string =>
  missing(o.program, said) ? `could not be measured: ${o.program} is not installed` : `does not read as ${o.kind}: ${o.why ?? firstLine(said.replaceAll(o.file, basename(o.file)))}`;
/** What `unzip` says of a file that is no zip begins with that file's path and goes on for lines. */
const NO_ZIP = 'unzip could not open it';

/** **A workbook's cells, counted in the jail** — a sheet's XML can run to hundreds of megabytes, and what a measuring
 *  program prints is cut at a few (`check-lane.ts`), so the counting is done there and five numbers come back: its
 *  sheets, the sheets whose cells were found, its formulas, its cells in error, its formulas with no stored value.
 *  The sheets are read once, a tag to a line, so a sheet written as one line of any length is counted in a few
 *  kilobytes of memory. The tools are the system's own, by a PATH of the system's folders alone: never one a worker
 *  could have planted. */
const BOOK = String.raw`PATH=/usr/bin:/bin; export PATH
command -v unzip >/dev/null || { echo 'unzip: not found' >&2; exit 127; }
names=$(unzip -Z1 "$1") || exit 2
sheets=$(printf '%s\n' "$names" | grep -cE '^xl/worksheets/[^/]+\.xml$')
unzip -p "$1" 'xl/worksheets/*.xml' | tr '\n\r' '  ' | tr '>' '\n' | awk -v sheets="$sheets" '
  { at = match($0, /<[^<]*$/); tag = at ? substr($0, at) : "" }
  tag ~ /^<sheetData( |\/|$)/ { found++ }
  tag ~ /^<c( |$)/ && tag !~ /\/$/ { cell = 1; f = 0; v = 0; if (tag ~ / t="e"/) errors++ }
  tag ~ /^<f( |\/|$)/ { formulas++; f = 1 }
  tag ~ /^<(v|is)( |$)/ { v = 1 }
  tag == "</c" { if (cell && f && !v) unworked++; cell = 0 }
  END { print sheets + 0, found + 0, formulas + 0, errors + 0, unworked + 0 }'`;
const count = z.number().int().min(0);
const counted = z.tuple([count, count, count, count, count]);

/** A workbook's measures — or why it has none: no `unzip` here, a file that is no workbook, one whose sheets are
 *  written in a way the count does not read (every sheet has its cells under one `sheetData`; a count that finds
 *  fewer would call a full sheet empty). */
export const bookOf = async (probe: Probe, file: string): Read => {
  const ran = await probe('sh', ['-c', BOOK, 'sh', file], { dir: dirname(file), film: file });
  if (!ran.ok) return err(unread({ program: 'unzip', kind: 'a workbook', file, why: NO_ZIP }, ran.said));
  const numbers = counted.safeParse(ran.out.trim().split(/\s+/u).map(Number));
  if (!numbers.success) return err('could not be measured: its cells could not be counted');
  const [sheets, found, formulas, errors, unworked] = numbers.data;
  if (sheets === 0) return err('does not read as a workbook: it holds no sheet');
  return found === sheets ? ok({ sheets, formulas, errors, unworked }) : err('could not be measured: its sheets are written in a way Briefy does not read');
};

const SLIDE = /^ppt\/slides\/slide\d+\.xml$/u;
/** A deck's slides, counted off the list of what the file holds. */
export const deckOf = async (probe: Probe, file: string): Read => {
  const ran = await probe('unzip', ['-Z1', file], { dir: dirname(file), film: file });
  if (!ran.ok) return err(unread({ program: 'unzip', kind: 'a deck', file, why: NO_ZIP }, ran.said));
  const slides = ran.out.split('\n').filter((name) => SLIDE.test(name.trim())).length;
  return slides === 0 ? err('does not read as a deck: it holds no slide') : ok({ slides });
};

const PAGES = /^Pages:\s+(\d+)\s*$/mu;
/** A PDF's pages, as `pdfinfo` counts them. */
export const pagesOf = async (probe: Probe, file: string): Read => {
  const ran = await probe('pdfinfo', [file], { dir: dirname(file), film: file });
  if (!ran.ok) return err(unread({ program: 'pdfinfo', kind: 'a PDF', file }, ran.said));
  const pages = Number(PAGES.exec(ran.out)?.[1] ?? Number.NaN);
  return Number.isInteger(pages) && pages > 0 ? ok({ pages }) : err('could not be measured: pdfinfo did not answer as it is asked to');
};

/** The most pages a sheet shows, five to a row at most; each drawn this long on its longer side. A first look, not
 *  the document: a long one's later pages are not on it. */
const SHOWN_SIDE_MAX = 5;
const PAGE_SIDE = 480;

/** **A sheet of a PDF's pages, drawn from the stored copy into `to`**: its first pages in order, as many to a row as
 *  makes the sheet near square. `pdftoppm` draws each page and names it by its number, as wide as the document's
 *  last page number is long; `ffmpeg` lays them out, a place with no page left grey. False where either is not there,
 *  or the pages differ in size. */
export const pagesSheet = async (probe: Probe, o: { readonly file: string; readonly to: string }, facts: Pages): Promise<boolean> => {
  const at = { dir: dirname(o.file), film: o.file };
  const shown = Math.min(facts.pages, SHOWN_SIDE_MAX * SHOWN_SIDE_MAX);
  const side = Math.ceil(Math.sqrt(shown));
  const drawn = await probe('pdftoppm', ['-png', '-scale-to', String(PAGE_SIDE), '-l', String(shown), o.file, join(at.dir, 'page')], at);
  if (!drawn.ok) return false;
  const numbered = join(at.dir, `page-%0${String(String(facts.pages).length)}d.png`);
  return (await probe('ffmpeg', ['-v', 'error', '-y', '-start_number', '1', '-i', numbered, '-vf', `tile=${String(side)}x${String(Math.ceil(shown / side))}:color=gray`, '-frames:v', '1', o.to], at)).ok;
};
