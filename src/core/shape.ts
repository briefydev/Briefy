// What a path in a line is: a file this repo's checks never run.

/** A file this repo's checks do not run: prose, a licence, a changelog. Read from the name, as `isTestFile` is —
 *  a repo that really does compile its docs says so in a check, and a check is what decides a tester. */
const TEXT_NAME = /\.(?:md|markdown|mdx|txt|rst|adoc)$|(?:^|\/)(?:licen[cs]e|copying|notice|authors|contributors|changelog|readme)$/iu;
export const isTextFile = (path: string): boolean => TEXT_NAME.test(path);
