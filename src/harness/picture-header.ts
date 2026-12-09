// What a picture is, and how large it says it is, read from its first bytes alone (`task-image.ts`). A few hundred bytes
// can declare a canvas of gigabytes, so the size is read here, with nothing decoded, before any program is given it. A
// header this does not follow has no size, and a picture of no known size is refused.
import { BEGINS, starts } from './sent-pictures.js';

export type Kind = 'png' | 'jpeg' | 'gif' | 'webp' | 'heic';
export type Size = { readonly width: number; readonly height: number };

/** Every kind says what it is in its first twelve bytes. */
const HEAD_BYTES = 12;
/** HEIC is a box file: a box is its length, then its name; the first is `ftyp`, then the brand. */
const HEIC_BRANDS: ReadonlySet<string> = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);
const NAME_AT = 4;
const BODY_AT = 8;

/** The four letters at a place, which is how PNG, WEBP and HEIC name their parts. */
const named = (bytes: Buffer, at: number): string => bytes.toString('latin1', at, at + NAME_AT);

/** What the file is by how it begins, never by its name: a script named `shot.png` is not a picture. */
export const kindOf = (bytes: Buffer): Kind | null => {
  if (starts(bytes, BEGINS['image/png'])) return 'png';
  if (starts(bytes, BEGINS['image/jpeg'])) return 'jpeg';
  if (named(bytes, 0) === 'GIF8') return 'gif';
  if (named(bytes, 0) === 'RIFF' && named(bytes, BODY_AT) === 'WEBP') return 'webp';
  return named(bytes, NAME_AT) === 'ftyp' && HEIC_BRANDS.has(named(bytes, BODY_AT)) ? 'heic' : null;
};

const PNG_WIDTH_AT = 16;
const PNG_HEIGHT_AT = 20;
const pngSize = (bytes: Buffer): Size | null => (named(bytes, HEAD_BYTES) === 'IHDR' ? { width: bytes.readUInt32BE(PNG_WIDTH_AT), height: bytes.readUInt32BE(PNG_HEIGHT_AT) } : null);

const GIF_WIDTH_AT = 6;
const GIF_HEIGHT_AT = 8;
const gifSize = (bytes: Buffer): Size => ({ width: bytes.readUInt16LE(GIF_WIDTH_AT), height: bytes.readUInt16LE(GIF_HEIGHT_AT) });

const JPEG_MARK = 0xff;
/** The JPEG segments that open a frame, and so hold its size; the three left out of the run are tables. */
const JPEG_FRAME_FROM = 0xc0;
const JPEG_FRAME_TO = 0xcf;
const JPEG_HUFFMAN = 0xc4;
const JPEG_RESERVED = 0xc8;
const JPEG_ARITHMETIC = 0xcc;
const JPEG_TABLES: ReadonlySet<number> = new Set([JPEG_HUFFMAN, JPEG_RESERVED, JPEG_ARITHMETIC]);
/** Marks that stand alone, with no length after them, and the one that opens the scan: none comes before a frame in
 *  a real file, and one walked as a segment would hide the true frame behind a made-up one. */
const JPEG_ALONE_FROM = 0xd0;
const JPEG_ALONE_TO = 0xda;
/** A segment begins with two bytes that name it; the file begins with two that say it is a JPEG. */
const JPEG_NAME_BYTES = 2;
const JPEG_HEIGHT_AT = 5;
const JPEG_WIDTH_AT = 7;

const isFrame = (mark: number): boolean => mark >= JPEG_FRAME_FROM && mark <= JPEG_FRAME_TO && !JPEG_TABLES.has(mark);
const isAlone = (mark: number): boolean => mark < JPEG_FRAME_FROM || (mark >= JPEG_ALONE_FROM && mark <= JPEG_ALONE_TO);

/** A JPEG's size: its segments walked, each by its own length, to the one that opens the frame. */
const jpegSize = (bytes: Buffer): Size | null => {
  let at = JPEG_NAME_BYTES;
  while (bytes[at] === JPEG_MARK) {
    const mark = bytes.readUInt8(at + 1);
    if (isFrame(mark)) return { height: bytes.readUInt16BE(at + JPEG_HEIGHT_AT), width: bytes.readUInt16BE(at + JPEG_WIDTH_AT) };
    if (isAlone(mark)) return null;
    // A mark may be padded with more of its own first byte.
    at += mark === JPEG_MARK ? 1 : JPEG_NAME_BYTES + bytes.readUInt16BE(at + JPEG_NAME_BYTES);
  }
  return null;
};

const WEBP_WIDE_WIDTH_AT = 24;
const WEBP_WIDE_HEIGHT_AT = 27;
const WEBP_WIDE_BYTES = 3;
const WEBP_PACKED_AT = 21;
const WEBP_LOSSY_WIDTH_AT = 26;
const WEBP_LOSSY_HEIGHT_AT = 28;
/** A side is fourteen bits in the two older kinds of WEBP. */
const SIDE_BITS = 14;
const SIDE_MASK = 0x3fff;

/** A WEBP's size, by which of the three kinds its first chunk is. */
const webpSize = (bytes: Buffer): Size | null => {
  const chunk = named(bytes, HEAD_BYTES);
  if (chunk === 'VP8X') return { width: bytes.readUIntLE(WEBP_WIDE_WIDTH_AT, WEBP_WIDE_BYTES) + 1, height: bytes.readUIntLE(WEBP_WIDE_HEIGHT_AT, WEBP_WIDE_BYTES) + 1 };
  if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(WEBP_LOSSY_WIDTH_AT) & SIDE_MASK, height: bytes.readUInt16LE(WEBP_LOSSY_HEIGHT_AT) & SIDE_MASK };
  if (chunk !== 'VP8L') return null;
  const packed = bytes.readUInt32LE(WEBP_PACKED_AT);
  return { width: (packed & SIDE_MASK) + 1, height: ((packed >>> SIDE_BITS) & SIDE_MASK) + 1 };
};

const ISPE_WIDTH_AT = 8;
const ISPE_HEIGHT_AT = 12;

/** The largest picture a HEIC's `meta` box names: a tiled one names each tile's size and the whole's. */
const largestIn = (meta: Buffer): Size | null => {
  let largest: Size | null = null;
  for (let at = meta.indexOf('ispe'); at >= 0; at = meta.indexOf('ispe', at + NAME_AT)) {
    const size = { width: meta.readUInt32BE(at + ISPE_WIDTH_AT), height: meta.readUInt32BE(at + ISPE_HEIGHT_AT) };
    if (largest === null || size.width * size.height > largest.width * largest.height) largest = size;
  }
  return largest;
};

/** A HEIC's size: its outer boxes walked by their lengths to `meta`. A box of the rarer lengths (to the end of the
 *  file, or past four bytes) is not followed. */
const heicSize = (bytes: Buffer): Size | null => {
  let at = 0;
  while (at + BODY_AT <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    if (length < BODY_AT) return null;
    if (named(bytes, at + NAME_AT) === 'meta') return largestIn(bytes.subarray(at, at + length));
    at += length;
  }
  return null;
};

const SIZES: Readonly<Record<Kind, (bytes: Buffer) => Size | null>> = { png: pngSize, jpeg: jpegSize, gif: gifSize, webp: webpSize, heic: heicSize };

/** The size a picture says it is, or null when its header does not say: cut short, or not one this follows. */
export const sizeOf = (bytes: Buffer, kind: Kind): Size | null => {
  try {
    const size = SIZES[kind](bytes);
    return size !== null && size.width > 0 && size.height > 0 ? size : null;
  } catch {
    // A read past the end: the header is cut short.
    return null;
  }
};
