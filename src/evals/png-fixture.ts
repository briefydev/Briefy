// A PNG written by hand for the tests that decode, draw or size one: the signature, IHDR, one IDAT of
// unfiltered scanlines, IEND — with the CRCs the format wants. One writer for every test (R7).
import { crc32, deflateSync } from 'node:zlib';

const CRC_BYTES = 4;
const FOUR = 4;
const RGB = 2;
const EIGHT_BIT = 8;
const NO_FILTER = 0;
const IHDR_BYTES = 13;

const chunk = (type: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(CRC_BYTES);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(CRC_BYTES);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
};

export const pngOf = (width: number, height: number, rgb: (x: number, y: number) => readonly [number, number, number]): Buffer => {
  const ihdr = Buffer.alloc(IHDR_BYTES);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, FOUR);
  ihdr[FOUR + FOUR] = EIGHT_BIT;
  ihdr[FOUR + FOUR + 1] = RGB;
  const rows = Array.from({ length: height }, (_, y) => Buffer.from([NO_FILTER, ...Array.from({ length: width }, (__, x) => rgb(x, y)).flat()]));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};
