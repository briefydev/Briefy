// What a path in a line is: a file this repo's checks never run, and the paths a line spells out.

/** A file this repo's checks do not run: prose, a licence, a changelog. Read from the name, as `isTestFile` is —
 *  a repo that really does compile its docs says so in a check, and a check is what decides a tester. */
const TEXT_NAME = /\.(?:md|markdown|mdx|txt|rst|adoc)$|(?:^|\/)(?:licen[cs]e|copying|notice|authors|contributors|changelog|readme)$/iu;
export const isTextFile = (path: string): boolean => TEXT_NAME.test(path);

/** A path as a line spells one: `src/a.ts`, `test/slug.test.js`, `README.md` — a slash, or a dotted extension. A
 *  bare word is never a path, or "slugify" in "a test file for slugify" would be one and every line would read
 *  as code. Each is read from the start of its run (row 41): a path from the first of its characters, a file name from
 *  its run's first word — every later start in a run reads to the same end, and one long word cost its square. */
const PATH = /(?<![\w@.-])[\w@.-]+(?:\/[\w@.-]+)+|\b\w(?<!\w[.-]*\w)[\w.-]*\.[a-z]{1,6}\b/giu;
export const pathsIn = (text: string): readonly string[] => [...text.matchAll(PATH)].map((m) => m[0]);
