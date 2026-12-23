// A PDF the chat opens, as each path is sent it: whole in the vendor's own block, or a line that says it was not seen.
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { FRONT } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { pagesIn, pdfsWithin } from './pdf.js';
import { picturesFull, picturesOpened, showing } from './picture.js';
import type { ChatMessage, ChatRequest } from './types.js';
import { mostOf } from '../workers/raw.js';

const page = '<< /Type /Page /Parent 2 0 R >>';
const plain = (pages: number): Buffer => Buffer.from(`%PDF-1.4\n<< /Type /Pages /Count ${String(pages)} >>\n${`${page}\n`.repeat(pages)}%%EOF`);
const packed = (objects: Buffer): Buffer => Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj << /Type /ObjStm /Filter /FlateDecode >>\nstream\r\n'), objects, Buffer.from('\nendstream\nendobj %%EOF')]);

const fileWith = async (name: string, bytes: Buffer | string): Promise<string> => {
  const path = join(await mkdtemp(join(tmpdir(), 'briefy-pdf-')), name);
  await writeFile(path, bytes);
  return path;
};
const holding = (pages: number | null, name = 'a.pdf'): ChatMessage => ({ role: 'user', content: `[PDF: ${name}]`, pdf: { name, data: 'aGk=', pages } });

describe('a PDF’s pages', () => {
  it('are counted off its page objects, packed ones too, and not at all where they cannot be read', () => {
    expect([pagesIn(plain(3)), pagesIn(packed(deflateSync(`${page}${page}<< /Type /Pages >>`)))]).toEqual([3, 2]);
    expect([pagesIn(packed(Buffer.from('locked'))), pagesIn(Buffer.from('%PDF-1.7 nothing here'))]).toEqual([null, null]);
  });
});

describe('a PDF the chat opens', () => {
  it('follows the call’s answers whole, and one that only bears the name says it was not seen', async () => {
    const pdf = await fileWith('a.pdf', plain(2)), other = await fileWith('b.pdf', 'words');
    expect(await picturesOpened([{ path: 'a.pdf', pdf }, 'words', { pdf: other }])).toEqual([
      { role: 'user', content: '[PDF: a.pdf]', pdf: { name: 'a.pdf', data: plain(2).toString('base64'), pages: 2 } },
      { role: 'user', content: expect.stringContaining('[b.pdf is not shown, so nothing of it was seen: it could not be read as a PDF') as unknown },
    ]);
  });

  it('is weighed with every file the conversation holds, those opened beside it too', async () => {
    const big = await fileWith('big.pdf', Buffer.concat([plain(1), Buffer.alloc(3_000_000)]));
    const opened = await picturesOpened([{ pdf: big }, { pdf: big }]);
    expect(opened.map((m) => m.role === 'user' && m.pdf !== undefined)).toEqual([true, false]);
    expect(opened[1]?.role === 'user' && opened[1].content).toContain('holds as many files as one request carries');
    const held = (n: number): boolean => picturesFull([{ role: 'user', content: '', pdf: { name: 'a', data: 'x'.repeat(n), pages: 1 } }]);
    expect([held(FRONT.threadPictures), held(FRONT.threadPictures - 1)]).toEqual([true, false]);
  });

  it('is said to be unseen on a path that runs the tools itself', async () => {
    const call = showing(() => Promise.resolve(ok({ path: 'a.pdf', pdf: '/x/a.pdf' })), () => ({ show: () => Promise.resolve(true) }));
    expect(await call('read_file', {})).toEqual({ ok: false, error: 'a.pdf could not be shown here, so nothing of it was seen: open it with your own file reader' });
  });
});

describe('the pages one request takes', () => {
  it('are counted over the whole conversation: a PDF past them is named, never dropped, and one after it that fits is sent', () => {
    const sent = pdfsWithin([holding(60), holding(50, 'b.pdf'), holding(40, 'c.pdf'), holding(null, 'd.pdf')], 100);
    expect(sent.map((m) => m.role === 'user' && m.pdf?.name)).toEqual(['a.pdf', undefined, 'c.pdf', 'd.pdf']);
    expect(sent[1]).toEqual({ role: 'user', content: '[b.pdf is not shown, so nothing of it was seen: it has 50 pages, 60 pages are shown already, and this model takes 100 in one request. Read its text, or take out the pages you need, with the shell]' });
  });
});

describe('what a call with a PDF holds of its day', () => {
  it('is its pages, never its bytes, and its bytes only where its pages could not be counted', () => {
    const most = (pages: number | null, bytes: number): number => {
      const request: ChatRequest = { model: 'm', prefix: '', messages: [{ role: 'user', content: '', pdf: { name: 'a.pdf', data: 'x'.repeat(bytes), pages } }], tools: [], maxOutputTokens: 0, effort: 'none' };
      return mostOf(request, {});
    };
    const bare = most(1, 0);
    expect([most(10, 5_000_000) - bare < 161_000, most(null, 5_000_000) - bare >= 5_000_000, most(10, 500) - bare < 600]).toEqual([true, true, true]);
  });
});
