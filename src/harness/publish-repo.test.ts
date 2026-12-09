// `/publish` (the owner's speed drive, 2026-09-25): Briefy makes the GitHub repo itself — private unless asked, named
// after the folder unless named — and never twice; "never push" stops it like every push of Briefy's.
import { describe, expect, it } from 'vitest';
import { basename } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { tempRepo } from '../workers/fixture.js';
import type { Asker } from './ask.js';
import { bootHarness } from './fixture.js';
import { whilePublishing } from './goal-publish.js';
import type { Gh } from './gh.js';
import { publishArgs, publishRepo } from './publish-repo.js';
import { bareOrigin, git } from './task-fixture.js';

const ghRecording = (calls: string[][]): Gh => (_cwd, args): Promise<Result<string, string>> => {
  calls.push([...args]);
  return Promise.resolve(ok('https://github.com/me/shop\n'));
};

/** `/publish` in `cwd` on a fresh store, and every gh call it made. */
const published = async (cwd: string, rest: readonly string[] = ['shop']): Promise<{ readonly said: Result<string, string>; readonly calls: readonly string[][] }> => {
  const calls: string[][] = [];
  const said = await publishRepo({ store: bootHarness().store, gh: ghRecording(calls) }, cwd, rest);
  return { said, calls };
};

describe('/publish', () => {
  it('reads a name and a visibility — private unless said — and a bare /publish makes nothing', async () => {
    expect(publishArgs(['shop'])).toEqual({ name: 'shop', visibility: 'private' });
    expect(publishArgs(['shop', 'public'])).toEqual({ name: 'shop', visibility: 'public' });
    expect(publishArgs([])).toBeNull();
    const cwd = await tempRepo();
    const bare = await published(cwd, []);
    expect(bare.said.ok && bare.said.value).toContain(`/publish ${basename(cwd)} makes a private GitHub repository`);
    expect(bare.calls).toEqual([]);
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
    const { said, calls } = await published(cwd);
    expect(said.ok && said.value.startsWith('already published')).toBe(true);
    expect(calls).toEqual([]);
  });

  it('makes one repo for two yeses at once', async () => {
    const cwd = await tempRepo();
    const calls: string[][] = [];
    const gh: Gh = async (at, args) => {
      const made = await ghRecording(calls)(at, args);
      git(at, ['remote', 'add', 'origin', 'https://github.com/me/shop.git']);
      return made;
    };
    const store = bootHarness().store;
    const said = await Promise.all(['shop', 'store'].map((name) => publishRepo({ store, gh }, cwd, [name])));
    expect(said.map((r) => r.ok && r.value.split(' ')[0])).toEqual(['published', 'already']);
    expect(calls).toHaveLength(1);
  });

  it('says it was the push that failed where the repo was made', async () => {
    const cwd = await tempRepo();
    const gh: Gh = (at) => {
      git(at, ['remote', 'add', 'origin', 'https://github.com/me/shop.git']);
      return Promise.resolve(err('the hook refused'));
    };
    const said = await publishRepo({ store: bootHarness().store, gh }, cwd, ['shop']);
    expect(said).toEqual(err('GitHub made shop, but pushing this branch to it failed: the hook refused — push it, then /publish shop'));
  });

  it('is stopped by the owner’s "never push", as every push of Briefy’s is', async () => {
    const cwd = await tempRepo();
    const h = bootHarness();
    h.curator.propose({ text: 'never push', kind: 'rule', tags: [], source: 'user', provenance: 'user', confidence: 1 });
    const calls: string[][] = [];
    expect((await publishRepo({ store: h.store, gh: ghRecording(calls) }, cwd, ['shop'])).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  // A yes is good for the rules it was given under: the making waits its turn in the folder, and a card may stand for days.
  it('makes nothing where "never push" is said while its making waits its turn behind other work', async () => {
    const cwd = await tempRepo();
    const h = bootHarness();
    const never = (): void => { h.curator.propose({ text: 'never push', kind: 'rule', tags: [], source: 'user', provenance: 'user', confidence: 1 }); };
    h.curator.propose({ text: 'ask me before push', kind: 'rule', tags: [], source: 'user', provenance: 'user', confidence: 1 });
    const calls: string[][] = [];
    let turn = (): void => undefined;
    const ahead = new Promise<void>((free) => { turn = free; });
    let carded = (): void => undefined;
    const asked = new Promise<void>((up) => { carded = up; });
    // Asked on the rule's card: other work takes the folder's turn, then the yes is given.
    const asker: Asker = { ...h.asker, ask: () => { void whilePublishing(cwd, () => ahead); carded(); return Promise.resolve('allow'); } };
    const said = publishRepo({ store: h.store, asker, gh: ghRecording(calls) }, cwd, ['shop']);
    await asked;
    // The yes is read and the making has joined the folder's turn by the next tick: nothing between them reads a disk.
    await new Promise<void>((later) => { setImmediate(later); });
    never();
    turn();
    expect(await said).toEqual(err('no repo was made: delivery authorization changed while work was awaiting checks; authorize the current action again'));
    expect(calls).toEqual([]);
  });
});
