// A goal on a scripted page, from its first message to its end: what the model is told, what goes out, and what the goal
// may say of itself.
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { BROWSER_GOAL, BROWSER_WORDS } from '../browser/words.js';
import type { Ref } from '../browser/protocol.js';
import type { Profile } from '../harness/modes.js';
import type { PermissionRequest } from '../workers/adapter.js';
import type { CardSaid } from './cards.js';
import type { ActingHands, ActStep, FullLook, Outcome, Receipt } from './hands.js';
import { runLoop, type Ended, type LoopDeps } from './loop.js';
import type { GoalSaid } from './move.js';
import { fingerprint } from './tree.js';

const SITE = 'https://app.example/list';
const LINE = /^(\S+) "([^"]*)" \[(e\d+)\](?: = "([^"]*)")?/u;

type Page = { url: string; lines: string[] };
/** What the page does with one act: it may change `page`, and says what it saw. */
type OnAct = (s: ActStep, page: Page) => Outcome | undefined;
/** A move, or `late`: no answer came in time. */
type Script = { readonly page?: Page; readonly moves: readonly unknown[]; readonly on?: OnAct; readonly card?: CardSaid; readonly answer?: string; readonly profile?: Profile; readonly login?: boolean };

const lookOf = (page: Page): FullLook => {
  const refs = page.lines.flatMap((l): Ref[] => { const m = LINE.exec(l); return m === null ? [] : [{ ref: m[3] ?? '', role: m[1] ?? '', name: m[2] ?? '', ...(m[4] === undefined ? {} : { value: m[4] }), box: { x: 0, y: 0, w: 10, h: 10 } }]; });
  return { kept: { tabId: 1, route: 0, routes: {}, refs, lines: [...page.lines], fingerprint: fingerprint(page.lines) }, diff: [], text: page.lines.join('\n'), title: 'Fixture', where: page.url, all: [...page.lines] };
};

const played = async (script: Script): Promise<{ readonly ended: Ended; readonly said: readonly string[]; readonly sent: readonly (readonly ActStep[])[]; readonly cards: readonly PermissionRequest[]; readonly asked: readonly string[] }> => {
  const page = script.page ?? { url: SITE, lines: ['textbox "New item" [e1]', 'button "Add" [e2]', 'text "nothing yet" [e3]'] };
  const said: string[] = [], sent: ActStep[][] = [], cards: PermissionRequest[] = [], asked: string[] = [];
  const receipt = (s: ActStep): Receipt => {
    const before = JSON.stringify(page), r = script.on?.(s, page);
    return { step: s, events: [], ...(r ?? { outcome: JSON.stringify(page) === before ? 'nothing changed' : 'changed' }) };
  };
  const stops = (r: Receipt): boolean => ['failed', 'held', 'not as expected'].includes(r.outcome) || (r.outcome === 'nothing changed' && r.step.step === 'click') || r.events.some((e) => ['page', 'tab', 'dialog'].includes(e.kind));
  const hands: ActingHands = {
    where: () => page.url,
    navigate: () => Promise.resolve(err('the loop sends a navigate as a step')),
    run: () => Promise.resolve(err('the loop sends acts')),
    facts: () => [],
    close: () => undefined,
    look: () => Promise.resolve(ok(lookOf(page))),
    act: (steps) => {
      sent.push([...steps]);
      const receipts: Receipt[] = [], was = [...page.lines];
      for (const s of steps) {
        const r = receipt(s);
        receipts.push(r);
        if (stops(r)) break;
      }
      return Promise.resolve(ok({ receipts, page: { full: false, lines: page.lines.filter((l) => !was.includes(l)).map((l) => `+ ${l}`) }, look: lookOf(page), pictures: [] }));
    },
  };
  const moves = [...script.moves];
  const d: LoopDeps = {
    words: BROWSER_WORDS, workflows: null, memory: () => [], log: () => undefined,
    profile: () => script.profile ?? 'manual',
    login: () => script.login === true,
    card: (req) => { cards.push(req); return Promise.resolve(script.card ?? 'allowed'); },
    question: (what) => { asked.push(what); return Promise.resolve(script.answer ?? ''); },
    image: () => Promise.resolve(null),
    talk: {
      signal: () => new AbortController().signal,
      say: (now: GoalSaid) => {
        said.push(now.text);
        const move = moves.shift();
        if (move === 'late') return Promise.resolve(err({ why: 'no answer in time', over: false }));
        return Promise.resolve(move === undefined ? err({ why: 'the script ran out', over: true }) : ok({ move: BROWSER_GOAL.shape.parse(move) }));
      },
    },
  };
  const ended = await runLoop(d, { goal: 'add milk to the list', start: SITE, kind: 'do', mode: 'chat' }, hands, { first: lookOf(page), person: { ms: () => 0, ends: Date.now() + 600_000, long: () => false } });
  return { ended, said, sent, cards, asked };
};

/** The list app: a press on Add puts what was typed on the page. */
const adds: OnAct = (s, page) => {
  if (s.step === 'type') page.lines[0] = `textbox "New item" [e1] = "${s.text}"`;
  if (s.step === 'click' && s.ref === 'e2') page.lines[2] = 'text "1 item: milk" [e3]';
  return undefined;
};
const TYPE = { step: 'type', ref: 'e1', text: 'milk' }, ADD = { step: 'click', ref: 'e2', does: 'changes', expect: '1 item' };
const DONE = { answer: 'Milk is on the list.', shows: ['1 item: milk'] };

describe('one goal as one conversation', () => {
  it('reaches a goal in one answer, with a card for the press that changes the site and the page as proof', async () => {
    const { ended, said, sent, cards } = await played({ moves: [{ steps: [TYPE, ADD], done: DONE }], on: adds });
    expect(ended).toMatchObject({ by: 'done', said: 'Milk is on the list.', proof: 'page' });
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('button "Add" [e2]');
    expect(sent.map((b) => b.map((s) => s.step))).toEqual([['type'], ['click']]);
    expect(cards.map((c) => c.what)).toEqual([expect.stringContaining('button "Add"')]);
  });

  it('tells only what each act did and what changed, and never sends an act again by itself', async () => {
    const { ended, said, sent } = await played({ moves: [{ steps: [TYPE] }, { steps: [ADD] }, { steps: [], done: DONE }], on: adds });
    expect(ended.by).toBe('done');
    expect(said[1]).toContain('the page changed');
    expect(said[1]).toContain('+ textbox "New item" [e1] = "milk"');
    expect(said[1]).not.toContain('nothing yet');
    expect(said[1]).not.toContain('Goal:');
    expect(sent.flat().filter((s) => s.step === 'click')).toHaveLength(1);
  });

  it('is not done on a text that stood there before the change, nor while its last change did nothing', async () => {
    const old = { steps: [], done: { answer: 'Done.', shows: ['Add'] } };
    const stood = await played({ moves: [{ steps: [TYPE, ADD], done: old.done }, old], on: adds });
    expect(stood.said[1]).toContain('stood on the page before anything was changed');
    expect(stood.ended.by).toBe('unconfirmed');
    const idle = await played({ moves: [{ steps: [ADD] }, { steps: [], done: DONE }, { steps: [], done: DONE }] });
    expect(idle.said[2]).toContain('the page does not show "1 item: milk"');
    expect(idle.ended).toMatchObject({ by: 'unconfirmed', took: [{ what: 'click e2 "Add"', seen: 'unknown' }] });
  });

  it('takes a late effect as proof only where it is new since the change that seemed to do nothing', async () => {
    const late: OnAct = (s, page) => { if (s.step === 'wait') page.lines[2] = 'text "1 item: milk" [e3]'; return undefined; };
    const waited = [{ steps: [ADD] }, { steps: [{ step: 'wait', signal: 'text', value: '1 item' }], done: DONE }];
    expect((await played({ moves: waited, on: late })).ended.by).toBe('done');
    // The first press put it there; the second is the one that did nothing.
    const again = await played({ moves: [{ steps: [ADD] }, { steps: [ADD], done: DONE }, { steps: [], stuck: 'no' }], on: adds });
    expect(again.said[2]).toContain('before your last change');
  });

  it('takes what is gone as proof only on the page that showed it', async () => {
    const page = (): Page => ({ url: SITE, lines: ['button "Delete milk" [e1]', 'link "Back" [e2]'] });
    const leaves: OnAct = (s, at) => {
      if (s.step === 'click' && s.ref === 'e1') { at.url = 'https://app.example/other'; at.lines = ['link "Back" [e2]']; }
      if (s.step === 'click' && s.ref === 'e2') { at.url = SITE; at.lines = ['text "Empty" [e3]']; }
      return undefined;
    };
    const gone = { answer: 'Gone.', gone: ['Delete milk'] };
    const { ended, said } = await played({ page: page(), on: leaves, moves: [{ steps: [{ step: 'click', ref: 'e1', does: 'removes' }], done: gone }, { steps: [{ step: 'click', ref: 'e2', does: 'reads' }], done: gone }] });
    expect(said[1]).toContain('go back to the page that showed it and look');
    expect(ended.by).toBe('done');
  });

  it('takes no value it typed as proof once a press followed, and takes one the page set', async () => {
    const saves: OnAct = (s, page) => { if (s.step === 'type') page.lines[0] = `textbox "New item" [e1] = "${s.text}"`; if (s.step === 'click') page.lines[2] = 'slider "Size" [e3] = "7"'; return undefined; };
    const end = (shows: string): unknown => ({ steps: [TYPE, { step: 'click', ref: 'e2', does: 'changes' }], done: { answer: 'Saved.', shows: [shows] } });
    const typed = await played({ moves: [end('milk'), { steps: [], stuck: 'no' }], on: saves });
    expect(typed.said[1]).toContain('stands only in a field you filled yourself');
    expect((await played({ moves: [end('slider "Size" [e3] = "7"')], on: saves })).ended.by).toBe('done');
    expect((await played({ moves: [{ steps: [TYPE], done: { answer: 'Filled in.', shows: ['milk'] } }], on: saves })).ended.by).toBe('done');
  });

  it('takes what it typed as proof where the page shows it outside the field', async () => {
    const lists: OnAct = (s, page) => { adds(s, page); if (s.step === 'click') page.lines[2] = 'listitem "milk" [e3]'; return undefined; };
    expect((await played({ moves: [{ steps: [TYPE, { ...ADD, expect: undefined }], done: { answer: 'Added.', shows: ['milk'] } }], on: lists })).ended.by).toBe('done');
  });

  it('lets no earlier act of a batch stand in for a last one that did nothing', async () => {
    const page: Page = { url: 'http://localhost:3000/', lines: ['button "One" [e1]', 'button "Two" [e2]'] };
    const one: OnAct = (s, at) => { if (s.step === 'click' && s.ref === 'e1') at.lines.push('text "One saved" [e3]'); return undefined; };
    const both = ['e1', 'e2'].map((ref) => ({ step: 'click', ref, does: 'changes' }));
    const { said, sent } = await played({ page, on: one, moves: [{ steps: both, done: { answer: 'Both.', shows: ['One saved'] } }, { steps: [], stuck: 'no' }] });
    expect(sent.map((b) => b.length)).toEqual([2]);
    expect(said[1]).toContain('before your last change');
  });

  it('forgets a failed press once the right one worked', async () => {
    const wrong: OnAct = (s, page) => (s.step === 'click' && s.ref === 'e9' ? { outcome: 'failed', why: 'no such element' } : adds(s, page));
    const { ended, sent } = await played({ on: wrong, moves: [{ steps: [TYPE, { ...ADD, ref: 'e9' }] }, { steps: [ADD], done: DONE }] });
    expect([ended.by, ended.took.length, sent.length]).toEqual(['done', 1, 3]);
  });

  it('says the same again after a late answer, and sends the act once', async () => {
    const { ended, said, sent } = await played({ moves: ['late', { steps: [TYPE, ADD], done: DONE }], on: adds });
    expect(said[1]).toBe(said[0]);
    expect([ended.by, sent.flat().filter((s) => s.step === 'click').length]).toEqual(['done', 1]);
  });

  it('proves a removal by what is gone, and a value by the whole of it', async () => {
    const page = (): Page => ({ url: SITE, lines: ['button "Delete milk" [e1]', 'slider "Volume" [e2] = "10"'] });
    const removes: OnAct = (_s, at) => { at.lines = ['slider "Volume" [e2] = "140"']; return undefined; };
    const press = { steps: [{ step: 'click', ref: 'e1', does: 'removes' }] };
    expect((await played({ page: page(), moves: [{ ...press, done: { answer: 'Gone.', gone: ['Delete milk'] } }], on: removes })).ended.by).toBe('done');
    const wrong = await played({ page: page(), moves: [{ ...press, done: { answer: 'Set.', shows: ['40'] } }, { steps: [], stuck: 'no' }], on: removes });
    expect(wrong.said[1]).toContain('the page does not show "40"');
  });

  it('rests a goal that only reads on the lines the page showed', async () => {
    const read = (shows: readonly string[]): readonly unknown[] => [{ steps: [], done: { answer: 'The list is empty.', shows } }, { steps: [], stuck: 'no' }];
    expect((await played({ moves: read(['nothing yet']) })).ended).toMatchObject({ by: 'done', took: [] });
    expect((await played({ moves: read(['three items']) })).ended.by).toBe('stuck');
  });

  it('looks for an act of unknown effect before going on, and says it may have happened', async () => {
    const { ended, said, sent } = await played({ moves: [{ steps: [ADD, TYPE] }, { steps: [], stuck: 'cannot tell' }], on: (s) => (s.step === 'click' ? { outcome: 'unknown', why: 'the connection went' } : undefined) });
    expect(said[1]).toContain('may have happened');
    expect(said[1]).toContain('stopped here: 1 of your steps were not made');
    expect(sent).toHaveLength(1);
    expect(ended).toMatchObject({ by: 'stuck', said: 'cannot tell', took: [{ seen: 'unknown' }] });
  });

  it('ends at the same act without effect three times, and at nothing less', async () => {
    const press = { steps: [{ step: 'click', ref: 'e2', does: 'reads' }] };
    const { ended, sent } = await played({ moves: [press, press, press, press] });
    expect([ended.by, sent.length]).toEqual(['stuck', 3]);
  });
});

describe('what stands before an act', () => {
  it('sends nothing the user refused, and says who said no', async () => {
    const no = await played({ moves: [{ steps: [ADD] }], card: 'refused' });
    expect([no.ended.by, no.sent]).toEqual(['refused', []]);
    expect((await played({ moves: [{ steps: [ADD] }], card: 'unanswered' })).ended.by).toBe('needs user');
  });

  it('asks again as a payment where the page takes one as the press is made, and clears it only then', async () => {
    const pays: OnAct = (s, page) => {
      if (s.mayPay !== true) return { outcome: 'held', why: 'it submits a payment field' };
      page.lines.push('text "Paid" [e4]');
      return undefined;
    };
    const { ended, sent, cards } = await played({ moves: [{ steps: [{ step: 'click', ref: 'e2', does: 'reads', mayPay: true }], done: { answer: 'Paid.', shows: ['Paid'] } }], on: pays });
    expect(cards.map((c) => c.what)).toEqual([expect.stringContaining('it pays')]);
    expect(sent.flat().map((s) => s.mayPay)).toEqual([undefined, true]);
    expect(ended.by).toBe('done');
  });

  it('goes to no address nobody gave and to no other site', async () => {
    for (const url of ['https://app.example/guessed', 'https://evil.example/x']) {
      const { said, sent } = await played({ moves: [{ steps: [{ step: 'navigate', url }] }, { steps: [], stuck: 'no way' }] });
      expect(said[1], url).toContain(`navigate ${url} was not made`);
      expect(sent, url).toEqual([]);
    }
  });

  it('asks the user what only they know, and types a kept login without asking', async () => {
    const code = { steps: [{ step: 'ask', what: 'the code sent by text', for: 'code' }] };
    const told = await played({ moves: [code, { steps: [], stuck: 'no' }], answer: '424242' });
    expect([told.asked, told.said[1]?.includes('the user answered: 424242')]).toEqual([['the code sent by text'], true]);
    expect((await played({ moves: [code] })).ended).toMatchObject({ by: 'needs user', said: 'the code sent by text' });
    const kept = await played({ moves: [{ steps: [{ step: 'ask', what: 'the password', for: 'login' }] }, { steps: [], stuck: 'no' }], login: true });
    expect([kept.asked, kept.said[1]?.includes('typed by Briefy')]).toEqual([[], true]);
  });

  it('runs nothing where the dial is on plan', async () => {
    const { ended, sent } = await played({ moves: [{ steps: [TYPE, ADD] }], profile: 'plan' });
    expect([ended.by, sent]).toEqual(['planned', []]);
  });
});
