// The object of the ask, read from the line (T59). Every case here is one the developer drive of 2026-09-21
// filed or one the reading must not break: a test file and a licence are not production code, a helper with a
// CLI is, and a line that asks for both asks for both.
import { describe, expect, it } from 'vitest';
import { aboutOf, ceilingFor, forbidden, isTextFile, objectOf, shapeOf, writesCode, type Shape } from './shape.js';

describe('a file the repo’s checks do not run', () => {
  it('is prose, a licence or a changelog, by name', () => {
    for (const path of ['README.md', 'docs/install.md', 'LICENSE', 'LICENCE.txt', 'COPYING', 'NOTICE', 'CHANGELOG.md', 'notes.txt', 'doc/guide.rst']) expect(isTextFile(path)).toBe(true);
    for (const path of ['src/index.ts', 'test/slug.test.js', 'package.json', 'src/license.ts', 'scripts/readme.sh']) expect(isTextFile(path)).toBe(false);
  });
});

describe('what a line is about', () => {
  // The drive's own three lines, and what each one is.
  it('reads the drive’s three lines: a test file, a licence, a helper with a cli', () => {
    expect(objectOf('add a test file for slugify in test/slug.test.js')).toBe('tests');
    expect(objectOf('add an MIT LICENSE naming the copyright holder')).toBe('text');
    expect(objectOf('add a truncate helper in src/truncate.js and wire it to the cli')).toBe('code');
  });

  it('reads the object from a path where the line names one, and from the word where it does not', () => {
    expect(objectOf('update test/slug.test.js')).toBe('tests');
    expect(objectOf('update README.md')).toBe('text');
    expect(objectOf('update src/slugify.js')).toBe('code');
    expect(objectOf('add tests for the parser')).toBe('code'); // a parser is code, whatever else the line names
    expect(objectOf('add a test file')).toBe('tests');
  });

  // "a README section on how to run the tests" is a README; the tests are what the section is about.
  it('takes the object named first where a line names two kinds of file', () => {
    expect(objectOf('write a README section on how to run the tests')).toBe('text');
    expect(objectOf('add a test file for the docs command')).toBe('code'); // …and a command is still code
  });

  // One clause of code makes the line code: the omissions the parser's half earns are not the test file's to lose.
  it('is code when any clause of it is, however the line is joined', () => {
    expect(objectOf('add tests and fix the parser')).toBe('code');
    expect(objectOf('add a LICENSE, a README and a --json flag')).toBe('code');
    expect(objectOf('add a LICENSE and a README')).toBe('text');
    expect(objectOf('add a test file and a LICENSE')).toBe('tests'); // the weaker of the two: a test file is run
  });

  it('is nothing at all for a line that names no object it can read', () => {
    expect(objectOf('add a todo app')).toBeNull();
    expect(objectOf('make it faster')).toBeNull();
  });

  // **A test word inside a command names the runner, not the object** — measured against the 56 implement lines
  // this owner has filed (2026-09-22): not one of them changes under this rule, and these four stop reading as
  // tasks about writing tests. A config file is not a test file, whatever command it happens to name.
  it('does not read a command’s own test word as the object', () => {
    expect(objectOf('add a workflow file that runs npm test on push')).toBeNull();
    expect(objectOf('add a github action that runs the tests nightly')).toBeNull();
    expect(objectOf('run the test suite and report what fails')).toBeNull();
    expect(objectOf('write a README section on how to run the tests')).toBe('text');
  });

  // …but a path outranks a word, so a line that names a real test file is still about that file.
  it('still reads the test file a line names, command or no command', () => {
    expect(objectOf('add test/slug.test.js and check it with npm test')).toBe('tests');
    expect(objectOf('add a test file for slugify')).toBe('tests');
  });
});

describe('the shape: the object first, the verb second', () => {
  it('is the object where the line has one, even under a verb that would say otherwise', () => {
    expect(shapeOf('fix the README', 'implement')).toBe('text');
    expect(shapeOf('rename the headings in docs/install.md', 'implement')).toBe('text');
    expect(shapeOf('add a test file for slugify', 'implement')).toBe('tests');
  });

  it('is the verb where the object is code or unnamed, as it always was', () => {
    expect(shapeOf('fix the crash in src/parser.ts', 'implement')).toBe('fix');
    expect(shapeOf('refactor src/parser.ts', 'implement')).toBe('refactor');
    expect(shapeOf('add a todo app', 'implement')).toBe('implement');
    expect(shapeOf('read the docs and tell me the first step', 'browse')).toBe('none');
  });

  // The task's own text, never its clauses: a `Done when:` that mentions a bug does not make the line a fix.
  it('reads the task’s own text and not the clauses under it', () => {
    expect(shapeOf('add a slug helper\nDone when: the bug is gone', 'implement')).toBe('implement');
  });

  it('says which shapes write code for a runner to run — the two a tester is for', () => {
    const writes: readonly Shape[] = ['implement', 'fix', 'refactor'];
    const does: readonly Shape[] = ['tests', 'text', 'none'];
    expect(writes.map(writesCode)).toEqual([true, true, true]);
    expect(does.map(writesCode)).toEqual([false, false, false]);
  });
});

describe('the ceiling a line’s object puts on its size', () => {
  // #3: "add an MIT LICENSE" was read `large`, and `large` bought a text file thirteen acceptance lines, a tester
  // and a session review.
  it('is trivial for a text file, small for a test file, and nothing at all for code', () => {
    expect(ceilingFor('add an MIT LICENSE')).toBe('trivial');
    expect(ceilingFor('write a README section on how to run the tests')).toBe('trivial');
    expect(ceilingFor('add a test file for slugify in test/slug.test.js')).toBe('small');
    expect(ceilingFor('add a truncate helper in src/truncate.js and wire it to the cli')).toBeNull();
    expect(ceilingFor('add a todo app')).toBeNull();
  });
});

describe('the one vocabulary, read from both sides', () => {
  it('reads what each template omission is about', () => {
    expect(aboutOf('render an empty state, never a blank screen or an empty array shown as an error')).toBe('behaviour');
    expect(aboutOf('report the error where the caller can see it, never swallow it')).toBe('behaviour');
    expect(aboutOf('validate it and refuse what it cannot use')).toBe('behaviour');
    expect(aboutOf('have a test covering the path it added')).toBe('tests');
    expect(aboutOf('say so in one line of the docs')).toBe('docs');
    expect(aboutOf('carry a type, never `any`')).toBe('types');
  });

  it('reads what an Out of scope line forbids — a kind by its word, a file by what it is', () => {
    expect([...forbidden(['implementation changes']).keys()].sort()).toEqual(['behaviour', 'types']);
    expect([...forbidden(['the README']).keys()]).toEqual(['docs']);
    expect([...forbidden(['docs/install.md']).keys()]).toEqual(['docs']);
    expect([...forbidden(['test/slug.test.js']).keys()]).toEqual(['tests']);
  });

  // "out of scope: the router" says where the task may not go, not that the code it does write may skip its
  // empty state. A bare source path forbids no kind at all.
  it('forbids nothing for a source path or a place', () => {
    expect(forbidden(['the router', 'src/todo.ts']).size).toBe(0);
  });

  it('keeps the line that forbade a kind, so the drop can name it', () => {
    expect(forbidden(['slugify implementation changes']).get('behaviour')).toBe('slugify implementation changes');
  });
});
