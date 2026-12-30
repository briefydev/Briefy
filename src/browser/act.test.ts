import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { outcomes } from '../drive/fixture.js';
import type { ActStep, Acted, FullLook } from '../drive/hands.js';
import type { RunStep } from '../drive/plan.js';
import type { Reading } from '../drive/acts.js';
import { fileNotes, tabActs, type ActDeps } from './act.js';
import { UNSENT } from './older.js';
import type { Answer, Fact, Ref } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;
/** A page as a test writes it: its lines, one ref each, and what its document is. */
type Page = { readonly lines: readonly string[]; readonly url?: string; readonly doc?: string | null; readonly load?: string; readonly pays?: string; readonly moved?: 'place' | 'content'; readonly values?: Readonly<Record<string, string>>; /** How many of its rows there is room for. */ readonly room?: number };

const NAMES = ['Save', 'Delete', 'chart', 'Saved', 'Moved', 'Delete copy', 'Welcome', 'Clock', 'Upper'];
const numbered = (name: string): string => `e${String(NAMES.indexOf(name) + 1)}`;
/** The one field: a page's other rows are buttons, whose values a look lists as no field's. */
const FIELD = 'Upper';
const refOf = (name: string): Ref => ({ ref: numbered(name), role: name === 'chart' ? 'canvas' : name === FIELD ? 'textbox' : 'button', name, box: { x: 0, y: 0, w: 10, h: 10 } });
const readingOf = ({ lines, url = 'https://example.test/', doc = 'one', load, pays, moved, values = {}, room = lines.length }: Page): Reading => {
  // Scripts that start again in a page number its rows anew.
  const refs = lines.map((l) => ({ ...refOf(l), ref: load !== undefined && doc === 'two' ? `${numbered(l)}0` : numbered(l), ...(l === pays ? { pays: true as const } : {}) }));
  const rows = refs.map((r) => `${r.role} "${r.name}" [${r.ref}]${values[r.name] === undefined ? '' : ` = "${values[r.name] ?? ''}"`}`);
  const look: FullLook = { kept: { tabId: 1, route: 0, routes: {}, refs: refs.slice(0, room), lines: [...rows.slice(0, room), ...(room < rows.length ? [`+${String(rows.length - room)} more`] : [])], fingerprint: '' }, diff: [], text: '', title: '', where: url, all: rows, fields: refs.flatMap((r) => (r.role === 'textbox' && values[r.name] !== undefined ? [{ ref: r.ref, role: r.role, name: r.name, value: values[r.name] ?? '' }] : [])) };
  return { look, tabId: 1, document: doc ?? undefined, load, moved };
};
const RAN: RunAnswer = { of: 'run', done: 1, error: '', facts: [] };
const press = (name: string, o: Pick<ActStep, 'expect' | 'gone' | 'mayPay'> = {}): ActStep => ({ step: 'click', ref: numbered(name), ...o });

/** The acts over a scripted page: `does` is what each send answers and what the page is after it, `waits` what the page
 *  is after each wait. */
const acted = async (first: Page, steps: readonly ActStep[], o: { readonly does?: readonly (readonly [Page | null, RunAnswer | string])[]; readonly waits?: readonly Page[]; readonly basis?: Page; readonly code?: string } = {}): Promise<{ readonly did: Acted; readonly sent: readonly (readonly RunStep[])[]; readonly waits: number; readonly afters: readonly (string | undefined)[] }> => {
  let page: Page | null = first, waited = 0;
  const afters: (string | undefined)[] = [], said: string[] = [], sent: (readonly RunStep[])[] = [], does = [...(o.does ?? [])], waits = [...(o.waits ?? [])];
  const deps: ActDeps = {
    read: () => Promise.resolve(page === null ? err('the browser went') : ok(readingOf(page))),
    worded: (l) => Promise.resolve(l),
    send: (program) => {
      sent.push(program);
      if (program[0]?.step === 'code') said.push(`answer ${String(sent.length)}`);
      const [next, answer] = does.shift() ?? [page, RAN];
      page = next;
      return Promise.resolve(typeof answer === 'string' ? err(answer) : ok(answer));
    },
    wait: (w) => { waited += 1; afters.push(w.step === 'wait' && 'after' in w ? w.after : undefined); page = page === null ? null : waits.shift() ?? page; return Promise.resolve(ok(RAN)); },
    navigate: () => Promise.resolve(ok(true)),
    heard: () => 0, since: () => [], said, pictures: [], scripted: () => false, code: () => Promise.resolve(o.code ?? null),
  };
  const did = await tabActs(deps)(steps, readingOf(o.basis ?? first).look);
  if (!did.ok) throw new Error(did.error);
  return { did: did.value, sent, waits: waited, afters };
};
const START: Page = { lines: ['Save', 'Delete'] };

describe('a batch of acts', () => {
  it('stops at a press that changed nothing, and sends nothing after it', async () => {
    const { did, sent } = await acted(START, [press('Save'), press('Delete')]);
    expect([outcomes(did), sent.length, did.page]).toEqual([['nothing changed'], 1, { full: false, lines: [] }]);
  });

  it('takes no row for gone or new that only came past the room for the list, or from there', async () => {
    const page = async (from: Page, to: Page): Promise<Acted['page']> => (await acted({ ...from, room: 2 }, [press('Save')], { does: [[{ ...to, room: 2 }, RAN]] })).did.page;
    const long: Page = { lines: ['Save', 'Delete', 'Moved'] }, pushed: Page = { lines: ['Welcome', 'Save', 'Delete', 'Moved'] };
    expect(await page(long, pushed)).toEqual({ full: false, lines: ['+ button "Welcome" [e7]'] });
    expect(await page(pushed, long)).toEqual({ full: false, lines: ['- button "Welcome" [e7]'], risen: 1 });
    // One that changed as it crossed is shown, or counted where it is not listed now.
    expect(await page(pushed, { ...long, values: { Delete: 'all' } })).toEqual({ full: false, lines: ['~ button "Delete" [e2] = "all"', '- button "Welcome" [e7]'] });
    expect(await page(long, { ...pushed, values: { Delete: 'all' } })).toEqual({ full: false, lines: ['+ button "Welcome" [e7]'], past: 1 });
    expect(await page(long, { lines: ['Save', 'Moved'] })).toEqual({ full: false, lines: ['- button "Delete" [e2]'], risen: 1 });
  });

  it('goes on after a key that only selects or moves, which leaves the page as it was', async () => {
    const { did } = await acted(START, [{ step: 'keys', text: 'mod+a' }, { step: 'keys', text: 'ArrowRight' }, { step: 'keys', text: 'Enter' }, press('Delete')]);
    expect(did.receipts.map((r) => r.step.step === 'keys' && r.step.text)).toEqual(['mod+a', 'ArrowRight', 'Enter']);
  });

  it('goes on after code that only reads, with the answer of each, and stops at code that was to change something', async () => {
    const code = (n: number, does: 'reads' | 'changes'): ActStep => ({ step: 'code', js: `return at(${String(n)})`, does });
    const { did, afters } = await acted(START, [...[1, 2, 3, 4, 5].map((n) => code(n, 'reads')), code(6, 'changes'), press('Save')]);
    expect(did.receipts.map((r) => r.said)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `answer ${String(n)}`));
    // The page is given its time after each, and only code declared to change something is watched for a late answer.
    expect(afters).toEqual([...Array.from({ length: 5 }, () => 'code-reads'), 'code']);
  });

  it('sends no act before what became of code that ran on is told, and gives the page as it is then', async () => {
    const code = 'the code that still ran in the page has ended since: the code returned: 8', after = { lines: [...START.lines, 'Saved'] };
    const { did, sent } = await acted(after, [press('Save'), press('Delete')], { basis: START, code });
    expect([did.receipts, sent]).toMatchObject([[{ outcome: 'failed', why: `${code}. This step was not made: go by the page as it is now` }], []]);
    expect(did.page.lines.join('\n')).toContain('Saved');
    const waited = await acted(after, [{ step: 'wait', signal: 'idle', timeoutMs: 1 }], { code });
    expect([waited.did.receipts[0]?.note?.startsWith(code), waited.sent]).toEqual([true, []]);
  });

  it('waits for an expected text that comes late, and never sends the act again for it', async () => {
    const saved = { lines: [...START.lines, 'Saved'] };
    const { did, sent } = await acted(START, [press('Save', { expect: 'saved' }), press('Delete', { expect: 'Gone' })], { waits: [START, START, saved] });
    expect([outcomes(did), sent.length]).toEqual([['expected', 'not as expected'], 2]);
  });

  it('says an expected text proves nothing when it stood there before, and takes one more place as proof', async () => {
    const { did } = await acted(START, [press('Save', { expect: 'Delete' }), press('Save', { gone: 'Undo' })], { does: [[{ lines: [...START.lines, 'Moved'] }, RAN], [{ lines: START.lines }, RAN]] });
    expect(did.receipts.map((r) => [r.outcome, r.note])).toEqual([['changed', '"Delete" stood on the page before the act'], ['changed', '"Undo" was not on the page before the act']]);
    const more = await acted(START, [press('Save', { expect: 'Delete' })], { does: [[{ lines: [...START.lines, 'Delete copy'] }, RAN]] });
    expect(outcomes(more.did)).toEqual(['expected']);
  });

  it('holds a press that pays unless it was cleared, sending nothing', async () => {
    const paying = { ...START, pays: 'Save' };
    const held = await acted(paying, [press('Save')]), cleared = await acted(paying, [press('Save', { mayPay: true })]);
    expect([outcomes(held.did), held.sent.length, cleared.sent.length]).toEqual([['held'], 0, 1]);
  });

  it('tells an act refused before its input from one that broke off after it', async () => {
    const refused: RunAnswer = { ...RAN, done: 0, error: 'step 1 click: it is covered' };
    const ends = async (answer: RunAnswer | string): Promise<readonly string[]> => outcomes((await acted(START, [press('Save'), press('Delete')], { does: [[START, answer]] })).did);
    expect(await ends(refused)).toEqual(['failed']);
    expect(await ends({ ...refused, sent: true })).toEqual(['unknown']);
    expect(await ends('the link closed')).toEqual(['unknown']);
  });

  it('sends nothing to a page that names no document, which cannot say what an act changed', async () => {
    const older = { ...START, doc: null }, { did, sent } = await acted(older, [press('Save'), press('Delete')]);
    expect([did.receipts, sent]).toMatchObject([[{ outcome: 'failed', why: UNSENT }], []]);
    // The page may be another browser's by the time the next act is due.
    const moved = await acted(START, [press('Save'), press('Delete')], { does: [[{ ...older, lines: ['Delete'] }, RAN]] });
    expect([moved.did.receipts.at(-1), moved.sent.length]).toMatchObject([{ why: UNSENT }, 1]);
  });

  it('keeps its receipts when the browser goes, and says why it went', async () => {
    const { did } = await acted(START, [press('Save'), press('Delete')], { does: [[{ lines: ['Delete'] }, RAN], [null, RAN]] });
    expect([outcomes(did), did.lost, did.look.all.length]).toEqual([['changed', 'unknown'], 'the browser went', 1]);
  });

  it('goes on over a changed route and ends at another document, whose every line is shown', async () => {
    const route = { ...START, url: 'https://example.test/two' }, other = { lines: ['Welcome'], doc: 'two', url: 'https://example.test/three' };
    const { did } = await acted(START, [press('Save'), press('Delete'), press('Save')], { does: [[route, RAN], [other, RAN]] });
    expect(did.receipts.map((r) => r.events.map((e) => e.kind))).toEqual([['route'], ['page']]);
    expect(did.page).toEqual({ full: true, lines: ['button "Welcome" [e7]'] });
    // The same address loaded again is another document too.
    const again = await acted(START, [press('Save'), press('Delete')], { does: [[{ ...START, doc: 'two' }, RAN]] });
    expect(again.did.receipts.map((r) => r.events.map((e) => e.kind))).toEqual([['page']]);
  });

  it('tells a page whose rows were only named anew from another page, and shows it whole', async () => {
    const was: Page = { ...START, load: 'a' }, anew: Page = { ...was, doc: 'two' };
    const { did, sent } = await acted(was, [press('Save'), press('Delete')], { does: [[anew, RAN]] });
    expect([did.receipts, sent.length, did.page]).toMatchObject([[{ outcome: 'nothing changed', events: [{ kind: 'anew' }] }], 1, { full: true, lines: did.look.kept.lines }]);
    const saved = await acted(was, [press('Save')], { does: [[{ ...anew, lines: [...was.lines, 'Saved'] }, RAN]] });
    expect(saved.did.receipts).toMatchObject([{ outcome: 'changed', events: [{ kind: 'anew' }] }]);
    const broke = await acted(was, [press('Save')], { does: [[anew, 'the browser went away']] });
    expect(broke.did.receipts).toMatchObject([{ outcome: 'unknown', why: 'the browser went away', events: [{ kind: 'anew' }] }]);
    const left = await acted(was, [press('Save')], { does: [[{ ...anew, load: 'b' }, RAN]] });
    expect(left.did.receipts).toMatchObject([{ outcome: 'changed', events: [{ kind: 'page' }] }]);
  });

  it('gives up sooner on a text that does not come once the act has changed something', async () => {
    const reads = async (does: Page): Promise<number> => (await acted(START, [press('Save', { expect: 'Stored' })], { does: [[does, RAN]] })).waits;
    expect(await reads({ lines: [...START.lines, 'Saved'] })).toBeLessThan(await reads(START));
  });

  it('takes what a page moves by itself for no answer, and says so', async () => {
    const clock = (time: number, more: readonly string[] = []): Page => ({ lines: [...START.lines, 'Clock', ...more], values: { Clock: String(time) }, moved: 'content' });
    const ticking = Array.from({ length: 20 }, (_, i) => clock(i + 2));
    const dead = await acted(clock(1), [press('Save'), press('Delete')], { basis: clock(0), waits: ticking });
    expect(dead.did.receipts.map((r) => [r.outcome, r.note])).toEqual([['nothing changed', 'the page moves by itself']]);
    const real = await acted(clock(1), [press('Save')], { basis: clock(0), waits: Array.from({ length: 20 }, (_, i) => clock(i + 2, ['Saved'])) });
    expect(outcomes(real.did)).toEqual(['changed']);
    // The row a late answer had moved before the act is the act's own when it moves once and stands.
    const counted = await acted(clock(1), [press('Save')], { basis: clock(0), does: [[{ ...clock(2) }, RAN]], waits: [{ lines: [...START.lines, 'Clock'], values: { Clock: '2' } }] });
    expect(outcomes(counted.did)).toEqual(['changed']);
    const missed = await acted(clock(1), [press('Save', { expect: 'Stored' })], { basis: clock(0), waits: ticking });
    expect(missed.did.receipts.map((r) => [r.outcome, r.note])).toEqual([['not as expected', 'the page moves by itself']]);
    expect(missed.waits).toBeLessThan(8);
  });

  it('knows nothing of what a press on a drawn picture did, and goes on', async () => {
    const { did } = await acted({ lines: ['chart'] }, [press('chart'), press('chart')]);
    expect(outcomes(did)).toEqual(['unknown', 'unknown']);
  });

  it('answers a dialog written after no act without sending it', async () => {
    const { did, sent } = await acted(START, [{ step: 'dialog', answer: 'accept' }]);
    expect([outcomes(did), sent.length]).toEqual([['failed'], 0]);
  });

  it('says a field holds other than what was typed, and never a kept secret or a value the field does not show', async () => {
    // As a site that turns an upper bound into a range does: the runner types once, and the page rewrites what it took.
    const shown = (value?: string): Page => ({ lines: [...START.lines, FIELD], ...(value === undefined ? {} : { values: { [FIELD]: value } }) });
    const typing = (text: string, o: { readonly secret?: 'password' } = {}): ActStep => ({ step: 'type', ref: numbered(FIELD), text, ...o });
    const noteOf = async (before: Page, step: ActStep, after: Page): Promise<string | undefined> => (await acted(before, [step], { does: [[after, RAN]] })).did.receipts[0]?.note;
    expect(await noteOf(shown(), typing('100'), shown('80 to 100'))).toBe('its value is "80 to 100" now, not "100" as typed');
    expect(await noteOf(shown('80 to 100'), typing('42'), shown('42'))).toBe('its value is "42" now');
    const long = `${'b'.repeat(75)}100`;
    expect(await noteOf(shown('42'), typing(long), shown(`80 to ${long}`))).toBe(`its value is "80 to ${'b'.repeat(54)}" now (the first 60 of 84 characters), not "${'b'.repeat(60)}" (the first 60 of 78 characters) as typed`);
    expect(await noteOf(shown('42'), typing('', { secret: 'password' }), shown('80 to 100')) ?? '').not.toContain('as typed');
    expect(await noteOf(shown('42'), typing('7'), shown()) ?? '').not.toMatch(/7|as typed/u);
    expect((await acted(shown('42'), [press('Save')])).did.receipts[0]?.note ?? '').not.toContain('as typed');
  });
});

describe('the files a step saves', () => {
  const file = (url: string, name: string, state: 'started' | 'done' | 'failed'): Fact => ({ kind: 'download', data: { url, name, state, ...(state === 'done' ? { path: `/Downloads/${name}` } : {}) } });
  it('takes a download by its address, named by its last fact', () => {
    expect(fileNotes([file('https://a.test/export?id=42', 'export?id=42', 'started'), file('https://a.test/export?id=42', 'report.pdf', 'done')])).toEqual([]);
    expect(fileNotes([file('https://a.test/export?id=42', 'export?id=42', 'started')])).toEqual(['export?id=42 is still being saved']);
    expect(fileNotes([file('https://a.test/x', 'x', 'started'), file('https://a.test/y', 'y.csv', 'failed'), file('https://a.test/x', 'x.pdf', 'done')])).toEqual(['the download of y.csv failed']);
  });

  it('keeps apart two downloads of one name from two addresses', () => {
    expect(fileNotes([file('https://a.test/1', 'report.pdf', 'done'), file('https://b.test/2', 'report.pdf', 'started')])).toEqual(['report.pdf is still being saved']);
    expect(fileNotes([file('https://b.test/2', 'report.pdf', 'started'), file('https://a.test/1', 'report.pdf', 'done')])).toEqual(['report.pdf is still being saved']);
  });
});
