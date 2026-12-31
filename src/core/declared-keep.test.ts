// What a landing does with a branch's declaration, decided from its facts alone; the git side is read in
// `harness/declared-ratchet.test.ts` on real repos.
import { describe, expect, it } from 'vitest';
import { err, ok } from './result.js';
import { KEPT_NO, OFFERS, askedChecks, keepFor, keepOf, keptLine, type KeepBy, type Moved } from './declared-keep.js';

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
    expect(keptLine(MORE, 'land')).toBe(".briefy.json tightened: adds the check 'e2e'");
    expect(keptLine(FIRST, 'ask')).toContain('a card asks whether to take it');
    expect([keptLine(FIRST, 'kept-no').includes('a card asks'), keptLine(FIRST, 'kept-no')]).toEqual([false, "kept this project without checks, as you chose — the worker's version adds the check 'unit'; /checks ci adds them"]);
    expect([keptLine(FIRST, 'pending').includes('a card asks'), keptLine(FIRST, 'pending').includes('already asks')]).toEqual([false, true]);
    expect(keptLine(null, 'land')).toBe('');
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

  it('clears the no where a /checks task lands, and touches no ref for any other landing', async () => {
    const asked = reader({ changed: '.briefy.json\n', no: true, offers: [], moved: () => FIRST });
    expect((await keepFor(asked.r, { branch: 'feat/x', origin: { kind: 'command', ref: '/checks' } })).keep).toBe('land');
    expect(asked.ran).toContainEqual(['update-ref', '-d', KEPT_NO]);
    const plain = reader({ changed: 'WORK.md\n', no: true, offers: [], moved: () => MORE });
    expect((await keepFor(plain.r, { branch: 'feat/x' })).keep).toBe('land');
    expect(plain.ran.some((a) => a[0] === 'update-ref')).toBe(false);
  });
});
