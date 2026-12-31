// Pictures for a test: as few bytes as `core/picture-kind.ts` reads of one.
import type { WorkerEvent } from './adapter.js';
import { NO_REPORT } from './report.js';
const HEX = 16, WORD = 8, BYTE = 2;
const hexOf = (n: number, digits: number): string => n.toString(HEX).padStart(digits, '0');
/** The PNG signature, then its header chunk's length and name. */
const HEAD = '89504e470d0a1a0a0000000d49484452';
/** Eight bits a channel, colour, and the header's three other bytes and its checksum, left zero. */
const DEPTH_COLOUR_REST = '080200000000000000';
/** The image data chunk's length and name. */
const DATA = '0000000149444154';

/** A still PNG of this size, `mark` its one byte of image data: its signature, header chunk and the start of its data. */
export const stillPng = (width: number, height: number, mark = 0): Buffer =>
  Buffer.from(`${HEAD}${hexOf(width, WORD)}${hexOf(height, WORD)}${DEPTH_COLOUR_REST}${DATA}${hexOf(mark, BYTE)}00000000`, 'hex');

/** The row lines a send said about its pictures, in order. */
export const pictureNotes = (events: readonly WorkerEvent[]): readonly string[] => events.flatMap((e) => (e.type === 'unmodeled' && e.kind === 'pictures' ? [e.text] : []));
/** The errors a send said to the user; a scripted model writes no report, which a send says too and is not counted. */
export const sentErrors = (events: readonly WorkerEvent[]): number => events.filter((e) => e.type === 'error' && e.message !== NO_REPORT).length;
