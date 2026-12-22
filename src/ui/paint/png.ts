// A PNG, decoded with what Node already has (§0e 13.8, R3: no dependency for a picture): zlib inflates the
// IDAT stream, the five scanline filters are undone, and the result is RGBA — enough for a screenshot or a
// diagram a worker made. 8-bit, non-interlaced, greyscale / RGB / with alpha / palette; anything else is
// reported, not guessed.
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { attempt, err, ok, type Result } from '../../core/result.js';

export type Pixels = { readonly width: number; readonly height: number; readonly rgba: Uint8Array };

const SIGNATURE = '89504e470d0a1a0a';
const SIG_BYTES = 8;
const CHUNK_HEAD = 8;
const CRC = 4;
const IHDR_BYTES = 13;
const BIT_DEPTH_AT = 8;
const COLOUR_TYPE_AT = 9;
const INTERLACE_AT = 12;
const EIGHT_BIT = 8;
const RGBA_TYPE = 6;
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const RGBA = 4;
const PALETTE = 3;
const OPAQUE = 255;
const HALF = 2;
/** A preview is a few hundred thousand pixels; a header that claims more is not decoded (R20 review). */
const MAX_PIXELS = 4_000_000;

type Header = { readonly width: number; readonly height: number; readonly colour: number };
type Chunks = { readonly header: Header; readonly idat: Buffer; readonly plte: Buffer; readonly transparency: Buffer };

type Chunk = { readonly type: string; readonly data: Buffer; readonly next: number };

const chunkAt = (bytes: Buffer, at: number): Chunk => {
  const length = bytes.readUInt32BE(at);
  return { type: bytes.subarray(at + RGBA, at + CHUNK_HEAD).toString('latin1'), data: bytes.subarray(at + CHUNK_HEAD, at + CHUNK_HEAD + length), next: at + CHUNK_HEAD + length + CRC };
};

const headerOf = (data: Buffer): Result<Header, string> =>
  data.length < IHDR_BYTES || data[BIT_DEPTH_AT] !== EIGHT_BIT || data[INTERLACE_AT] !== 0
    ? err('only 8-bit, non-interlaced PNGs are drawn')
    : ok({ width: data.readUInt32BE(0), height: data.readUInt32BE(RGBA), colour: data[COLOUR_TYPE_AT] ?? 0 });

/** Whether the bytes are a PNG by its eight-byte signature: what the decoder asks first, and what a picture pressed
 *  open in the system's viewer is refused without (`engine/open-in.ts openPicture`). */
export const isPng = (bytes: Buffer): boolean => bytes.subarray(0, SIG_BYTES).toString('hex') === SIGNATURE;

const chunksOf = (bytes: Buffer): Result<Chunks, string> => {
  if (!isPng(bytes)) return err('not a PNG');
  let header: Result<Header, string> = err('no IHDR');
  const idat: Buffer[] = [];
  let plte: Buffer = Buffer.alloc(0);
  let transparency: Buffer = Buffer.alloc(0);
  for (let at = SIG_BYTES; at + CHUNK_HEAD <= bytes.length; ) {
    const chunk = chunkAt(bytes, at);
    if (chunk.type === 'IHDR') header = headerOf(chunk.data);
    if (chunk.type === 'IDAT') idat.push(chunk.data);
    if (chunk.type === 'PLTE') plte = chunk.data;
    if (chunk.type === 'tRNS') transparency = chunk.data;
    if (chunk.type === 'IEND') break;
    at = chunk.next;
  }
  return header.ok ? ok({ header: header.value, idat: Buffer.concat(idat), plte, transparency }) : header;
};

/** Paeth: the predictor the spec names, byte for byte. */
const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** The five filters: none, sub, up, average, Paeth — each predicts a byte from its left, above and above-left. */
const predict = (filter: number, a: number, b: number, c: number): number =>
  filter === 1 ? a : filter === HALF ? b : filter === PALETTE ? Math.floor((a + b) / HALF) : filter === RGBA ? paeth(a, b, c) : 0;

/** The three bytes a filter predicts from: left, above, above-left — zero where the image has no such byte. */
const neighbours = (out: Uint8Array, o: { readonly stride: number; readonly bpp: number; readonly x: number; readonly y: number }): readonly [number, number, number] => {
  const here = o.y * o.stride + o.x;
  const a = o.x >= o.bpp ? (out[here - o.bpp] ?? 0) : 0;
  const b = o.y > 0 ? (out[here - o.stride] ?? 0) : 0;
  const c = o.x >= o.bpp && o.y > 0 ? (out[here - o.stride - o.bpp] ?? 0) : 0;
  return [a, b, c];
};

const unfilter = (raw: Buffer, width: number, height: number, bpp: number): Uint8Array => {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const from = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const [a, b, c] = neighbours(out, { stride, bpp, x, y });
      out[y * stride + x] = ((raw[from + x] ?? 0) + predict(filter, a, b, c)) & OPAQUE;
    }
  }
  return out;
};

type Convert = (px: Uint8Array, at: number, plte: Buffer, transparency: Buffer) => readonly [number, number, number, number];
const at = (px: Uint8Array, i: number): number => px[i] ?? 0;

/** Every colour type to RGBA, so the picture code has one shape to read. */
const CONVERT: Readonly<Record<number, Convert>> = {
  0: (px, i) => [at(px, i), at(px, i), at(px, i), OPAQUE],
  2: (px, i) => [at(px, i), at(px, i + 1), at(px, i + HALF), OPAQUE],
  3: (px, i, plte, transparency) => [at(plte, at(px, i) * PALETTE), at(plte, at(px, i) * PALETTE + 1), at(plte, at(px, i) * PALETTE + HALF), transparency[at(px, i)] ?? OPAQUE],
  4: (px, i) => [at(px, i), at(px, i), at(px, i), at(px, i + 1)],
  6: (px, i) => [at(px, i), at(px, i + 1), at(px, i + HALF), at(px, i + PALETTE)],
};

const toRgba = (px: Uint8Array, colour: number, palette: Pick<Chunks, 'plte' | 'transparency'>, n: number): Uint8Array => {
  const out = new Uint8Array(n * RGBA);
  const channels = CHANNELS[colour] ?? 1;
  const convert = CONVERT[colour] ?? CONVERT[0];
  for (let i = 0; i < n; i += 1) out.set(convert?.(px, i * channels, palette.plte, palette.transparency) ?? [0, 0, 0, OPAQUE], i * RGBA);
  return out;
};

/** A PNG's size off its header alone (T18 row 9): what the pane says of a picture it cannot draw, and what the
 *  adapter stamps on a picture before it crosses the bus — never the whole decode for a number. */
export const pngSizeOf = (bytes: Buffer): { readonly width: number; readonly height: number } | null => {
  const chunks = chunksOf(bytes);
  return chunks.ok ? { width: chunks.value.header.width, height: chunks.value.header.height } : null;
};

export const decodePng = (bytes: Buffer): Result<Pixels, string> => {
  const chunks = chunksOf(bytes);
  if (!chunks.ok) return chunks;
  const { header, idat } = chunks.value;
  const bpp = CHANNELS[header.colour];
  if (bpp === undefined) return err(`PNG colour type ${String(header.colour)} is not drawn`);
  if (header.width * header.height > MAX_PIXELS) return err(`${String(header.width)}×${String(header.height)} is more than a preview draws`);
  // A corrupt stream throws inside zlib; a picture that cannot be decoded is a note, never a crashed client. The data
  // inflates to what the header declares and no more: each row's bytes and its filter byte.
  const declared = header.height * (header.width * bpp + 1);
  const decoded = attempt(() => unfilter(inflateSync(idat, { maxOutputLength: Math.max(1, declared) }), header.width, header.height, bpp));
  return decoded.ok ? ok({ width: header.width, height: header.height, rgba: toRgba(decoded.value, header.colour, chunks.value, header.width * header.height) }) : err(`not a PNG this can decode: ${decoded.error.message}`);
};

const chunkOf = (type: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(CRC);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(CRC);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
};

/** RGBA pixels as a PNG, base64: 8-bit, unfiltered rows, deflated. */
export const encodePng = (p: Pixels): string => {
  const head = Buffer.alloc(IHDR_BYTES);
  head.writeUInt32BE(p.width, 0);
  head.writeUInt32BE(p.height, RGBA);
  head.set([EIGHT_BIT, RGBA_TYPE], BIT_DEPTH_AT);
  const rows = Array.from({ length: p.height }, (_, y) => Buffer.concat([Buffer.from([0]), p.rgba.subarray(y * p.width * RGBA, (y + 1) * p.width * RGBA)]));
  return Buffer.concat([Buffer.from(SIGNATURE, 'hex'), chunkOf('IHDR', head), chunkOf('IDAT', deflateSync(Buffer.concat(rows))), chunkOf('IEND', Buffer.alloc(0))]).toString('base64');
};
