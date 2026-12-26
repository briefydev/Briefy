import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { entryCut, entryPut, type ListPath } from './json-place.js';

const PATH: ListPath = ['hooks', 'preToolUse'], ENTRY = '{"command":"if [ -n \\"$X\\" ]; then :; fi","timeout":9}';
const OURS = { command: 'if [ -n "$X" ]; then :; fi', timeout: 9 };
const ours = (item: unknown): boolean => z.object({ command: z.literal(OURS.command) }).safeParse(item).success;
const put = (text: string): string | null => entryPut(text, PATH, { entry: ENTRY, ours });
const cut = (text: string): string | null => entryCut(text, PATH, ours);
const shape = z.object({ hooks: z.object({ preToolUse: z.array(z.unknown()) }) });
const listIn = (text: string | null): readonly unknown[] => shape.parse(JSON.parse(text ?? '')).hooks.preToolUse;

const THEIRS = '{ "command": "./mine.sh, ]} \\" x" }', MINE = { command: './mine.sh, ]} " x' };
describe('an entry in a list of somebody else’s JSON file', () => {
  it.each([
    ['nothing in it', '{}', []],
    ['a line alone', '{\n}\n', []],
    ['other members', '{\n  "version": 1,\n  "z": [1, {"a": null}], "a": -1.5e3\n}\n', []],
    ['other lists', '{"version":1,"hooks":{\n\t"stop": [{"command":"x"}]\n}}', []],
    ['an empty object there', '{"hooks":{ }}', []],
    ['an empty list', '{"hooks":{"preToolUse":[ ]}}', []],
    ['an empty list with no space', '{"hooks":{"preToolUse":[]},"version":1}', []],
    ['one of the user’s own', `{"hooks":{"preToolUse":[ ${THEIRS} ]}}`, [MINE]],
    ['two of theirs, on lines of their own', `{\r\n "hooks": {\r\n  "preToolUse": [\r\n   ${THEIRS},\r\n   {"command":"b"}\r\n  ]\r\n }\r\n}`, [MINE, { command: 'b' }]],
  ])('comes last and leaves every byte as it was, with %s', (_what, text, before) => {
    const there = put(text) ?? '';
    expect(listIn(there)).toEqual([...before, OURS]);
    expect([put(there), cut(there), cut(text)]).toEqual([there, text, text]);
  });

  it('goes from a file that changed around it, and what was added stays', () => {
    const more = (put(`{"hooks":{"preToolUse":[${THEIRS}]}}`) ?? '').replace(ENTRY, () => `${ENTRY}, {"command":"later"}`);
    expect(cut(more)).toBe(`{"hooks":{"preToolUse":[${THEIRS}, {"command":"later"}]}}`);
    // Written again by another program.
    expect(listIn(cut(JSON.stringify(JSON.parse(put('{}') ?? ''), null, 2)))).toEqual([]);
    expect(cut(`{"hooks":{"preToolUse":[${ENTRY},${THEIRS},${ENTRY}]}}`)).toBe(`{"hooks":{"preToolUse":[${THEIRS}]}}`);
  });

  it.each(['', 'not JSON', '{"hooks":', '[]', '7', '{"hooks":[]}', '{"hooks":{"preToolUse":{}}}', '// mine\n{"hooks":{}}'])('is put in no file of another shape: %j', (text) => {
    expect(put(text)).toBeNull();
  });
});
