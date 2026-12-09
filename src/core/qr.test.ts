// The pairing QR (M14): its shape, its finder corners, and two symbols pinned. Each pinned symbol was read back by
// macOS's own QR reader (CoreImage CIDetector) on 2026-10-01, so a change that breaks the code changes its digest.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { qrLines } from './qr.js';

const plain = (line: string): string => line.replace(/\u001b\[[0-9;]*m/gu, '');
const digest = (lines: readonly string[]): string => createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);

describe('the pairing QR', () => {
  it('fits a relay link in a version a terminal shows whole', () => {
    const link = `http://192.168.1.23:4712/p/owners-MacBook-Pro.local?k=${'Q'.repeat(43)}`;
    const lines = qrLines(link) ?? [];
    // Version 6: 41 modules and a quiet zone of 2 each side, two modules a line.
    expect(lines.map((l) => plain(l).length)).toEqual(Array<number>(23).fill(45));
  });

  it('draws the finder corners light round dark', () => {
    const rows = (qrLines('hi') ?? []).map(plain);
    // Line 1 holds module rows 2 and 3: the quiet zone, the finder's dark edge over its light ring, the separator.
    expect(rows[1]?.slice(0, 10)).toBe('██ ▄▄▄▄▄ █');
    expect(rows[1]?.slice(-10)).toBe('█ ▄▄▄▄▄ ██');
  });

  it('says nothing for text past version 10', () => {
    expect(qrLines('a'.repeat(213))).not.toBeNull();
    expect(qrLines('a'.repeat(214))).toBeNull();
  });

  it('keeps the symbols macOS read back', () => {
    expect(digest(qrLines('hi') ?? [])).toBe('c7e723baddd31abe');
    expect(digest(qrLines('http://192.168.1.23:4712/p/mac?k=abc') ?? [])).toBe('d2c11bf7144b684e');
  });
});
