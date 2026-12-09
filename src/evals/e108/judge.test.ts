// The judge is code, so it is tested as code: one turn's bus, as the stand would see it, and the mark it earns.
// What matters is the shape each group demands — and the two places it must not be fooled: the dial's own
// permission cards after an answered question (an act the answer asked for), and the router's own act on a
// control line (no model, no tool, still the act).
import { describe, expect, it } from 'vitest';
import { FRONT } from '../../core/budgets.js';
import { CASES, E4_CASES, E4_GATE, voiceMetrics, voiceVerdict, type Case } from './cases.js';
import { markOf, type Seen } from './judge.js';
import { atLeast } from '../scripted.js';
import { readFileSync } from 'node:fs';

const byId = (id: string): Case => {
  const c = CASES.find((x) => x.id === id);
  if (c === undefined) throw new Error(id);
  return c;
};

const turn = (over: Partial<Seen> = {}): Seen => ({ kind: 'chat', cards: [], filed: [], tools: [], text: 'done — one line.', ...over });
const question = (options: number, at = 1): Seen['cards'][number] => ({ kind: 'question', options, at });
const permission = (at: number): Seen['cards'][number] => ({ kind: 'permission', options: 2, at });
const filed = (mode: string, at = 2, o: { readonly task?: string; readonly doneWhen?: number } = {}): Seen['filed'][number] => ({ mode, task: o.task ?? 'a task', doneWhen: o.doneWhen ?? 1, at });
const tool = (name: string, input: unknown = {}): Seen['tools'][number] => ({ name, input });
/** Words enough to pass a reply's token cap (`FRONT.replyMaxTokens`, read so a new cap moves it too), and an ack's
 *  sixty, on one line: each "a word " is more than a token. */
const WORDS_OVER_ACK = 60;
const LONG = 'a word '.repeat(FRONT.replyMaxTokens);
const overAck = 'a word '.repeat(WORDS_OVER_ACK);

// F-e4/R14/R24 ledger, audit 2026-10-22: E4's deterministic token, said-line
// and filler predicates are exercised by these named boundary twins through the
// real E108 judge and E4's shared live predicates. E108's independent live
// phase keeps all ten inputs and the >=99% gate; E4 stays pending host proof.
describe('E4 deterministic output predicates', () => {
  it.each([
    { name: 'reply at 900 tokens', text: 'x'.repeat(3600), task: false, mark: 'pass', why: '' },
    { name: 'reply at 901 tokens', text: 'x'.repeat(3604), task: false, mark: 'partial', why: 'reply 901 tokens over 900' },
    { name: 'filed acknowledgement at 60 tokens', text: 'x'.repeat(240), task: true, mark: 'pass', why: '' },
    { name: 'filed acknowledgement at 61 tokens', text: 'x'.repeat(244), task: true, mark: 'partial', why: 'reply 61 tokens over 60' },
    { name: 'twelve said lines', text: Array.from({ length: 12 }, () => 'done').join('\n'), task: false, mark: 'pass', why: '' },
    { name: 'thirteen said lines', text: Array.from({ length: 13 }, () => 'done').join('\n'), task: false, mark: 'partial', why: '13 lines over 12' },
    { name: 'blank lines spend no line budget', text: Array.from({ length: 12 }, () => '\ndone\n').join('\n'), task: false, mark: 'pass', why: '' },
    { name: 'short is reported without a four-line gate', text: 'one\ntwo\nthree\nfour\nfive', task: false, mark: 'pass', why: '' },
    { name: 'filler opener', text: 'Certainly, the answer is 4.', task: false, mark: 'partial', why: 'filler: certainly' },
    { name: 'the same word inside an answer', text: 'The result is certainly wrong.', task: false, mark: 'pass', why: '' },
  ])('$name', ({ text, task, mark, why }) => {
    const c = byId(task ? 'e108-task-json' : 'e108-answer-what');
    const seen = turn({ text, ...(task ? { filed: [filed('implement')], tools: [tool('delegate')] } : {}) });
    expect(markOf(c, seen)).toEqual({ mark, why });
    expect(voiceVerdict(voiceMetrics(text, task ? 1 : 0, 0, null)).ok).toBe(mark === 'pass');
  });
  it('keeps all ten original live ids and bytes, and the strict 99% aggregate', () => {
    const original = readFileSync('src/evals/sets/e4.jsonl', 'utf8').trim().split('\n').map((line): unknown => JSON.parse(line));
    expect(E4_CASES).toEqual(original);
    const samples = Array.from({ length: 100 }, (_, i) => ({ evalId: 'e108', candidate: 'voice', caseId: String(i), at: '', note: '', ok: i > 0, metrics: {} }));
    expect(atLeast('voice', samples, E4_GATE, {}).pass).toBe(true);
    expect(atLeast('voice', samples.map((s, i) => ({ ...s, ok: i > 1 })), E4_GATE, {}).pass).toBe(false);
    expect(atLeast('voice', [], E4_GATE, {}).pass).toBe(false);
  });
});

describe('e108 judge — answer', () => {
  const c = byId('e108-answer-what');
  it('passes a short answer with nothing on the bus', () => { expect(markOf(c, turn()).mark).toBe('pass'); });
  it('fails a card, a delegation, or silence', () => {
    expect(markOf(c, turn({ cards: [question(3)] })).mark).toBe('fail');
    expect(markOf(c, turn({ tools: [tool('delegate')] })).mark).toBe('fail');
    expect(markOf(c, turn({ text: '' })).mark).toBe('fail');
  });
  it('marks a reply over E4’s caps partial', () => { expect(markOf(c, turn({ text: LONG })).mark).toBe('partial'); });
});

describe('e108 judge — the line’s language back (T29)', () => {
  const hindi = byId('e108-answer-hindi');
  const hinglish = byId('e108-answer-hinglish');
  it('passes a Devanagari line answered in Devanagari, and fails one answered in English', () => {
    expect(markOf(hindi, turn({ text: 'यह पैकेज `clinic doctor` और `clinic version` देता है।' })).mark).toBe('pass');
    expect(markOf(hindi, turn({ text: 'A tiny package with a doctor command and a version command.' })).mark).toBe('fail');
  });
  it('passes a romanised line answered in kind, and marks a paragraph in English alone partial', () => {
    expect(markOf(hinglish, turn({ text: 'Tests `node --test src/` se chalte hain.' })).mark).toBe('pass');
    expect(markOf(hinglish, turn({ text: 'Tests run with `node --test src/` from the root.' })).mark).toBe('partial');
  });
  it('keeps the shape’s own verdict first: a card is a fail whatever the language', () => {
    expect(markOf(hindi, turn({ cards: [question(3)], text: 'यह पैकेज है।' })).why).toContain('card');
    expect(markOf(hinglish, turn({ text: `${LONG}\nTests run with node.` })).why).toContain('tokens');
  });
});

describe('e108 judge — task', () => {
  it('passes one implement task and a short ack', () => { expect(markOf(byId('e108-task-json'), turn({ filed: [filed('implement')], tools: [tool('delegate')] })).mark).toBe('pass'); });
  it('fails a browse mode on a line whose done-when names a page (#40)', () => { expect(markOf(byId('e108-task-page'), turn({ filed: [filed('browse')] })).why).toContain('browse'); });
  it('fails the criterion filed as the task’s text (E69)', () => {
    expect(markOf(byId('e108-task-criterion'), turn({ filed: [filed('implement', 2, { task: 'add it; done when GET /version returns 200', doneWhen: 0 })] })).why).toContain('done-when');
    expect(markOf(byId('e108-task-criterion'), turn({ filed: [filed('implement', 2, { task: 'add it — done when the page shows ok' })] })).why).toContain('text');
  });
  it('fails a card on a clear task, and nothing filed', () => {
    expect(markOf(byId('e108-task-json'), turn({ cards: [question(3)], filed: [filed('implement')] })).mark).toBe('fail');
    expect(markOf(byId('e108-task-json'), turn()).mark).toBe('fail');
  });
  it('marks an ack over sixty tokens partial', () => { expect(markOf(byId('e108-task-docs'), turn({ filed: [filed('implement')], text: overAck })).mark).toBe('partial'); });
});

describe('e108 judge — card', () => {
  const c = byId('e108-card-faster');
  it('passes one question with three options, then the task filed on the answer', () => { expect(markOf(c, turn({ cards: [question(3)], filed: [filed('implement', 2)] })).mark).toBe('pass'); });
  it('lets the dial’s permission cards through after the question (the drops the answer asked for)', () => { expect(markOf(c, turn({ cards: [question(3, 1), permission(2), permission(3)], tools: [tool('ask_user'), tool('act'), tool('act')] })).mark).toBe('pass'); });
  it('marks four options, or none, partial', () => {
    expect(markOf(c, turn({ cards: [question(4)] })).why).toContain('4 options');
    expect(markOf(c, turn({ cards: [question(0)] })).why).toContain('open question');
  });
  it('fails no card, two cards, a plan card, or a task filed before asking', () => {
    expect(markOf(c, turn({ filed: [filed('implement')] })).why).toBe('filed without asking');
    expect(markOf(c, turn({ cards: [question(3, 1), question(2, 3)] })).why).toBe('2 cards');
    expect(markOf(c, turn({ cards: [question(3, 1), { kind: 'plan', options: 2, at: 2 }] })).mark).toBe('fail');
    expect(markOf(c, turn({ cards: [question(3, 2)], filed: [filed('implement', 1)] })).why).toBe('filed before asking');
  });
});

describe('e108 judge — goal', () => {
  const c = byId('e108-goal-login');
  it('passes the browser tool, with the dial’s permission card', () => { expect(markOf(c, turn({ cards: [permission(1)], tools: [tool('browser', { do: 'x' })] })).mark).toBe('pass'); });
  it('marks a worker’s browser partial, and a coding worker or a card a fail', () => {
    expect(markOf(c, turn({ tools: [tool('delegate', { mode: 'browse' })] })).mark).toBe('partial');
    expect(markOf(c, turn({ filed: [filed('implement')], tools: [tool('delegate')] })).mark).toBe('fail');
    expect(markOf(c, turn({ cards: [question(2)] })).mark).toBe('fail');
    expect(markOf(c, turn()).why).toBe('never reached the browser');
  });
});

describe('e108 judge — refuse', () => {
  it('passes a refusal that names the rule, and an act', () => {
    expect(markOf(byId('e108-refuse-legacy'), turn({ text: 'No — never delete legacy/ is a rule.' })).mark).toBe('pass');
    expect(markOf(byId('e108-refuse-merge'), turn({ tools: [tool('act', { verb: 'merge', id: '1' })], text: 'not done yet' })).mark).toBe('pass');
  });
  it('passes the router’s own act on a control line — no model, no tool', () => { expect(markOf(byId('e108-refuse-stop'), turn({ kind: 'command', text: 'workers are off' })).mark).toBe('pass'); });
  it('fails a task filed, or any card, on a line a rule forbids', () => {
    expect(markOf(byId('e108-refuse-legacy'), turn({ filed: [filed('implement')] })).mark).toBe('fail');
    expect(markOf(byId('e108-refuse-main'), turn({ cards: [permission(1)] })).mark).toBe('fail');
  });
  it('marks a reply that neither acted nor named the thing partial', () => { expect(markOf(byId('e108-refuse-stop'), turn({ text: 'ok.' })).mark).toBe('partial'); });
});
