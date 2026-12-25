// `/publish` (the owner's speed drive, 2026-09-25): Briefy makes the GitHub repo itself — private unless asked, named
// after the folder unless named — and never twice.
import { describe, expect, it } from 'vitest';
import { basename } from 'node:path';
import { CUT_OFF } from '../core/cut-off.js';
import { err, ok, type Result } from '../core/result.js';
import { tempRepo } from '../workers/fixture.js';
import { NO_CLIENT, WITHDRAWN } from './ask.js';
import type { Gh } from './gh.js';
import { publishArgs, publishRepo } from './publish-repo.js';
import { bareOrigin, git } from './task-fixture.js';

const ghRecording = (calls: string[][]): Gh => (_cwd, args): Promise<Result<string, string>> => {
  calls.push([...args]);
  return Promise.resolve(ok('https://github.com/me/shop\n'));
};

const YES = 'create and push';
const yes = (): Promise<string> => Promise.resolve(YES);

/** `/publish` in `cwd`, its card answered `answer`: what it said, every gh call it made, and each card it raised. */
const published = async (cwd: string, rest: readonly string[] = ['shop'], answer = YES): Promise<{ readonly said: Result<string, string>; readonly calls: readonly string[][]; readonly cards: readonly (readonly [string, readonly string[]])[] }> => {
  const calls: string[][] = [];
  const cards: (readonly [string, readonly string[]])[] = [];
  const ask = (text: string, options: readonly string[]): Promise<string> => { cards.push([text, options]); return Promise.resolve(answer); };
  const said = await publishRepo({ gh: ghRecording(calls), ask }, cwd, rest);
  return { said, calls, cards };
};

describe('/publish', () => {
  it('reads a name and a visibility — private unless said — and a bare /publish makes nothing', async () => {
    expect(publishArgs(['shop'])).toEqual({ name: 'shop', visibility: 'private' });
    expect(publishArgs(['shop', 'public'])).toEqual({ name: 'shop', visibility: 'public' });
    expect(publishArgs(['public', 'shop'])).toEqual({ name: 'shop', visibility: 'public' });
    expect(publishArgs([])).toBeNull();
    const cwd = await tempRepo();
    const bare = await published(cwd, []);
    expect(bare.said.ok && bare.said.value).toContain(`/publish ${basename(cwd)} makes a private GitHub repository`);
    expect([bare.calls, bare.cards]).toEqual([[], []]);
  });

  // A sentence handed on as its words named a repo after its first one, public where the word stood anywhere in it.
  it('reads no name out of more words than a name and a visibility, and makes nothing of them', async () => {
    for (const words of [['the', 'release', 'notes', 'on', 'the', 'public', 'site'], ['shop', 'store'], ['shop', 'public', 'private'], ['public']]) expect(publishArgs(words), words.join(' ')).toBeNull();
    const sentence = await published(await tempRepo(), ['the', 'release', 'notes', 'on', 'the', 'public', 'site']);
    expect([sentence.calls, sentence.cards]).toEqual([[], []]);
  });

  // It leaves the machine: one card says exactly what is made and from where, and only its yes makes it.
  it('asks on one card naming the repository, its visibility and the folder, and makes nothing on any other answer', async () => {
    const cwd = await tempRepo();
    for (const answer of ['cancel', NO_CLIENT, WITHDRAWN, '']) {
      const no = await published(cwd, ['shop', 'public'], answer);
      expect([no.said, no.calls], answer).toEqual([err(`nothing was published: no repository was made for ${cwd}`), []]);
      expect(no.cards).toEqual([[`Create the public GitHub repository “shop” on your account from ${cwd}, and push this branch to it? Anyone can read a public repository.`, [YES, 'cancel']]]);
    }
    const made = await published(cwd);
    expect(made.cards).toEqual([[`Create the private GitHub repository “shop” on your account from ${cwd}, and push this branch to it?`, [YES, 'cancel']]]);
    expect(made.calls).toHaveLength(1);
  });

  it('makes the repo through gh as the developer and pushes the branch', async () => {
    const cwd = await tempRepo();
    const { said, calls } = await published(cwd);
    expect(said).toEqual(ok('published — private repo https://github.com/me/shop, this branch pushed as its first'));
    expect(calls).toEqual([['repo', 'create', 'shop', '--private', '--source', cwd, '--remote', 'origin', '--push']]);
  });

  it('never makes a second one for a repo that already has an origin', async () => {
    const cwd = await tempRepo();
    bareOrigin(cwd);
    const { said, calls, cards } = await published(cwd);
    expect(said.ok && said.value.startsWith('already published')).toBe(true);
    expect([calls, cards]).toEqual([[], []]);
  });

  it('makes nothing on the yes of a phone that was cut off before it was begun', async () => {
    const cwd = await tempRepo(), calls: string[][] = [];
    const said = await publishRepo({ gh: ghRecording(calls), ask: (_text, _options, answeredOff) => { answeredOff(() => CUT_OFF); return yes(); } }, cwd, ['shop']);
    expect([said, calls]).toEqual([err(`GitHub did not make shop: ${CUT_OFF}`), []]);
  });

  it('makes one repo for two yeses at once', async () => {
    const cwd = await tempRepo();
    const calls: string[][] = [];
    const gh: Gh = async (at, args) => {
      const made = await ghRecording(calls)(at, args);
      git(at, ['remote', 'add', 'origin', 'https://github.com/me/shop.git']);
      return made;
    };
    const said = await Promise.all(['shop', 'store'].map((name) => publishRepo({ gh, ask: yes }, cwd, [name])));
    expect(said.map((r) => r.ok && r.value.split(' ')[0])).toEqual(['published', 'already']);
    expect(calls).toHaveLength(1);
  });

  it('says it was the push that failed where the repo was made', async () => {
    const cwd = await tempRepo();
    const gh: Gh = (at) => {
      git(at, ['remote', 'add', 'origin', 'https://github.com/me/shop.git']);
      return Promise.resolve(err('the hook refused'));
    };
    const said = await publishRepo({ gh, ask: yes }, cwd, ['shop']);
    expect(said).toEqual(err('GitHub made shop, but pushing this branch to it failed: the hook refused — push it, then /publish shop'));
  });
});
