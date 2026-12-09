// The eval sets ship with the repo, and some rows are a developer's own words pasted in on purpose (E1's routing
// corpus, E80 and E81 mined from notes). A pasted line carries what is nobody's business — a number, a tax id, a
// shared link, a home folder, a mailbox — and those are caught here by their shape. A row keeps the shape with a
// stand-in that is made up by construction. Names have no shape: a row is read for those before it lands.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SETS = 'src/evals/sets';

/** Each shape, and how its stand-in shows it is made up: no phone number is all zeros, no Indian state's GST code
 *  is 00, a shared link's id says EXAMPLE, the home folder is `me`, the mail domain is reserved (RFC 2606). */
const SHAPES: readonly { readonly what: string; readonly find: RegExp; readonly madeUp: (hit: string) => boolean }[] = [
  { what: 'a phone number', find: /\+\d{10,14}/gu, madeUp: (hit) => /^\+\d{1,3}0{9,}$/u.test(hit) },
  { what: 'a GSTIN', find: /\d{2}[A-Z]{5}\d{4}[A-Z][\dA-Z]Z[\dA-Z]/gu, madeUp: (hit) => hit.startsWith('00') },
  { what: 'a shared document', find: /https?:\/\/(?:drive|docs)\.google\.com\/[^\s"]*/gu, madeUp: (hit) => hit.includes('EXAMPLE') },
  { what: 'a home folder', find: /\/(?:Users|home)\/[^/\s"\\]+/gu, madeUp: (hit) => hit.endsWith('/me') },
  { what: 'a mailbox', find: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z][A-Za-z\d-]*(?![\w.-])/gu, madeUp: (hit) => /\.(?:example|test|invalid)$|@example\.(?:com|org|net)$/u.test(hit) },
];

/** What in `text` has one of the shapes and is not a made-up stand-in. */
const leaks = (text: string): readonly string[] =>
  SHAPES.flatMap((s) => [...text.matchAll(s.find)].map((m) => m[0]).filter((hit) => !s.madeUp(hit)).map((hit) => `${s.what} ${hit}`));

describe('the eval sets', () => {
  it("carry no one's number, tax id, shared document, home folder or mailbox — only made-up stand-ins", () => {
    const found = readdirSync(SETS)
      .filter((f) => f.endsWith('.jsonl'))
      .flatMap((f) => leaks(readFileSync(join(SETS, f), 'utf8')).map((l) => `${f}: ${l}`));
    expect(found).toEqual([]);
  });

  it('knows a stand-in from the real thing', () => {
    expect(leaks('readd with +910000000000, GSTIN 00AAAAA0000A1Z5, /Users/me/Downloads, hello@shop.example')).toEqual([]);
    expect(leaks('https://drive.google.com/drive/folders/1EXAMPLE_FOLDER_ID?usp=sharing')).toEqual([]);
    expect(leaks('readd with +11234567890, GSTIN 27ABCDE1234F1Z5, /Users/sam/Downloads, sam@shop.co')).toHaveLength(4);
  });

  it('distinguishes numeric package versions from mailboxes without hiding real address variants', () => {
    expect(leaks('esbuild@0.25.5 esbuild@0.25.5-beta package@1.2')).toEqual([]);
    expect(leaks('sam+receipt@sub.shop.co sam@123.shop.co sam@shop-domain.co')).toEqual([
      'a mailbox sam+receipt@sub.shop.co', 'a mailbox sam@123.shop.co', 'a mailbox sam@shop-domain.co',
    ]);
    expect(leaks('sam+receipt@sub.shop.example sam@123.shop.test sam@shop-domain.invalid')).toEqual([]);
    expect(leaks('first@sam@shop.co sam@shop.co@relay.invalid')).toEqual(['a mailbox sam@shop.co', 'a mailbox sam@shop.co']);
  });
});
