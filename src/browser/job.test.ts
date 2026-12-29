import { describe, expect, it } from 'vitest';
import type { Job } from '../core/job.js';
import { jobLine } from '../core/job.js';
import { err, ok, type Result } from '../core/result.js';
import { goalClock } from '../drive/clock.js';
import { outcomeOf } from '../drive/drive.js';
import type { Acted, ActStep, FullLook, Receipt } from '../drive/hands.js';
import type { PlanStep } from '../drive/plan.js';
import type { Driven } from './execute.js';
import { siteSaid, stepWords } from './job-words.js';
import { jobOn, type JobView } from './job.js';
import type { Ref } from './protocol.js';

const START = 'https://www.booking.example/search?ss=Lisbon&checkin=2027-03-03';
const ref = (id: string, role: string, name: string, o: Partial<Ref> = {}): Ref => ({ ref: id, role, name, box: { x: 0, y: 0, w: 10, h: 10 }, ...o });
const REFS = [
  ref('e1', 'searchbox', 'Where to?'), ref('e2', 'button', 'Search'), ref('e3', 'checkbox', 'Breakfast included', { checked: false }), ref('e4', 'checkbox', 'Parking', { checked: true }),
  ref('e5', 'combobox', 'Sort by'), ref('e6', 'textbox', 'Password'), ref('e7', 'button', ''), ref('e8', 'radio', 'Two guests'),
];
const lookAt = (o: { readonly url?: string; readonly title?: string; readonly fields?: FullLook['fields'] } = {}): FullLook => ({
  kept: { tabId: 7, route: 0, routes: {}, refs: REFS, lines: [], fingerprint: '' }, diff: [], text: '', title: o.title ?? '', where: o.url ?? START, all: [], fields: o.fields ?? [],
});
const did = (step: ActStep, o: Partial<{ readonly outcome: 'failed' | 'held' | 'unknown'; readonly why: string }> = {}): Receipt => (o.outcome === undefined ? { step, outcome: 'changed', events: [] } : { step, outcome: o.outcome, why: o.why ?? '', events: [] });
const actedAs = (receipts: readonly Receipt[], look = lookAt()): Result<Acted, string> => ok({ receipts, page: { full: false, lines: [] }, look, pictures: [] });

type Act = (steps: readonly ActStep[]) => Result<Acted, string>;
const handsOn = (act: Act, look = lookAt()): Driven => ({
  tabId: 7, screenshot: () => Promise.resolve(err('none')), code: { runs: () => false, since: () => Promise.resolve(null) }, where: () => look.where, navigate: () => Promise.resolve(ok(true)), look: () => Promise.resolve(ok(look)),
  run: (steps) => Promise.resolve(ok({ done: steps.length, error: '' })), facts: () => [], close: () => undefined, act: (steps) => Promise.resolve(act(steps)),
});
/** A goal under way on scripted hands, and all it told. */
const under = async (act: Act = (steps) => actedAs(steps.map((s) => did(s))), o: { readonly look?: FullLook; readonly theirs?: boolean } = {}): Promise<{ readonly told: Job[]; readonly job: JobView; readonly hands: Driven }> => {
  const told: Job[] = [], job = jobOn({ tell: (j) => told.push(j), hide: (text) => text.replaceAll('kept-word', '[secret hidden]') }, { start: START, theirs: () => o.theirs !== false });
  const opened = await job.open(() => Promise.resolve(ok(handsOn(act, o.look))));
  if (!opened.ok) throw new Error(opened.error);
  return { told, job, hands: opened.value };
};
/** The states of the steps after the one that opened the page. */
const statesOf = (told: readonly Job[]): readonly string[] => (told.at(-1)?.steps ?? []).slice(1).map((s) => s.state);
const said = (j: Job | undefined): readonly string[] => (j?.steps ?? []).map((s) => [`${s.state}: ${s.did} ${s.what}`.trim(), ...(s.note === undefined ? [] : [s.note])].join(' | '));
const endedAs = (how: 'reached' | 'not reached'): Parameters<JobView['ended']>[0] => ok(outcomeOf({ done: how === 'reached', line: '', findings: [], turns: 1, usd: 0, ms: 1, why: '', clock: goalClock().read() }));

describe('a browser goal as it goes', () => {
  it('is told from its start, before its page is open, by its site alone', async () => {
    const { told } = await under();
    expect(told.map((j) => [j.site, j.now?.text ?? said(j).at(-1)])).toEqual([
      ['booking.example', 'Getting ready'], ['booking.example', 'running: Opening booking.example'], ['booking.example', 'Deciding what to do next'],
    ]);
    expect(said(told.at(-1))).toEqual(['done: Opened booking.example']);
    expect(JSON.stringify(told)).not.toContain('Lisbon');
  });

  it('keeps every step in its list, in a person’s words, and marks one only once its answer is there', async () => {
    const steps: readonly ActStep[] = [
      { step: 'type', ref: 'e1', text: 'Lisbon' }, { step: 'click', ref: 'e2' }, { step: 'wait', signal: 'idle' }, { step: 'click', ref: 'e3' }, { step: 'click', ref: 'e4' }, { step: 'click', ref: 'e8' },
      { step: 'select', ref: 'e5', value: 'Price (lowest first)' }, { step: 'click', ref: 'e7' }, { step: 'scroll', dir: 'down' }, { step: 'code', js: 'return document.title' }, { step: 'click', ref: 'e99' },
    ];
    const after = lookAt({ fields: [{ ref: 'e1', role: 'searchbox', name: 'Where to?', value: 'Lisbon' }] });
    const { told, hands } = await under((all) => actedAs(all.map((s) => did(s)), after));
    const before = told.length;
    await hands.act(steps, lookAt());
    const [running, back] = told.slice(before);
    expect(running?.now).toBeUndefined();
    expect(said(running).slice(1)).toEqual([
      'running: Filling in Where to?', 'running: Pressing Search', 'running: Ticking Breakfast included', 'running: Unticking Parking', 'running: Choosing Two guests',
      'running: Choosing Price (lowest first)', 'running: Pressing a button', 'running: Scrolling', 'running: Running a script in the page', 'running: Pressing a part of the page',
    ]);
    expect(said(back)).toEqual([
      'done: Opened booking.example', 'done: Typed "Lisbon"', 'done: Pressed Search', 'done: Ticked Breakfast included', 'done: Unticked Parking', 'done: Chose Two guests',
      'done: Chose Price (lowest first)', 'done: Pressed a button', 'done: Scrolled', 'done: Ran a script in the page', 'done: Pressed a part of the page',
    ]);
    expect(back?.now).toEqual({ text: 'Deciding what to do next' });
    expect(running?.steps.slice(1).map((s) => s.id)).toEqual(back?.steps.slice(1).map((s) => s.id));
  });

  it('says why a step failed, that one may have been sent, and nothing of those never made', async () => {
    const press = (id: string): ActStep => ({ step: 'click', ref: id });
    const answers = [
      actedAs([did(press('e2'), { outcome: 'failed', why: 'e2 is covered by dialog "Cookies"' })]), actedAs([did(press('e2')), did(press('e3'), { outcome: 'failed', why: 'e3 is disabled' })]),
      actedAs([did(press('e2'), { outcome: 'unknown', why: 'the page went' })]), err('the browser went away'),
    ];
    const { told, hands } = await under(() => answers.shift() ?? err('no answer'));
    while (answers.length > 0) await hands.act([press('e2'), press('e3'), press('e4')], lookAt());
    expect(said(told.at(-1)).slice(1)).toEqual([
      'failed: Could not press Search | Something else was in front of it', 'done: Pressed Search', 'failed: Could not tick Breakfast included | Breakfast included is disabled',
      'unknown: Pressed Search | It may have been sent, and its result is not known', 'failed: Could not press Search | the browser went away',
    ]);
  });

  it('leaves the answer to a dialog in doubt with the press it went out with, and says nothing of a step after them', async () => {
    const press: ActStep = { step: 'click', ref: 'e2' };
    const { told, hands } = await under(() => actedAs([did(press, { outcome: 'unknown', why: 'the page went' })]));
    await hands.act([press, { step: 'dialog', answer: 'accept' }, press], lookAt());
    expect(statesOf(told)).toEqual(['unknown', 'unknown']);
  });

  it('leaves every step of a script in doubt whose result never came', async () => {
    const { told, hands } = await under();
    const lost = jobOn({ tell: (j) => told.push(j), hide: (text) => text }, { start: START, theirs: () => true });
    const opened = await lost.open(() => Promise.resolve(ok({ ...hands, run: () => Promise.resolve(err('the browser went away')) })));
    if (opened.ok) await opened.value.run([{ step: 'click', ref: 'e2' }, { step: 'click', ref: 'e3' }], lookAt());
    expect(statesOf(told)).toEqual(['unknown', 'unknown']);
  });

  it('never says what went into a password field, a kept login or a secret Briefy knows', async () => {
    const steps: readonly ActStep[] = [{ step: 'type', ref: 'e6', text: 'hunter2' }, { step: 'type', ref: 'e6', text: '', secret: 'password' }, { step: 'type', ref: 'e1', text: 'kept-word' }, { step: 'keys', text: '4' }, { step: 'type', ref: 'e6', text: 'hunter2' }];
    // The page lists what a field holds, and never for a password.
    const after = lookAt({ title: 'kept-word', fields: [{ ref: 'e6', role: 'textbox', name: 'Password' }, { ref: 'e1', role: 'searchbox', name: 'Where to?', value: 'kept-word' }] });
    const { told, hands } = await under((all) => actedAs(all.map((s, i) => (i === steps.length - 1 ? did(s, { outcome: 'failed', why: 'cannot type hunter2 there' }) : did(s))), after));
    await hands.act(steps, lookAt());
    expect(said(told.at(-1)).slice(1)).toEqual([
      'done: Filled in Password', 'done: Filled in the kept password', 'done: Typed "[secret hidden]"', 'done: Pressed a key', 'failed: Could not fill in Password | cannot type … there',
    ]);
    expect([JSON.stringify(told), ...told.map(jobLine)].filter((text) => /hunter2|kept-word/u.test(text))).toEqual([]);
  });

  it('names a page it opened by its title, counts its sites once each, and says where it is now', async () => {
    const there = lookAt({ url: 'https://pay.other.example/a?b=c', title: 'Your booking' });
    const { told, hands } = await under(undefined, { look: there });
    await hands.navigate('https://pay.other.example/a?b=c');
    await hands.look();
    await hands.navigate('https://m.booking.example/');
    expect(said(told.at(-1))).toEqual(['done: Opened booking.example', 'done: Opened Your booking', 'done: Opened booking.example']);
    expect([told.at(-1)?.site, told.at(-1)?.sites]).toEqual(['other.example', ['booking.example', 'other.example']]);
    expect(told.some((j) => j.now?.text === 'Reading the page')).toBe(true);
  });

  it('waits for the user under a card, then goes on; and tells the tab only where their own browser holds it', async () => {
    const { told, job } = await under(), own = await under(undefined, { theirs: false });
    const answer = Promise.withResolvers<string>(), asked = job.asking(() => answer.promise)();
    expect(told.at(-1)?.now).toEqual({ text: 'Waiting for you', user: true });
    answer.resolve('yes');
    expect(await asked).toBe('yes');
    expect(told.at(-1)?.now).toEqual({ text: 'Deciding what to do next' });
    expect([told.at(-1)?.tab, own.told.at(-1)?.tab]).toEqual([7, undefined]);
  });

  it('sends the last two hundred steps of a long goal and counts the rest', async () => {
    const { told, hands } = await under();
    await hands.run(Array.from({ length: 210 }, (): { step: 'click'; ref: string } => ({ step: 'click', ref: 'e2' })), lookAt());
    expect([told.at(-1)?.steps.length, told.at(-1)?.earlier]).toEqual([200, 11]);
  });

  it('says how it ended: reached, not reached, or stopped', async () => {
    const ends = await Promise.all(([[endedAs('reached'), false], [endedAs('not reached'), false], [err('no page'), false], [endedAs('reached'), true]] as const).map(async ([r, stopped]) => {
      const { told, job } = await under();
      job.ended(r, stopped);
      return [told.at(-1)?.end, told.at(-1)?.now];
    }));
    expect(ends).toEqual([['done', undefined], ['not done', undefined], ['not done', undefined], ['stopped', undefined]]);
  });
});

describe('the words of a step', () => {
  it('name a site without its path, and a step that is only the page’s time not at all', () => {
    expect([START, 'http://127.0.0.1:5173/a?b=1', 'http://localhost:3000/', 'about:blank', 'not an address'].map(siteSaid)).toEqual(['booking.example', '127.0.0.1:5173', 'localhost:3000', 'a page', 'a page']);
    expect(stepWords({ step: 'wait', signal: 'idle' })).toBeNull();
  });

  it('say files by name, a drag as a move and an element by the name it was planned by', () => {
    const steps: readonly PlanStep[] = [{ step: 'upload', ref: 'e2', files: ['/home/ada/cv.pdf'] }, { step: 'drag', ref: 'e2', to: { x: 1, y: 2 } }, { step: 'click', name: 'Next', role: 'link' }, { step: 'paste', text: 'a secret plan' }, { step: 'dialog', answer: 'accept' }];
    expect(steps.map((s) => { const w = stepWords(s, lookAt()); return `${w?.verb.did ?? ''} ${w?.what ?? ''}`; })).toEqual(['Added cv.pdf', 'Moved Search', 'Pressed Next', 'Pasted text', 'Answered the browser’s question']);
  });
});
