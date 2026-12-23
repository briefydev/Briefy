// A PDF as a model is shown it: whole, in its vendor's own block. A path that takes none, or not so many pages, is sent
// a line that says so in its place, so the model never answers for a file it did not see.
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { inflateSync } from 'node:zlib';
import { FRONT } from '../core/budgets.js';
import { attempt } from '../core/result.js';
import type { ChatMessage, Pdf } from './types.js';

/** The biggest PDF shown whole: in base64 it fits what one conversation holds of files (`FRONT.threadPictures`). */
export const PDF_BYTES = 4_500_000;

const START = Buffer.from('%PDF-');
/** By how it begins, never by its name. */
export const isPdf = (bytes: Buffer): boolean => bytes.subarray(0, START.length).equals(START);

const PAGE = /\/Type\s*\/Page(?![A-Za-z])/gu;
const PACKED = /\/ObjStm\b[^]*?stream\r?\n/gu;
/** Characters of packed objects unpacked to be counted; a file with more is not counted. */
const UNPACKED_MOST = 64_000_000;

/** A PDF's pages, counted off its page objects, packed ones too; null where they cannot be read, as in a locked file. */
export const pagesIn = (bytes: Buffer): number | null => {
  const raw = bytes.toString('latin1');
  let pages = raw.match(PAGE)?.length ?? 0, room = UNPACKED_MOST;
  for (const at of raw.matchAll(PACKED)) {
    const from = at.index + at[0].length;
    const text = attempt(() => inflateSync(bytes.subarray(from, raw.indexOf('endstream', from)), { maxOutputLength: room }).toString('latin1'));
    if (!text.ok) return null;
    pages += text.value.match(PAGE)?.length ?? 0;
    room -= text.value.length;
    if (room <= 0) return null;
  }
  return pages === 0 ? null : pages;
};

/** What to do instead, for the model that did not see it. */
const INSTEAD = 'Read its text, or take out the pages you need, with the shell';
const notShown = (name: string, why: string): string => `[${name} is not shown, so nothing of it was seen: ${why}. ${INSTEAD}]`;

/** The PDF at `path` as the conversation carries it, or the line that says why not. `held`: the characters of files the
 *  conversation holds already. */
export const pdfMessage = async (path: string, held: number): Promise<ChatMessage> => {
  const name = basename(path), bytes = await readFile(path).catch(() => null);
  if (bytes === null || !isPdf(bytes)) return { role: 'user', content: notShown(name, 'it could not be read as a PDF') };
  const data = bytes.toString('base64');
  if (held + data.length > FRONT.threadPictures) return { role: 'user', content: notShown(name, 'this conversation holds as many files as one request carries') };
  return { role: 'user', content: `[PDF: ${name}]`, pdf: { name, data, pages: pagesIn(bytes) } };
};

const pages = (n: number): string => `${String(n)} page${n === 1 ? '' : 's'}`;
const unfit = (pdf: Pdf, before: number, most: number): string | null => {
  if (most === 0) return 'this model’s connection takes no PDF';
  if (pdf.pages === null || before + pdf.pages <= most) return null;
  return `it has ${pages(pdf.pages)}${before === 0 ? '' : `, ${pages(before)} are shown already`}, and this model takes ${String(most)} in one request`;
};

/** The conversation as a path that takes `most` pages of PDF a request is sent it: 0 for one that takes no PDF. */
export const pdfsWithin = (messages: readonly ChatMessage[], most: number): readonly ChatMessage[] => {
  let shown = 0;
  return messages.map((m) => {
    if (m.role !== 'user' || m.pdf === undefined) return m;
    const { pdf, ...rest } = m, why = unfit(pdf, shown, most);
    if (why !== null) return { ...rest, content: notShown(pdf.name, why) };
    shown += pdf.pages ?? 0;
    return m;
  });
};
