// One rival's test file read off its run (`race-cases.ts`), in the words vitest 4.1.11 and node 24's own runner printed
// when run by hand on 2026-11-16, and what such a file needs that a build has not got.
import { describe, expect, it } from 'vitest';
import { fileRunOf, judged, lacking } from './race-cases.js';

const VITEST_UNLOADED = ` ❯ b.test.js (0 test)

⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  b.test.js [ b.test.js ]
Error: Cannot find module './missing.js' imported from /tmp/app/b.test.js
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

 Test Files  1 failed (1)
      Tests  no tests`;
const VITEST_RED = ` ❯ a.test.js (2 tests | 1 failed) 5ms
     × eighteen is adult 3ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  a.test.js > adult > eighteen is adult
AssertionError: expected false to be true // Object.is equality

 ❯ a.test.js:4:53

 Test Files  1 failed (1)
      Tests  1 failed | 1 passed (2)`;
const NODE_UNLOADED = `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/tmp/app/missing.js' imported from /tmp/app/n2.test.js
✖ n2.test.js (33.381625ms)
ℹ tests 1
ℹ pass 0
ℹ fail 1`;
const NODE_RED = `✖ eighteen is adult (0.847083ms)
ℹ tests 1
ℹ pass 0
ℹ fail 1

✖ failing tests:

test at n1.test.js:4:1
✖ eighteen is adult (0.847083ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`;
const red = (evidence: string) => fileRunOf({ name: 'test', ok: false, evidence });

describe('fileRunOf', () => {
  it('reads a file vitest could not load as unloaded, and each failed case by its full name with its error', () => {
    expect(red(VITEST_UNLOADED)).toEqual({ kind: 'unloaded', why: "Error: Cannot find module './missing.js' imported from /tmp/app/b.test.js" });
    expect(red(VITEST_RED)).toEqual({ kind: 'red', ran: 2, cases: new Map([['a.test.js > adult > eighteen is adult', 'AssertionError: expected false to be true // Object.is equality']]) });
    expect(fileRunOf({ name: 'test', ok: false, evidence: VITEST_RED, timedOut: true })).toEqual({ kind: 'unknown', why: 'it ran past its time' });
  });

  it('reads node’s own runner, which names no case and counts an unloaded file as a failed test, by its words', () => {
    expect(red(NODE_UNLOADED)).toEqual({ kind: 'unloaded', why: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/tmp/app/missing.js' imported from /tmp/app/n2.test.js" });
    expect(red(NODE_RED)).toEqual({ kind: 'red', ran: 1, cases: null });
    // Its file is one unit: a failure where its author's run was green, never where the author's was red too.
    expect(judged('n1.test.js', red(NODE_RED), { author: { kind: 'green', ran: 1 }, lacks: [] }).failed).toEqual(['n1.test.js']);
    expect(judged('n1.test.js', red(NODE_RED), { author: red(NODE_RED), lacks: [] }).failed).toEqual([]);
  });
});

describe('lacking', () => {
  const tree: Readonly<Record<string, string>> = {
    'src/age.ts': 'export const adult = (age: number): boolean => age >= 18;\nexport { adult as grown };\nexport type Age = number;\n',
    'src/all.ts': "export * from './age.js';\n",
  };
  const read = (path: string): Promise<string | null> => Promise.resolve(tree[path] ?? null);

  it('names a module that is gone and a name the module does not export', async () => {
    const text = "import { adult, grown, LIMIT } from './age.js';\nimport { helper } from './helper.js';\nimport { it } from 'vitest';\n";
    expect(await lacking(text, 'src/age.test.ts', read)).toEqual(['LIMIT from ./age.js', './helper.js']);
  });

  it('never names a type, which nothing runs, or what an export of everything may hold', async () => {
    expect(await lacking("import { type Missing, adult } from './age.js';\nimport { anything } from './all.js';\n", 'src/age.test.ts', read)).toEqual([]);
  });
});
