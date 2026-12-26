import { expect, it } from 'vitest';
import { seenJson, seenWhy } from './seen-card.js';
import { seenText } from './seen-text.js';

it.each([
  ['a turn of the text', 'rm \u202egpj.a\u2069', String.raw`rm \u{202e}gpj.a\u{2069}`],
  ['a character with no width', 'a\u200bb\ufeff\u00ad', String.raw`a\u{200b}b\u{feff}\u{ad}`],
  ['a joiner or a non-joiner beside another script, a digit or punctuation', 'pay\u200cpal а\u200dб α\u200cβ ب\u200ca 1\u200c2 ب\u200c. ب\u200c\u200cب', String.raw`pay\u{200c}pal а\u{200d}б α\u{200c}β ب\u{200c}a 1\u{200c}2 ب\u{200c}. ب\u{200c}\u{200c}ب`],
  ['a carriage return that ends no line', 'a\rb\r\r\nc\r', `${String.raw`a\u{d}b\u{d}`}\r\n${String.raw`c\u{d}`}`],
  ['a filler that is a letter, and a joiner of marks', 'a\u3164b\u115fc\uffa0d\u034fe', String.raw`a\u{3164}b\u{115f}c\u{ffa0}d\u{34f}e`],
  ['a choice of form beside what has no such form', 'a\ufe0fb\u{e0100}c\u180b 1\ufe0f ❤\ufe0f\ufe0f 字\ufe0f ᠠ\u{e0100}', String.raw`a\u{fe0f}b\u{e0100}c\u{180b} 1\u{fe0f} ❤`.concat('\ufe0f', String.raw`\u{fe0f} 字\u{fe0f} ᠠ\u{e0100}`)],
  ['a control character', 'a\rb\u001b[2K\u0085', String.raw`a\u{d}b\u{1b}[2K\u{85}`],
  ['a line or paragraph separator', 'a\u2028b\u2029', String.raw`a\u{2028}b\u{2029}`],
  ['a joiner that joins no emoji', 'a\u200db 👩\u200d', String.raw`a\u{200d}b 👩\u{200d}`],
])('shows %s, and the same once more', (_what, text, said) => {
  expect([seenText(text), seenText(said)]).toEqual([said, said]);
});

it.each([
  ['lines and tabs', 'one\n\ttwo\r\nthree'],
  ['a joiner and a non-joiner between letters that join', 'می\u200cخواهم क्\u200dष র\u200d্য'],
  ['Arabic and Hebrew', 'احذف المجلد القديم؟ מחק את התיקייה'],
  ['right-to-left text with vowel marks, digits and a name in Latin letters', 'اِحْذِفْ ١٢ ملفًا من src/app.ts، ثم أعد التشغيل (מחק 3 קבצים: "דו״ח.txt")'],
  ['a joined emoji beside right-to-left text', 'فريق 👩\u200d💻 جاهز, צוות 🏳\ufe0f\u200d🌈'],
  ['an accent set on its letter', 'e\u0301te\u0301'],
  ['an emoji joined from several, with a skin tone or a variation selector', '👩\u200d💻 👩🏽\u200d💻 🏳\ufe0f\u200d🌈 ❤\ufe0f'],
  ['the look chosen for an emoji or a keycap', '❤\ufe0e ✈\ufe0f 1\ufe0f\u20e3 #\ufe0e\u20e3'],
  ['the form chosen for a Han or a Mongolian letter', '葛\u{e0100}城 辻\u{e0101} ᠠ\u180b ᠨ\u180e\u1820'],
])('leaves %s as written', (_what, text) => {
  expect(seenText(text)).toBe(text);
});

it('shows every character of the reason a card gives', () => {
  expect([seenWhy('it changes a\u202eb'), seenWhy(undefined)]).toEqual([{ why: String.raw`it changes a\u{202e}b` }, {}]);
});

it('shows every character of a call to edit, and reads back as the same call', () => {
  const call = { command: 'ls \u202e\u200b\u{e0041}\r', typed: String.raw`\u202e \u{202e} \\u{202e}`, 'a\\\u200b': ['می\u200cخواهم 👩\u200d💻'] }, shown = seenJson(call);
  expect(JSON.parse(shown)).toEqual(call);
  expect(shown).toBe(String.raw`{"command":"ls \u202e\u200b\udb40\udc41\r","typed":"\\u202e \\u{202e} \\\\u{202e}","a\\\u200b":["`.concat('می\u200cخواهم 👩\u200d💻"]}'));
});
