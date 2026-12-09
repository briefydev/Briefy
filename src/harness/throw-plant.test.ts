// Where a throw stands for a changed place (task #444's review): the places a diff changes, and the throw each takes —
// before its statement, first in the block around it, or none, said as missed.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { changedLines, planted } from './throw-plant.js';

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -3 +3,2 @@ export const a = () => {',
  '-  return 1;',
  '+  const one = 1;',
  '+  return one;',
  '@@ -10,0 +12 @@',
  '+  log(x);',
  '@@ -20,2 +20,0 @@',
  '-  log(y);',
  '-  log(z);',
  'diff --git a/src/gone.ts b/src/gone.ts',
  'deleted file mode 100644',
  '--- a/src/gone.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-export const gone = 1;',
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-# old',
  '+# new',
  'diff --git a/src/my file.ts b/src/my file.ts',
  '--- a/src/my file.ts\t',
  '+++ b/src/my file.ts\t',
  '@@ -1,0 +2 @@ const a = 1;',
  '+const b = 2;',
].join('\n');

describe('the places a change makes', () => {
  it('are its added lines and its cuts, numbered as the head has them: a replacement cuts at its first new line, a pure deletion before the line after it', () => {
    expect(changedLines(DIFF).lines).toEqual(
      new Map([
        ['src/a.ts', { added: [3, 4, 12], cut: [3, 21] }],
        ['README.md', { added: [1], cut: [1] }],
        ['src/my file.ts', { added: [2], cut: [] }],
      ]),
    );
  });

  it('name every path the diff touches — a deleted one, a README and one with spaces included', () => {
    expect(changedLines(DIFF).paths).toEqual(['src/a.ts', 'src/gone.ts', 'README.md', 'src/my file.ts']);
  });
});

describe('a throw for each changed place', () => {
  const SOURCE = [
    "import { log } from './log.js';", // 1
    'export const add = (a: number, b: number): number => {', // 2
    '  const sum = a + b;', // 3
    '  return sum;', // 4
    '};', // 5
    'const table = {', // 6
    '  a: 1,', // 7
    '};', // 8
    'class Box {', // 9
    '  size = 1;', // 10
    '  grow(by: number): void {', // 11
    '    this.size += by;', // 12
    '  }', // 13
    '}', // 14
    'const long = add(', // 15
    '  1,', // 16
    '  add(2, 3),', // 17
    ');', // 18
    'function named(): void {', // 19
    "  if (table.a === 1) log('{');", // 20
    '  function inner(): void {', // 21
    '    log(`a ${String(table.a)}', // 22
    '    b`);', // 23
    '  }', // 24
    '  const re = /\\(/u;', // 25
    '  inner();', // 26
    '}', // 27
    '', // 28
    '// a comment', // 29
    'type T = { a: number };', // 30
    'export const last = (t: T): number => t.a;', // 31
  ].join('\n');
  const at = (added: readonly number[], cut: readonly number[] = []): ReturnType<typeof planted> => planted(SOURCE, 'src/add.ts', { added, cut });
  const parses = (text: string): readonly string[] => (ts.transpileModule(text, { reportDiagnostics: true }).diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));

  it('goes before the code of the statement, on its own line, so no line moves and the text still parses', () => {
    const out = at([3, 12]);
    expect(out).toMatchObject({ at: [3, 12], missed: [] });
    const lines = out.text.split('\n');
    expect(lines).toHaveLength(SOURCE.split('\n').length);
    expect(lines[2]).toBe(`  throw new Error('briefy-throw' + '-probe:' + "src/add.ts:3"); const sum = a + b;`);
    expect(lines[11]).toBe(`    throw new Error('briefy-throw' + '-probe:' + "src/add.ts:12"); this.size += by;`);
    expect(parses(out.text)).toEqual([]);
  });

  it('takes an `export const` itself, and an object literal’s entry or a class’s method head before what holds it', () => {
    expect(at([2]).at).toEqual([2]);
    expect(at([7]).at).toEqual([6]);
    expect(at([10, 11]).at).toEqual([9]);
    expect(at([16, 17]).at).toEqual([15]);
  });

  it('takes a function at the top before it and first in its body, as a call of it may run before its line', () => {
    const out = at([19]);
    expect(out.at).toEqual([19]);
    expect(out.text.split('\n')[18]).toBe(`throw new Error('briefy-throw' + '-probe:' + "src/add.ts:19"); function named(): void { throw new Error('briefy-throw' + '-probe:' + "src/add.ts:19");`);
    expect(parses(out.text)).toEqual([]);
  });

  it('takes a closing brace and a hoisted function inside a block for the block that holds them', () => {
    expect(at([27]).at).toEqual([19]);
    expect(at([21, 24]).at).toEqual([19]);
  });

  it('reads past strings, templates and regexes, so a bracket in one opens nothing', () => {
    expect(at([20, 23, 25, 26]).at).toEqual([20, 22, 25, 26]);
    expect(parses(at([20, 23, 25, 26]).text)).toEqual([]);
  });

  it('takes a cut for the statement it stood before; past the file’s end, for the last at the top', () => {
    expect(at([], [27]).at).toEqual([19]);
    expect(at([], [26]).at).toEqual([26]);
    expect(at([], [32]).at).toEqual([31]);
  });

  it('needs none for a blank line, a comment or a type, and says an import none can stand for as missed', () => {
    expect(at([28, 29, 30])).toMatchObject({ at: [], missed: [] });
    expect(at([1, 3])).toMatchObject({ at: [3], missed: [1] });
  });

  it('every place at once still parses, every line where it was', () => {
    const all = Array.from({ length: 31 }, (_, i) => i + 1);
    const out = at(all, [5, 32]);
    expect(out.missed).toEqual([1]);
    expect(out.text.split('\n')).toHaveLength(31);
    expect(parses(out.text)).toEqual([]);
  });
});

describe('what TypeScript erases (S174)', () => {
  const SOURCE = [
    "import type {", // 1
    '  Check,', // 2
    "} from './verify.js';", // 3
    'type Kind =', // 4
    "  | 'a'", // 5
    "  | 'b';", // 6
    'export type Deps = Readonly<', // 7
    '  Record<string, number>', // 8
    '> &', // 9
    '  { readonly probe?: Kind };', // 10
    'interface Box', // 11
    '  extends Deps {', // 12
    '  size: number;', // 13
    '}', // 14
    'export const run = (d: Deps): number => {', // 15
    '  type Local =', // 16
    '    | 1', // 17
    '    | 2;', // 18
    '  const one: Local = 1;', // 19
    '  return one + Object.keys(d).length;', // 20
    '};', // 21
  ].join('\n');
  const at = (added: readonly number[], cut: readonly number[] = []): ReturnType<typeof planted> => planted(SOURCE, 'src/erased.ts', { added, cut });

  it('needs no throw for any line of a type, an interface or a type-only import over several lines, nor misses one', () => {
    expect(at([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18])).toMatchObject({ at: [], missed: [] });
    expect(at([], [5, 6, 8, 9, 10, 12, 13, 17])).toMatchObject({ at: [], missed: [] });
  });

  it('still takes a throw for each line that runs, beside the erased ones, and misses a static import as before', () => {
    const all = Array.from({ length: 21 }, (_, i) => i + 1);
    expect(at(all)).toMatchObject({ at: [15, 19, 20], missed: [] });
    expect(at([], [4, 19])).toMatchObject({ at: [19], missed: [4] });
    expect(planted(`import { a } from './a.js';\n${SOURCE}`, 'src/erased.ts', { added: [1, 3, 20], cut: [] })).toMatchObject({ at: [20], missed: [1] });
  });

  it('needs no throw for a call-looking member in a brace opened past the interface line', () => {
    const box = ['interface Box', '  extends Deps {', '  size(): number;', '  at(i: number): string;', '}', 'export const n = 1;'].join('\n');
    expect(planted(box, 'src/erased.ts', { added: [1, 2, 3, 4, 5, 6], cut: [] })).toMatchObject({ at: [6], missed: [] });
    expect(planted(box, 'src/erased.ts', { added: [], cut: [3, 4] })).toMatchObject({ at: [], missed: [] });
  });

  it('never takes a call over several lines after a type alias with no semicolon for type: each of its lines is missed', () => {
    const after = ['type A = string', 'run(1,', '  2);'].join('\n');
    expect(planted(after, 'src/erased.ts', { added: [2, 3], cut: [] })).toMatchObject({ at: [], missed: [2, 3] });
  });

  it('needs no throw for an indexed access over several lines under a type alias, yet takes one for the same in code', () => {
    const access = ['type T =', '  Values[', '    keyof Values', '  ];', 'type U = A |', '  B[', '    K', '  ];'].join('\n');
    expect(planted(access, 'src/erased.ts', { added: [1, 2, 3, 4, 5, 6, 7, 8], cut: [] })).toMatchObject({ at: [], missed: [] });
    expect(planted(access, 'src/erased.ts', { added: [], cut: [3, 4, 7, 8] })).toMatchObject({ at: [], missed: [] });
    const code = ['const v =', '  values[', '    k', '  ];'].join('\n');
    expect(planted(code, 'src/erased.ts', { added: [2, 3, 4], cut: [] })).toMatchObject({ at: [1], missed: [] });
  });
});
