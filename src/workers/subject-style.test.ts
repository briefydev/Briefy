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

  it('types a title by what its branch states, else by what all its commits say, only where the repo types its subjects', () => {
    const typed = styleOf(['feat: add a route', 'fix: keep the order']), title = 'Keep the login redirect';
    expect(typedAs(title, typed, { branch: 'fix/login-redirect' })).toBe(`fix: ${title}`);
    expect(typedAs(title, typed, { branch: 'feat/login-redirect', commits: ['fix: keep it', 'fix(login)!: cover it'] })).toBe(`fix: ${title}`);
    expect(typedAs('docs: name the flag', typed, { branch: 'fix/name-the-flag' })).toBe('docs: name the flag');
    // Nobody said the kind of change, and the commits do not agree on one: no type is made up.
    for (const commits of [[], ['fix: keep it', 'test: cover it'], ['fix: keep it', 'cover it'], ['keep it', 'cover it']]) expect(typedAs(title, typed, { branch: 'feat/login-redirect', commits })).toBe(title);
    for (const none of [['Add the parser', 'Keep the order'], []]) expect(typedAs(title, styleOf(none), { branch: 'fix/login-redirect' })).toBe(title);
    expect(typedAs('', typed, { branch: 'fix/login-redirect' })).toBe('');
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
