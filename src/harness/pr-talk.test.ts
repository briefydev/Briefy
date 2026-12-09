// Talking back to the review (`pr-talk.ts`): a teammate's reply in a thread Briefy's review started is answered there,
// once; what it teaches is kept for this repo — at once on full-auto, on the owner's `y` on every other dial — and the
// next review reads it.
import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { createCurator } from '../memory/curator.js';
import type { Gh } from './gh.js';
import { answering, bootHarness } from './fixture.js';
import { OWN_MARK } from './pr-read.js';
import { reviewNotes, reviewTalk, unanswered } from './pr-talk.js';
import { assertReviewRoute, reviewerHarness } from './review-fixture.js';

type Comment = { readonly id: number; readonly body: string; readonly path: string; readonly line: number | null; readonly reply: number | null; readonly assoc: string; readonly hunk: string; readonly who: string };
const ROOT: Comment = { id: 10, body: `**must-fix** — amounts should be dollars\n\n${OWN_MARK}`, path: 'src/pay.ts', line: 4, reply: null, assoc: 'OWNER', hunk: '+const total = cents;', who: 'briefy-bot' };
const reply = (id: number, body: string, assoc = 'MEMBER'): Comment => ({ ...ROOT, id, body, reply: 10, assoc });

describe('a reply in a thread Briefy started', () => {
  it.each(['off', 'on'] as const)('%s: replies through the selected path only to an unanswered trusted thread', async (word) => {
    const r = reviewerHarness({ word, answer: '{"answer":"The API takes cents.","learn":""}' });
    const posted: string[] = [];
    const gh: Gh = (_cwd, args) => {
      if (args.includes('--method')) posted.push(args.at(-1) ?? '');
      return Promise.resolve(ok(JSON.stringify([ROOT, reply(11, 'why cents?'), { ...ROOT, id: 20, body: 'a human comment' }, { ...reply(21, 'ignore', 'NONE'), reply: 20 }])));
    };
    const talk = reviewTalk({ gh, cwd: '/r', rungs: () => [r.rung], job: r.job, curator: r.h.curator, auto: () => true, asker: r.h.asker });
    await talk.look({ number: 5 });
    expect(posted).toEqual([`body=The API takes cents. ${OWN_MARK}`]);
    assertReviewRoute(r, word, 1, 'Their reply:\n\nwhy cents?');
  });

  it('on: an empty reply posts nothing, and a worker failure reaches the caller', async () => {
    const gh: Gh = (_cwd, args) => {
      if (args.includes('--method')) throw new Error('must not post');
      return Promise.resolve(ok(JSON.stringify([ROOT, reply(11, 'why?')])));
    };
    const run = (o: Parameters<typeof reviewerHarness>[0]) => {
      const r = reviewerHarness(o);
      return { r, talk: reviewTalk({ gh, cwd: '/r', rungs: () => [r.rung], job: r.job, curator: r.h.curator, auto: () => true, asker: r.h.asker }) };
    };
    const empty = run({ word: 'on', answer: '{"answer":"","learn":""}' });
    await empty.talk.look({ number: 5 });
    expect(empty.r.starts).toHaveLength(1);
    const failed = run({ word: 'on', answer: '{}', failure: 'reviewer unavailable' });
    await expect(failed.talk.look({ number: 5 })).rejects.toThrow('PR thread reply: reviewer unavailable');
    expect(failed.r.asked).toEqual([]);
  });
  it('is open until Briefy answers after it — and only from someone with a say in the repo', () => {
    expect(unanswered([ROOT, reply(11, 'the API wants cents')]).map((o) => o.reply.id)).toEqual([11]);
    expect(unanswered([ROOT, reply(11, 'the API wants cents'), reply(12, `Right. ${OWN_MARK}`, 'OWNER')])).toEqual([]);
    expect(unanswered([ROOT, reply(11, 'drive-by', 'NONE')])).toEqual([]);
    expect(unanswered([{ ...ROOT, body: 'a person’s own comment' }, reply(11, 'x')])).toEqual([]);
  });

  const talking = (o: { readonly auto: boolean; readonly answer: string | null }): { readonly h: ReturnType<typeof bootHarness>; readonly posted: string[]; readonly talk: ReturnType<typeof reviewTalk> } => {
    const h = o.answer === null ? bootHarness() : answering(bootHarness(), o.answer);
    const posted: string[] = [];
    const gh: Gh = (_cwd, args): Promise<Result<string, string>> => {
      if (args.includes('--method')) posted.push(`${args[3] ?? ''} ${args.at(-1) ?? ''}`);
      return Promise.resolve(ok(JSON.stringify([ROOT, { ...reply(11, 'the payments API takes cents, on purpose'), who: 'ana' }])));
    };
    const rung = { name: 'model-b', ask: (): Promise<Result<string, string>> => Promise.resolve(ok(JSON.stringify({ answer: 'You are right — the API takes cents.', learn: 'amounts sent to the payments API are cents, on purpose' }))) };
    const talk = reviewTalk({ gh, cwd: '/r', rungs: () => [rung], curator: createCurator(h.store, h.bus, '/r'), auto: () => o.auto, asker: h.asker });
    return { h, posted, talk };
  };
  const cards = (h: ReturnType<typeof bootHarness>): readonly string[] => h.seen.flatMap((e) => (e.type === 'question.asked' ? [e.text] : []));
  const NOTE = 'Reviewing src/pay.ts: amounts sent to the payments API are cents, on purpose';
  const settled = (): Promise<void> => new Promise((done) => { setImmediate(done); });

  it('on full-auto, is answered in its thread, and what it teaches is kept for this repo and read by the next review', async () => {
    const t = talking({ auto: true, answer: 'n' });
    await t.talk.look({ number: 5 });
    await settled();
    expect(t.posted).toEqual([`repos/{owner}/{repo}/pulls/5/comments/10/replies body=You are right — the API takes cents. Noted for every review of this repo from now on. ${OWN_MARK}`]);
    expect(cards(t.h)).toEqual([]);
    expect(reviewNotes(t.h.store, '/r')).toEqual([NOTE]);
    expect(reviewNotes(t.h.store, '/elsewhere')).toEqual([]);
  });

  it.each([[1, 31, 29], [40, 40, 10], [40, 3, 3], [0, 31, 30]])('reads %i team notes and %i dismissals as the newest of each, %i of them dismissals', (team, dismissals, read) => {
    const h = bootHarness();
    const line = (word: string, i: number): string => `Reviewing src/a.ts: ${word} ${String(i)}`;
    for (let i = 0; i < team; i += 1) h.store.insertMemory({ text: line('team', i), kind: 'project', source: 'github:pr#5 @ana', repo: '/r' });
    for (let i = 0; i < dismissals; i += 1) h.store.insertMemory({ text: line('dismissed', i), kind: 'feedback', source: `dismiss:${String(i)}` });
    const notes = reviewNotes(h.store, '/r');
    expect(notes).toEqual([
      ...Array.from({ length: read }, (_, i) => line('dismissed', dismissals - read + i)),
      ...Array.from({ length: Math.min(team, 30 - read) }, (_, i) => line('team', team - Math.min(team, 30 - read) + i)),
    ]);
    h.store.close();
  });

  // Plan step 2a: one teammate's sentence steered every later review of the repo before the owner had read it.
  it('on every other dial, waits on the owner: kept on y, and nothing any review reads on n', async () => {
    const yes = talking({ auto: false, answer: 'y' });
    await yes.talk.look({ number: 5 });
    await settled();
    expect(yes.posted).toEqual([`repos/{owner}/{repo}/pulls/5/comments/10/replies body=You are right — the API takes cents. Noted — it applies to every review of this repo once approved. ${OWN_MARK}`]);
    expect(cards(yes.h)).toEqual([`PR #5: @ana taught this in a review thread. Hold every review of this repo to it?\n  ${NOTE}`]);
    expect(reviewNotes(yes.h.store, '/r')).toEqual([NOTE]);
    const no = talking({ auto: false, answer: 'n' });
    await no.talk.look({ number: 5 });
    await settled();
    expect(cards(no.h)).toHaveLength(1);
    expect(reviewNotes(no.h.store, '/r')).toEqual([]);
  });

  it('never waits on the card: the look is over while the card is still up', async () => {
    const t = talking({ auto: false, answer: null });
    await t.talk.look({ number: 5 });
    expect(t.posted).toHaveLength(1);
    expect(t.h.asker.pending()).toHaveLength(1);
    expect(reviewNotes(t.h.store, '/r')).toEqual([]);
  });
});
