// Which keys answer a question of a CLI's, and which are a line of text.
import { expect, it } from 'vitest';
import { answerKeys } from './start-keys.js';

it.each([
  ['Enter alone', ['\r'], [true], true], ['a letter and Enter', ['y', '\r'], [true, true], true], ['both at once', ['y\r'], [true], true], ['its other letter', ['n'], [true], false],
  ['arrows before it', ['\x1b[B', '\x1bOA', '\r'], [true, true, true], true], ['keys told by number', ['\x1b[121u', '\x1b[13u'], [true, true], true],
  ['a click and a change of focus', ['\x1b[<0;10;5M', '\x1b[I'], [true, true], false], ['a way out', ['\x03'], [true], false],
  ['a word, then an answer', ['f', 'i', 'x', 'y', '\r'], [false, false, false, true, true], true], ['a word, then Enter alone', ['f', 'i', 'x', '\r'], [false, false, false, true], true],
  ['a word taken back', ['f', '\x7f'], [false, false], false], ['a pasted line', ['\x1b[200~fix it\r\x1b[201~', '\r'], [false, true], true],
  ['a word told by number', ['\x1b[102u', '\x1b[105u'], [false, false], false], ['a second answer', ['n', 'y\r'], [true, true], true],
] as const)('%s', (_what, keys, taken, sent) => {
  const answer = answerKeys('yn');
  expect(keys.map((each) => answer.takes(Buffer.from(each)))).toEqual(taken);
  expect(answer.sent()).toBe(sent);
});
