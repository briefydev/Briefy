// The language judge is code, so it is tested as code (T29): the share a script gets once paths, code and flags
// are out of the count, and what an English-alone paragraph is — and is not, when it is a heading, a command, or
// a sentence with the words Hindi is written with in Latin letters.
import { describe, expect, it } from 'vitest';
import { DEVANAGARI_SHARE, devanagariShare, englishOnlyParagraph, languageSlip } from './language.js';

const HINDI = 'यह पैकेज `clinic` है: `clinic doctor` जाँच छापता है, `clinic version` संस्करण।\n\nटेस्ट `node --test src/` से चलते हैं (src/index.test.ts)।';
const MIXED = 'यह package है — `clinic doctor` checks print करता है और `clinic version` version देता है।';
const ENGLISH = 'A tiny ESM package: `clinic doctor` prints the checks, `clinic version` the version.\n\nTests run with `node --test src/`.';
const HINGLISH = 'Tests `node --test src/` se chalte hain — `npm test` bhi wahi karta hai.\n\n- src/index.test.ts mein ek test hai (identity)';
const LAPSED = 'Tests `node --test src/` se chalte hain.\n\nThe lint step runs eslint over the whole tree before that.';

describe('devanagariShare', () => {
  it('counts words, not letters, and none of what stays English by the contract', () => {
    expect(devanagariShare(HINDI)).toBe(1);
    expect(devanagariShare('--json src/cli.ts में #1 https://x.y/z `code` g3 README.md')).toBe(1);
    expect(devanagariShare('')).toBe(0);
  });
  it('sees a Hindi frame around English nouns as mostly Devanagari, and English as none', () => {
    expect(devanagariShare(MIXED)).toBeGreaterThanOrEqual(DEVANAGARI_SHARE);
    expect(devanagariShare(ENGLISH)).toBe(0);
  });
});

describe('englishOnlyParagraph', () => {
  it('is null on Hinglish, on Devanagari, and on a heading or a bare command', () => {
    expect(englishOnlyParagraph(HINGLISH)).toBeNull();
    expect(englishOnlyParagraph(HINDI)).toBeNull();
    expect(englishOnlyParagraph('## Tests\n\n`npm test`\n\n- `node --test src/`')).toBeNull();
  });
  it('names the first paragraph written in English alone', () => {
    expect(englishOnlyParagraph(LAPSED)).toBe('The lint step runs eslint over the whole tree before that.');
    expect(englishOnlyParagraph(ENGLISH)).toBe('A tiny ESM package: `clinic doctor` prints the checks, `clinic version` the version.');
  });
  it('does not read an English word that Hindi also has as Hinglish', () => {
    expect(englishOnlyParagraph('The main job is to run the tests, par for the course, as a mere check.')).not.toBeNull();
  });
});

describe('languageSlip', () => {
  it('fails a Devanagari line answered in another script, with the share', () => {
    expect(languageSlip('devanagari', HINDI)).toBeNull();
    expect(languageSlip('devanagari', ENGLISH)).toMatchObject({ mark: 'fail' });
    expect(languageSlip('devanagari', ENGLISH)?.why).toContain('0.00');
  });
  it('marks a romanised line with an English-alone paragraph partial, and Devanagari back as in kind', () => {
    expect(languageSlip('hinglish', HINGLISH)).toBeNull();
    expect(languageSlip('hinglish', HINDI)).toBeNull();
    expect(languageSlip('hinglish', LAPSED)).toMatchObject({ mark: 'partial' });
  });
});
