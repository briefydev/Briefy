// What a picture file is, read from its own bytes, never its name: its kind, its size from its header, and whether it
// moves. A vendor refuses a request whose picture it cannot read, and the refused block stays in its conversation.
import { attempt } from './result.js';

export type PictureKind = 'image/png' | 'image/jpeg' | 'image/webp';
export type PictureFacts = { readonly kind: PictureKind; readonly width: number; readonly height: number };

const PNG_MAGIC = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG_MAGIC = Buffer.from('ffd8ff', 'hex');
const RIFF = Buffer.from('RIFF'), WEBP = Buffer.from('WEBP');
/** Where each header keeps what is read of it, in bytes from the file's start. */
const PNG = { header: 12, headerEnd: 24, width: 16, height: 20, length: 4, type: 4, crc: 4 } as const;
/** `notFrames`: the markers in the frame range that are tables, not frames (Huffman, arithmetic coding, its conditioning). */
const JPEG = { first: 2, marker: 0xff, frameFirst: 0xc0, frameLast: 0xcf, height: 5, width: 7, room: 9, huffman: 0xc4, arithmetic: 0xc8, conditioning: 0xcc } as const;
const JPEG_NOT_FRAMES: ReadonlySet<number> = new Set([JPEG.huffman, JPEG.arithmetic, JPEG.conditioning]);
const RIFF_KIND = 8;
const WEBP_AT = { chunk: 12, chunkEnd: 16, lossyWidth: 26, lossyHeight: 28, lossless: 21, flags: 20, canvasWidth: 24, canvasHeight: 27, side: 3, end: 30 } as const;
const LOW14 = 0x3fff, LOSSLESS_HEIGHT_SHIFT = 14, WEBP_ANIMATED = 0x02;
const begins = (bytes: Buffer, magic: Buffer, at = 0): boolean => bytes.length >= at + magic.length && bytes.subarray(at, at + magic.length).equals(magic);

/** PNG: the header chunk's size; null for an animated one (`acTL` before the first image data). */
const png = (bytes: Buffer): PictureFacts | null => {
  if (bytes.length < PNG.headerEnd || bytes.toString('latin1', PNG.header, PNG.header + PNG.type) !== 'IHDR') return null;
  for (let at = PNG_MAGIC.length; at + PNG.length + PNG.type <= bytes.length;) {
    const type = bytes.toString('latin1', at + PNG.length, at + PNG.length + PNG.type);
    if (type === 'acTL') return null;
    if (type === 'IDAT') break;
    at += PNG.length + PNG.type + bytes.readUInt32BE(at) + PNG.crc;
  }
  return { kind: 'image/png', width: bytes.readUInt32BE(PNG.width), height: bytes.readUInt32BE(PNG.height) };
};

/** JPEG: the first start-of-frame marker's size; the markers before it carry their own length. */
const jpeg = (bytes: Buffer): PictureFacts | null => {
  for (let at: number = JPEG.first; at + JPEG.room <= bytes.length;) {
    if (bytes[at] !== JPEG.marker) return null;
    const marker = bytes[at + 1] ?? 0;
    if (marker >= JPEG.frameFirst && marker <= JPEG.frameLast && !JPEG_NOT_FRAMES.has(marker)) return { kind: 'image/jpeg', height: bytes.readUInt16BE(at + JPEG.height), width: bytes.readUInt16BE(at + JPEG.width) };
    at += JPEG.first + bytes.readUInt16BE(at + JPEG.first);
  }
  return null;
};

/** WebP: lossy, lossless or extended; null for an animated one (the extended header's animation flag). */
const webp = (bytes: Buffer): PictureFacts | null => {
  if (bytes.length < WEBP_AT.end) return null;
  const chunk = bytes.toString('latin1', WEBP_AT.chunk, WEBP_AT.chunkEnd);
  const size = (width: number, height: number): PictureFacts => ({ kind: 'image/webp', width, height });
  if (chunk === 'VP8 ') return size(bytes.readUInt16LE(WEBP_AT.lossyWidth) & LOW14, bytes.readUInt16LE(WEBP_AT.lossyHeight) & LOW14);
  if (chunk === 'VP8L') {
    const bits = bytes.readUInt32LE(WEBP_AT.lossless);
    return size((bits & LOW14) + 1, ((bits >>> LOSSLESS_HEIGHT_SHIFT) & LOW14) + 1);
  }
  if (chunk !== 'VP8X' || ((bytes[WEBP_AT.flags] ?? 0) & WEBP_ANIMATED) !== 0) return null;
  return size(bytes.readUIntLE(WEBP_AT.canvasWidth, WEBP_AT.side) + 1, bytes.readUIntLE(WEBP_AT.canvasHeight, WEBP_AT.side) + 1);
};

const headerOf = (bytes: Buffer): PictureFacts | null =>
  begins(bytes, PNG_MAGIC) ? png(bytes) : begins(bytes, JPEG_MAGIC) ? jpeg(bytes) : begins(bytes, RIFF) && begins(bytes, WEBP, RIFF_KIND) ? webp(bytes) : null;

/** The picture's kind and size, or null: another kind (a GIF, a HEIC), an animated one, or a header that does not read. */
export const pictureFacts = (bytes: Buffer): PictureFacts | null => {
  const tried = attempt(() => headerOf(bytes));
  const read = tried.ok ? tried.value : null;
  return read !== null && read.width > 0 && read.height > 0 ? read : null;
};
