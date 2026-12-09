// Strays row 4 C, read in time linear in the side (row 41): what a case's spelling and body are, which is what the
// regexes these readings replaced said they were. How fast each is read is `output-speed.test.ts`'s to hold.
import { describe, expect, it } from 'vitest';
import { caseNames, casesIn, hasHostCases, importsOf, inSource, JS, testAliases, withAliases } from './cases.js';

/** Rust's cases, read from one side of a source file. */
const rust = (text: string): readonly string[] | string | undefined => {
  const lang = inSource('a.rs');
  return lang && casesIn(text, lang);
};

describe('a case read out of a source file', () => {
  it('steps over a string that closes, and past a quote that never does — as the regex did', () => {
    expect(rust('#[test]\nfn a() { let s = "}"; let t = "\\"; }\n')).toEqual(['#[test]fna(){lets="}";lett="\\";}']);
  });

  it('reads a `.each` table as part of the spelling where a call follows it, and the call alone where none does', () => {
    expect(JS.cases('test.each([1, 2])("n", () => {})')).toEqual([{ index: 0, end: 18 }]);
    expect(JS.cases('test.each(table')).toEqual([{ index: 0, end: 10 }]);
  });

  // S91: a condition is read to its own `)`, not the first one inside it, and one with no call after it binds a name.
  it('reads a condition as part of the spelling where a call follows it, and a name bound to one as no case', () => {
    expect(JS.cases("it.skipIf(!has('a') || b())('n', () => {})")).toEqual([{ index: 0, end: 28 }]);
    expect(JS.cases('const x = it.skipIf(c);\nexport const onHost = test.runIf(f(g()));\n')).toEqual([]);
    expect(JS.cases('it.skipIf(c')).toEqual([{ index: 0, end: 10 }]);
  });

  it('counts the cases a bound or imported name spells, only where it is named', () => {
    const text = "import { onHost as host, other } from '../workers/jail-fixture.js';\nconst maybe = it.runIf(c);\nhost('a', f);\nmaybe('b', f);\nother('c', f);\n";
    expect(testAliases(text)).toEqual(['maybe']);
    expect(importsOf(text)).toEqual([
      { name: 'onHost', local: 'host', from: '../workers/jail-fixture.js' },
      { name: 'other', local: 'other', from: '../workers/jail-fixture.js' },
    ]);
    expect(JS.cases(text)).toEqual([]);
    expect(caseNames(text, withAliases(JS, ['host', 'maybe']))).toEqual(['a', 'b']);
    expect(hasHostCases(text)).toBe(true);
    expect(hasHostCases("import { onSocket as socket } from '../workers/jail-fixture.js'; socket.each([1])('connects %s', f);")).toBe(true);
    expect(hasHostCases("import { onSocket as socket } from '../workers/jail-fixture.js'; socket.concurrent.each([1])('connects %s', f);")).toBe(true);
    expect(hasHostCases("onHost.concurrent.each([1])('runs %s', f);")).toBe(true);
    expect(caseNames("onHost.concurrent.each([1])('runs %s', f);", withAliases(JS, ['onHost']))).toEqual(['runs %s']);
    expect(hasHostCases("onHost.skipIf(missing())('runs', f); onSocket('connects', f);")).toBe(true);
    expect(hasHostCases("import { onHost, onSocket } from '../workers/jail-fixture.js'; it('ordinary', f);")).toBe(false);
    expect(hasHostCases("// onHost('comment', f)\nconst s = \"onSocket('literal', f)\";\nit('ordinary', f);")).toBe(false);
  });

  it('names a case by its title, or by its spelling and its line', () => {
    expect(caseNames("it('a', f);\ntest.each([1])(\"b %s\", f);\nit.skipIf(c)(`c`, f);\nit(name, () => {});\n", JS)).toEqual(['a', 'b %s', 'c', 'it(name,()=>']);
    expect(caseNames('#[test]\nfn reads() {}\n#[tokio::test] async fn waits() {}\n', inSource('a.rs') ?? JS)).toEqual(['#[test]fnreads()', '#[tokio::test]asyncfnwaits()']);
  });

  it('reads cases nested in one another, each whole', () => {
    expect(rust('#[test]{ #[test]{ a } b }')).toEqual(['#[test]{#[test]{a}b}', '#[test]{a}']);
  });

  // Each case is read whole, so cases nested to a file's middle hold the square of it in text between them.
  it('does not read a side whose cases hold more text than four sides would', () => {
    const half = 40_000;
    const nested = `${'#[test]{'.repeat(half / 8)}${'}'.repeat(half)}`;
    expect(rust(nested)).toMatch(/^its cases hold \d+ characters between them, past the \d+ one side may$/u);
  });
});
