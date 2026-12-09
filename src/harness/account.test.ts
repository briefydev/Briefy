// The drive's #3 committed a LICENSE naming the plan account's email address (T60 row 1). The address was in no
// file of that repo, in no line the developer typed and in no card — it arrives with a vendor SDK's own session
// prompt. These are the two halves of the reading that catches it: what a repo can account for, and what is left.
import { describe, expect, it } from 'vitest';
import { fixtureRepo, gitSync, tempRepo } from '../workers/fixture.js';
import { addressesIn, repoAddresses, strangerIn, whyStranger } from './account.js';

/** The drive's own two: the account's, and the identity that checkout committed under. */
const ACCOUNT = 'the-account@mail.example';
const DEVELOPER = 'this-checkout@repo.example';

describe('the addresses a text names', () => {
  it('finds one however it is written in, and folds case', () => {
    expect(addressesIn(`SHALL name ${ACCOUNT}'s associated copyright holder`)).toEqual([ACCOUNT]);
    expect(addressesIn('Copyright (c) 2026 <A.Dev+briefy@sub.example.co.uk>')).toEqual(['a.dev+briefy@sub.example.co.uk']);
    expect(addressesIn(`${ACCOUNT} and ${ACCOUNT.toUpperCase()}`)).toEqual([ACCOUNT]);
  });

  it('finds none in a spec that names none', () => {
    expect(addressesIn('Accept: WHEN the file is added, THE SYSTEM SHALL carry the MIT licence text in LICENSE')).toEqual([]);
    expect(addressesIn('see src/index.ts@main and the @todo tag')).toEqual([]);
  });
});

describe('what a repo can account for', () => {
  it('is the identity it commits under, and everyone who has written in it', async () => {
    const repo = await fixtureRepo({ 'README.md': 'hello\n' }, 'base');
    gitSync(repo, ['config', 'user.email', DEVELOPER]);
    expect(await repoAddresses(repo)).toContain(DEVELOPER);
  });

  // A folder that is not a repo yet, or one with no identity configured, accounts for nobody — which is the right
  // answer rather than a reason to let anything through: an address in its spec came from somewhere else.
  it('is nothing at all where there is no git identity to read', async () => {
    expect(await repoAddresses(await tempRepo())).not.toContain(ACCOUNT);
  });
});

describe('the address that is left', () => {
  const repo = [DEVELOPER];

  it('is the account’s, which nothing here asked for', () => {
    expect(strangerIn({ named: [ACCOUNT], asked: 'add an MIT LICENSE naming the copyright holder', repo })).toBe(ACCOUNT);
  });

  it('is none where the developer asked for it, or the card records it, or the repo commits under it', () => {
    expect(strangerIn({ named: [ACCOUNT], asked: `add a CODEOWNERS naming ${ACCOUNT}`, repo })).toBe('');
    expect(strangerIn({ named: [ACCOUNT], asked: `the project\nmaintainer: ${ACCOUNT}`, repo })).toBe('');
    expect(strangerIn({ named: [DEVELOPER], asked: 'add an MIT LICENSE', repo })).toBe('');
  });

  it('names it and says where it came from', () => {
    expect(whyStranger(ACCOUNT)).toContain(ACCOUNT);
    expect(whyStranger(ACCOUNT)).toContain('/resume');
  });
});
