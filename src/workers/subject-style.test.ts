import { describe, expect, it } from 'vitest';
import { commitFiles, tempDir, tempRepo } from './fixture.js';
import { cased, recentSubjects, styleOf, typedAs } from './subject-style.js';

describe('the commit subject style a repo keeps', () => {
  it('reads Conventional Commits where most subjects are, past git’s own merge and revert lines', () => {
    expect(styleOf(['feat: add a route', 'fix(core): keep the order', 'Merge branch x', 'Revert "feat: y"', 'Tidy up'])).toEqual({ kind: 'conventional' });
  });

  it('reads a plain style’s first letter and full stop off most of its subjects', () => {
    expect(styleOf(['Add the parser.', 'Keep the order.', 'tidy up'])).toEqual({ kind: 'plain', capital: true, stop: true });
    expect(styleOf(['add the parser', 'keep the order', 'Tidy up.'])).toEqual({ kind: 'plain', capital: false, stop: false });
    // A type with no space after its colon is not the convention, and one in three is not most.
    expect(styleOf(['feat:add', 'Add the parser', 'Keep the order'])).toEqual({ kind: 'plain', capital: true, stop: false });
  });

  // The first-run walk, 2026-11-28: a repo whose subjects open lower-case got "rEADME now documents the search and
  // export commands" for a worker's "README now documents…".
  it('sets a headline’s first letter only where its first word is a plain word', () => {
    expect(cased('Add a search command', { capital: false })).toBe('add a search command');
    expect(cased('add a search command', { capital: true })).toBe('Add a search command');
    for (const kept of ['README now documents the search command', 'TypeScript conversion of the store', 'list(tag) now ignores case', '`count` prints how many links', 'API keys are read once']) {
      expect([cased(kept, { capital: false }), cased(kept, { capital: true })]).toEqual([kept, kept]);
    }
  });

  it('types a title as its branch is named, only where the repo types its subjects and the title has none', () => {
    const typed = styleOf(['feat: add a route', 'fix: keep the order']);
    expect(typedAs('Keep the login redirect', 'fix/login-redirect', typed)).toBe('fix: Keep the login redirect');
    expect(typedAs('docs: name the flag', 'feat/name-the-flag', typed)).toBe('docs: name the flag');
    // A branch somebody else named says no type.
    for (const branch of ['someone/login', 'login', 'constructor/x']) expect(typedAs('Keep the login redirect', branch, typed)).toBe('Keep the login redirect');
    for (const none of [['Add the parser', 'Keep the order'], []]) expect(typedAs('Keep the login redirect', 'fix/login-redirect', styleOf(none))).toBe('Keep the login redirect');
    expect(typedAs('', 'fix/login-redirect', typed)).toBe('');
  });

  it('knows nothing from no subjects, blank ones or only git’s own', () => {
    for (const none of [[], ['', '  '], ['Merge branch main into x']]) expect(styleOf(none)).toEqual({ kind: 'unknown' });
  });

  it('reads the checkout’s own log, newest first, and nothing where there is no repo', async () => {
    const dir = await tempRepo();
    await commitFiles(dir, { 'a.txt': 'a\n' }, 'feat: add a');
    await commitFiles(dir, { 'b.txt': 'b\n' }, 'fix: keep b');
    expect(await recentSubjects(dir)).toEqual(['fix: keep b', 'feat: add a', 'init']);
    expect(await recentSubjects(dir, 'HEAD~1')).toEqual(['feat: add a', 'init']);
    expect(await recentSubjects(await tempDir())).toEqual([]);
  });
});
