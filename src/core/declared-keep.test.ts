// What a landing does with a branch's declaration, decided from its facts alone; the git side is read in
// `harness/declared-ratchet.test.ts` on real repos.
import { describe, expect, it } from 'vitest';
import { err, ok } from './result.js';
import { KEPT_NO, OFFERS, askedChecks, keepFor, gatesSome, keepOf, keptLine, keptNoOf, noCleared, offerWords, type KeepBy, type Moved } from './declared-keep.js';

const FIRST: Moved = { tighter: ["adds the check 'unit'"], looser: [], first: true };
const MORE: Moved = { tighter: ["adds the check 'e2e'"], looser: [] };
const LOOSER: Moved = { tighter: [], looser: ["removes the check 'unit'"] };
const BY: KeepBy = { asked: false, alone: false, no: false, pending: false };

describe('keepOf', () => {
  it('lands what tightens a declared project, and asks wherever the branch loosens — asked or not', () => {
    expect([keepOf(null, BY), keepOf(MORE, BY), keepOf(LOOSER, BY), keepOf(LOOSER, { ...BY, asked: true })]).toEqual(['land', 'land', 'ask', 'ask']);
  });

  it('asks about first checks nobody asked for, keeps them out quietly after a no or beside a waiting card, and lands them for /checks', () => {
    expect([keepOf(FIRST, BY), keepOf(FIRST, { ...BY, no: true }), keepOf(FIRST, { ...BY, pending: true }), keepOf(FIRST, { ...BY, asked: true, no: true })]).toEqual(['ask', 'kept-no', 'pending', 'land']);
  });

  it('always asks where the check file is the whole work, a no kept or a card waiting', () => {
    expect([keepOf(FIRST, { ...BY, alone: true, no: true }), keepOf(FIRST, { ...BY, alone: true, pending: true })]).toEqual(['ask', 'ask']);
  });
});

describe('the words', () => {
  it('says on the merge line why yours was kept, and never that a card asks where none does', () => {
    expect(keptLine(MORE, 'land', '4')).toBe(".briefy.json tightened: adds the check 'e2e'");
    expect(keptLine(FIRST, 'ask', '4')).toContain('a card asks whether to take it');
    expect(keptLine(FIRST, 'pending', '4')).toContain('git show refs/briefy/declared-kept/4:.briefy.json');
    expect([keptLine(FIRST, 'kept-no', '4').includes('a card asks'), keptLine(FIRST, 'kept-no', '4')]).toEqual([false, "kept this project without checks, as you chose — the worker's version adds the check 'unit'; /checks ci adds them"]);
    expect([keptLine(FIRST, 'pending', '4').includes('a card asks'), keptLine(FIRST, 'pending', '4').includes('already asks')]).toEqual([false, true]);
    expect(keptLine(null, 'land', '4')).toBe('');
  });

  it('says on the line and on the card that a no to first checks also keeps out the build the same file holds', () => {
    const film: Moved = { ...FIRST, builds: ['out/final.mp4'] };
    expect([keptLine(film, 'kept-no', '4').endsWith('; the same file holds the build of out/final.mp4, which stays out with them'), keptLine(FIRST, 'kept-no', '4').includes('build')]).toEqual([true, false]);
    expect(offerWords('4', film).leave).toContain('the build of out/final.mp4');
  });

  it('counts only a /checks task typed here as asked', () => {
    expect([askedChecks({ kind: 'command', ref: '/checks' }), askedChecks({ kind: 'command', ref: '' }), askedChecks({ kind: 'mcp', ref: '/checks' }), askedChecks(undefined)]).toEqual([true, false, false, false]);
  });
});

/** A repo as git answers: a fork, what the branch changed, the kept no, and the offers waiting. */
const reader = (o: { readonly changed: string; readonly no: boolean; readonly offers: readonly string[]; readonly moved: (from: string, to: string) => Moved | null }) => {
  const ran: string[][] = [];
  return {
    ran,
    r: {
      git: (args: readonly string[]) => {
        ran.push([...args]);
        if (args[0] === 'merge-base') return Promise.resolve(ok('fork\n'));
        if (args[0] === 'diff') return Promise.resolve(ok(o.changed));
        if (args[0] === 'rev-parse') return Promise.resolve(o.no ? ok(KEPT_NO) : err('no such ref'));
        if (args[0] === 'for-each-ref') return Promise.resolve(ok(o.offers.join('\n')));
        return Promise.resolve(ok(''));
      },
      moved: (from: string, to: string) => Promise.resolve(o.moved(from, to)),
    },
  };
};

describe('keepFor', () => {
  it('reads first checks from the fork, and whether another first offer waits as it reads now', async () => {
    const waiting = reader({ changed: '.briefy.json\nWORK.md\n', no: false, offers: [`${OFFERS}4`], moved: () => FIRST });
    expect((await keepFor(waiting.r, { branch: 'feat/x' })).keep).toBe('pending');
    const answered = reader({ changed: '.briefy.json\nWORK.md\n', no: false, offers: [`${OFFERS}4`], moved: (from) => (from === 'fork' ? FIRST : MORE) });
    expect((await keepFor(answered.r, { branch: 'feat/x' })).keep).toBe('ask');
  });

  it('asks where the branch is the check file alone or the user drove it, a no kept', async () => {
    const alone = reader({ changed: '.briefy.json\n', no: true, offers: [], moved: () => FIRST });
    expect((await keepFor(alone.r, { branch: 'feat/x' })).keep).toBe('ask');
    const drove = reader({ changed: '.briefy.json\nWORK.md\n', no: true, offers: [], moved: () => FIRST });
    expect([(await keepFor(drove.r, { branch: 'feat/x', origin: { kind: 'room', ref: '' } })).keep, (await keepFor(drove.r, { branch: 'feat/x' })).keep]).toEqual(['ask', 'kept-no']);
  });

  it('only reads: a /checks task that would land clears nothing here, since its landing may still be refused', async () => {
    const asked = reader({ changed: '.briefy.json\n', no: true, offers: [], moved: () => FIRST });
    expect((await keepFor(asked.r, { branch: 'feat/x', origin: { kind: 'command', ref: '/checks' } })).keep).toBe('land');
    expect(asked.ran.some((a) => a[0] === 'update-ref')).toBe(false);
  });
});

describe('gatesSome', () => {
  // The same count that makes a branch's checks the first: slow checks gate, a check that only keeps files does not.
  it('counts gating and slow checks, not a build that keeps files', () => {
    const run = { name: 'test', run: 'true' }, build = { name: 'render', run: 'true', keeps: ['out.mp4'] };
    expect([gatesSome({ checks: [] }), gatesSome({ checks: [build] }), gatesSome({ checks: [run] }), gatesSome({ checks: [], slowChecks: [{ name: 'e2e', verdict: 'true' }] })]).toEqual([false, false, true, true]);
  });
});

describe('keptNoOf', () => {
  // A door that refuses on the no reads three answers, never two: a git that failed is not a project with no answer.
  it('reads a no where the ref is listed, none where it is not, and unread where git failed', async () => {
    const said = (r: Awaited<ReturnType<Parameters<typeof keptNoOf>[0]>>) => keptNoOf(() => Promise.resolve(r));
    expect([await said(ok(`${KEPT_NO}\n`)), await said(ok('')), await said(ok(`${KEPT_NO}/later\n`)), await said(err('fatal: not a git repository'))]).toEqual(['no', 'none', 'none', 'unread']);
  });
});

describe('noCleared', () => {
  it('says nothing where the no went, and that it still stands, why and the way to take it away where git kept it', async () => {
    const asked: (readonly string[])[] = [];
    const on = (r: Awaited<ReturnType<Parameters<typeof noCleared>[0]>>) => noCleared((args) => { asked.push(args); return Promise.resolve(r); });
    expect([await on(ok('')), await on(err('fatal: cannot lock ref'))]).toEqual(['', `this project's no to checks still stands, so a first check file is not offered (cannot lock ref) — \`git update-ref -d ${KEPT_NO}\` takes it away`]);
    expect(asked).toEqual([['update-ref', '-d', KEPT_NO], ['update-ref', '-d', KEPT_NO]]);
  });
});
