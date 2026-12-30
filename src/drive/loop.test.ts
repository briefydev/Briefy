// A goal on a scripted page, from its first message to its end: what the model is told, what goes out, and what the goal
// may say of itself.
import { describe, expect, it } from 'vitest';
import { BROWSER_GOAL } from '../browser/words.js';
import { toJsonSchema } from '../core/schema.js';
import { DEVICE_GOAL } from '../device/words.js';
import type { ActEvent } from './hands.js';
import { played, SITE, type OnAct, type Page, type Script } from './loop-fixture.js';
import type { Took } from './took.js';

/** The list app: a press on Add puts what was typed on the page. */
const adds: OnAct = (s, page) => {
  if (s.step === 'type') page.lines[0] = `textbox "New item" [e1] = "${s.text}"`;
  if (s.step === 'click' && s.ref === 'e2') page.lines[2] = 'text "1 item: milk" [e3]';
  return undefined;
};
const TYPE = { step: 'type', ref: 'e1', text: 'milk' }, ADD = { step: 'click', ref: 'e2', does: 'changes', expect: '1 item' };
const DONE = { answer: 'Milk is on the list.', shows: ['1 item: milk'] };

describe('the shape of an answer', () => {
  it('is offered with each step as one flat object, and lets no answer clear a payment', () => {
    for (const { shape } of [BROWSER_GOAL, DEVICE_GOAL]) expect(JSON.stringify(toJsonSchema(shape))).not.toContain('allOf');
    const press = { step: 'click', ref: 'e2', does: 'reads', expect: 'Saved' };
    expect(BROWSER_GOAL.shape.parse({ steps: [{ ...press, mayPay: true }] }).steps).toEqual([press]);
  });

  it('is sent back where a press does not say what it does, and never read as a change the user is asked about', () => {
    const answer = (does?: string) => BROWSER_GOAL.shape.safeParse({ steps: [TYPE, { step: 'pointer', path: [{ ref: 'e4' }], does }] });
    expect([answer().error?.issues, answer('opens').success, answer('reads').success]).toEqual([[expect.objectContaining({ path: ['steps', 1, 'does'] })], false, true]);
  });
});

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

  it('tells the whole of what code answered, however long', async () => {
    const answered = JSON.stringify(Array.from({ length: 400 }, (_, i) => `Desk ${String(i)} £${String(i)}`)), code = { step: 'code', js: 'return x', does: 'reads' }, heard = { outcome: 'nothing changed' as const, said: answered };
    const { said } = await played({ moves: [{ steps: [code] }, { stuck: 'enough' }], on: () => heard });
    expect(said[1]).toContain(JSON.stringify(answered));
  });

  it('is not done on a text that stood there before the change, nor while its last change did nothing', async () => {
    const old = { steps: [], done: { answer: 'Done.', shows: ['Add'] } };
    const stood = await played({ moves: [{ steps: [TYPE, ADD], done: old.done }, old], on: adds });
    expect(stood.said[1]).toContain('stood on the page before anything was changed');
    expect(stood.ended.by).toBe('unconfirmed');
    const idle = await played({ moves: [{ steps: [ADD] }, { steps: [], done: DONE }, { steps: [], done: DONE }] });
    expect(idle.said[2]).toContain('the page does not show "1 item: milk"');
    expect(idle.ended).toMatchObject({ by: 'unconfirmed', took: [{ what: 'click "Add"', seen: 'unknown' }] });
  });

  it('ends on the same claim made again with waits between, and hears another one or one after an act that did something', async () => {
    const claim = (shows: string): object => ({ steps: [{ step: 'wait', signal: 'idle' }], done: { answer: 'Done.', shows: [shows] } });
    const same = await played({ moves: Array.from({ length: 6 }, () => claim('2 items')) });
    expect([same.ended.by, same.ended.turns]).toEqual(['unconfirmed', 2]);
    const turned = await played({ moves: [claim('2 items'), claim('3 items'), claim('2 items'), claim('4 items')] });
    expect([turned.ended.by, turned.ended.turns]).toEqual(['unconfirmed', 3]);
    const after = await played({ moves: [claim('2 items'), { steps: [TYPE, ADD] }, claim('2 items'), claim('1 item: milk')], on: adds });
    expect([after.ended.by, after.ended.turns]).toEqual(['done', 4]);
  });

  it('takes a late effect as proof only where it is new since the change that seemed to do nothing', async () => {
    const late: OnAct = (s, page) => { if (s.step === 'wait') page.lines[2] = 'text "1 item: milk" [e3]'; return undefined; };
    const waited = [{ steps: [ADD] }, { steps: [{ step: 'wait', signal: 'text', value: '1 item' }], done: DONE }];
    expect((await played({ moves: waited, on: late })).ended.by).toBe('done');
    // The first press put it there; the second is the one that did nothing.
    const again = await played({ moves: [{ steps: [ADD] }, { steps: [ADD], done: DONE }, { steps: [], stuck: 'no' }], on: adds });
    expect(again.said[2]).toContain('before your last change');
  });

  it('takes nothing for gone that the list had no room for', async () => {
    const lines = ['button "Add" [e2]', 'text "milk" [e3]'], done = { answer: 'Milk is gone.', shows: [], gone: ['milk'] };
    const pushed: OnAct = (_s, page) => { page.lines = ['button "Add" [e2]', 'text "eggs" [e4]', '+1 more']; page.past = ['text "milk" [e3]']; return undefined; };
    const { said, ended } = await played({ page: { url: 'https://app.example/list', lines: [...lines, '+7 more'] }, moves: [{ steps: [ADD], done }, { steps: [], stuck: 'no' }], on: pushed });
    expect([said[1]?.includes('the page still shows "milk"'), ended.by]).toEqual([true, 'stuck']);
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
    // Declared to only read, it is a press all the same.
    const read = await played({ moves: [{ steps: [TYPE, { step: 'click', ref: 'e2', does: 'reads' }], done: { answer: 'Saved.', shows: ['milk'] } }, { steps: [], stuck: 'no' }], on: saves });
    expect(read.said[1]).toContain('stands only in a field you filled yourself');
    expect((await played({ moves: [end('slider "Size" [e3] = "7"')], on: saves })).ended.by).toBe('done');
    expect((await played({ moves: [{ steps: [TYPE], done: { answer: 'Filled in.', shows: ['milk'] } }], on: saves })).ended.by).toBe('done');
  });

  it('knows what it typed where the rows of the page got new refs, and not in another document', async () => {
    const click = { step: 'click', ref: 'e2', does: 'changes' }, done = { answer: 'Saved.', shows: ['milk'] }, stuck = { steps: [], stuck: 'no' };
    const page = (): Page => ({ url: SITE, lines: ['textbox "New item" [e1]', 'button "Add" [e2]', 'text "nothing yet" [e3]'], load: 'l1', document: 'd1' });
    const saves = (load: string, events: readonly ActEvent[]): OnAct => (s, at) => {
      if (s.step === 'type') at.lines[0] = `textbox "New item" [e1] = "${s.text}"`;
      if (s.step !== 'click') return undefined;
      Object.assign(at, { load, document: 'd2', lines: ['button "Add" [e1]', 'text "nothing yet" [e2]', 'textbox "New item" [e7] = "milk"'] });
      return { outcome: 'changed', events };
    };
    for (const moves of [[{ steps: [TYPE, click], done }, stuck], [{ steps: [TYPE] }, { steps: [click], done }, stuck]]) {
      expect((await played({ page: page(), moves, on: saves('l1', [{ kind: 'anew' }]) })).ended.by).toBe('stuck');
      // Loaded again before the act read the page: only the two looks show the new refs.
      expect((await played({ page: page(), moves, on: saves('l1', []) })).ended.by).toBe('stuck');
      expect((await played({ page: page(), moves, on: saves('l2', [{ kind: 'page', url: SITE }]) })).ended.by).toBe('done');
    }
  });

  it('takes no words it typed in an editor as proof once a press followed', async () => {
    const page = (): Page => ({ url: SITE, lines: ['textbox "" [e1]', 'button "Send" [e2]'], typed: ['e1', 'e3'] });
    const writes: OnAct = (s, at) => { if (s.step === 'type') at.lines.push('text "Hello Ann" [e3]'); if (s.step === 'click') at.lines.push('text "Sent" [e4]'); return undefined; };
    const sends = (shows: string): Script => ({ page: page(), on: writes, moves: [{ steps: [{ step: 'type', ref: 'e1', text: 'Hello Ann' }, { step: 'click', ref: 'e2', does: 'changes' }], done: { answer: 'Sent.', shows: [shows] } }, { steps: [], stuck: 'no' }] });
    expect((await played(sends('Hello Ann'))).said[1]).toContain('stands only in a field you filled yourself');
    expect((await played(sends('Sent'))).ended.by).toBe('done');
  });

  it('sends the answer to a box with the press that opens it, and goes on after both', async () => {
    const boxed: OnAct = (s, page) => { if (s.step === 'dialog') page.lines[2] = 'text "Deleted" [e3]'; return s.step === 'click' ? { outcome: 'changed' } : undefined; };
    const { ended, sent, cards } = await played({ on: boxed, moves: [{ steps: [{ step: 'click', ref: 'e2', does: 'removes' }, { step: 'dialog', answer: 'accept' }, { step: 'scroll', dir: 'down' }], done: { answer: 'Deleted.', shows: ['Deleted'] } }] });
    expect(sent[0]?.map((s) => s.step)).toEqual(['click', 'dialog']);
    expect([cards.length, ended.by]).toEqual([1, 'done']);
  });

  it('takes what it typed as proof where the page shows it outside the field', async () => {
    const lists: OnAct = (s, page) => { adds(s, page); if (s.step === 'click') page.lines[2] = 'listitem "milk" [e3]'; return undefined; };
    expect((await played({ moves: [{ steps: [TYPE, { ...ADD, expect: undefined }], done: { answer: 'Added.', shows: ['milk'] } }], on: lists })).ended.by).toBe('done');
  });

  it('tells the next goal what an unreached one tried, once each with the fields filled before it, and nothing of a reached one', async () => {
    const heard: Took[] = [], took = (made: readonly Took[]): void => { heard.push(...made); };
    const go = { steps: [{ step: 'type', ref: 'e1', text: 'Skagen' }, { step: 'click', ref: 'e2', does: 'reads', expect: 'Distance' }] };
    const on: OnAct = (s) => (s.step === 'click' ? { outcome: 'not as expected' } : { outcome: 'changed' });
    await played({ on, took, moves: [go, go, { steps: [], stuck: 'no route' }] });
    expect(heard).toEqual([{ what: 'type "New item" "Skagen", click "Add": waited for "Distance" to come, and it did not', seen: 'tried' }]);
    const next = await played({ moves: [{ steps: [], stuck: 'no' }], ask: { earlier: heard } });
    expect(next.said[0]).toContain('tried this and did not reach it. Do something else:\n- type "New item" "Skagen"');
    const many = Array.from({ length: 14 }, (_, i): Took => ({ what: `click "${String(i)}": nothing changed`, seen: 'tried' }));
    const capped = (await played({ moves: [{ steps: [], stuck: 'no' }], ask: { earlier: many } })).said[0];
    expect(capped).toContain('(2 older tries are left out)');
    expect(capped).not.toContain('click "1":');
    heard.length = 0;
    await played({ took, moves: [{ steps: [], done: { answer: 'Nothing yet.', shows: ['nothing yet'] } }] });
    expect(heard).toEqual([]);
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

  it('takes nothing on a page that cannot be read as proof of a change', async () => {
    const ERROR = 'This address could not be opened.', page = (): Page => ({ url: SITE, lines: ['button "Delete milk" [e1]'] });
    const breaks: OnAct = (_s, at) => { at.lines = [ERROR]; at.unread = true; return undefined; };
    for (const claim of [{ gone: ['Delete milk'] }, { shows: ['could not be opened'] }]) {
      const { ended, said } = await played({ page: page(), on: breaks, moves: [{ steps: [{ step: 'click', ref: 'e1', does: 'removes' }], done: { answer: 'Gone.', ...claim } }, { steps: [], stuck: 'no' }] });
      expect([ended.by === 'done', said[1]?.includes('this page cannot be read, so it proves nothing')]).toEqual([false, true]);
    }
    // A goal that only read may answer that the address does not open.
    expect((await played({ page: { url: SITE, lines: [ERROR], unread: true }, moves: [{ steps: [], done: { answer: 'It does not open.', shows: ['could not be opened'] } }] })).ended.by).toBe('done');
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
    // Code is the same act only where all of it is, and where it answers the same.
    const reads = (n: number): object => ({ step: 'code', js: `return at(${String(n)})`, does: 'reads' }), enough = { steps: [], stuck: 'enough' };
    const read = async (steps: readonly object[], answers: (nth: number) => string): Promise<string> => {
      let nth = 0;
      return (await played({ moves: [{ steps }, enough], on: () => ({ outcome: 'nothing changed', said: answers(nth += 1) }) })).ended.said;
    };
    expect(await read([1, 2, 3, 4].map(reads), () => 'empty')).toBe('enough');
    expect(await read([1, 1, 1, 1].map(reads), String)).toBe('enough');
    // A step that waits for the user still goes out after it.
    expect((await played({ moves: [{ steps: [reads(1), ADD] }, enough] })).sent).toHaveLength(2);
    expect(await read([1, 1, 1].map(reads), () => 'empty')).toContain('the same act had no effect 3 times');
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
