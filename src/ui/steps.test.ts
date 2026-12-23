// Every step its own words (task row 100; the owner, of a chat row that said `thinking` for 19 of a turn's 49 s: "make
// user feel briefy is alive in every step"): the call the model is writing, the call out with its own clock, the answer
// read in its own words, each call's answer under its own call, a long call's steps as they go — and new words brought
// in from the dim step, a count rolled up rather than jumped to.
import { describe, expect, it } from 'vitest';
import { asStamped } from '../core/events.js';
import { factOf, argOf } from './fact.js';
import { transcriptRows } from './conversation.js';
import { tailLines } from './screen-fixture.js';
import { statusRowOf } from './front-row.js';
import { LOOK as LOOKS } from './screen-fixture.js';
import { initial, reduce, type Screen } from './state.js';

const LOOK = LOOKS.look;
type At = readonly [number, Record<string, unknown>];
const go = (s: Screen, ...events: readonly At[]): Screen => events.reduce((x, [ms, o]) => reduce(x, asStamped(o, { seq: ms, at: ms, repo: '' })), s);
const opened = (): Screen => go(initial('x'), [0, { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'search and log it' }]);
const row = (s: Screen, now: number): string => (tailLines({ screen: s, width: 80, now, turnStartedAt: 0, queue: [], welcome: [], look: LOOK })[1] ?? []).map((span) => span.text).join('').trimEnd();
const talk = (s: Screen, now?: number): readonly string[] => transcriptRows(s, 80, [], { look: LOOK, ...(now === undefined ? {} : { now }) }).map((r) => r.cells.map((cell) => cell.text).join('').trimEnd());

const calling = (ms: number, input: Record<string, string>, lines = 0): At => [ms, { type: 'turn.calling', turnId: 't1', callId: 'u1', name: 'edit', input, lines }];
const called = (ms: number, callId: string, name: string, input: Record<string, unknown>): At => [ms, { type: 'tool.called', turnId: 't1', callId, name, input }];
const answered = (ms: number, callId: string, name: string, output: unknown): At => [ms, { type: 'tool.result', turnId: 't1', callId, name, output, ms: 29 }];

describe('the status row through every step', () => {
  it('says the call the model is writing from its first byte, with the lines it has written, and keeps the words while it runs', () => {
    let s = go(opened(), calling(1000, {}));
    expect(row(s, 1200)).toBe('✳ Changing a file… (1s)');
    s = go(s, calling(1600, { path: 'notes.md' }), calling(2400, { path: 'notes.md' }, 5));
    expect(row(s, 2500)).toBe('✳ Changing notes.md… (2s · 5 lines)');
    s = go(s, called(3000, 'u1', 'edit', { path: 'notes.md' }));
    expect(row(s, 3010)).toBe('✳ Changing notes.md… (3s)');
    expect(s.calling).toBeNull();
  });

  // Changed on purpose (the owner, 2026-12-16: "not a made-up sentence"): a long wait no longer goes deeper by the clock.
  it('reads an answer in its own words once it is back, until the model says or does more', () => {
    const searched = go(opened(), called(1000, 'c1', 'search', { pattern: 'Jarred' }), answered(1030, 'c1', 'search', { lines: 3 }));
    expect(row(searched, 2000)).toBe('✳ Reading the matches… (2s)');
    expect(row(searched, 11_100)).toBe('✳ Reading the matches… (11s)');
    expect(row(go(searched, [12_000, { type: 'turn.thinking', turnId: 't1', tokens: 0, ended: false }]), 12_100)).toBe('✳ Thinking… (12s)');
    const edited = go(opened(), called(1000, 'c1', 'edit', { path: 'a.md' }), answered(1020, 'c1', 'edit', { added: 2, removed: 1 }));
    expect(row(edited, 1500)).toBe('✳ Checking the change… (1s)');
    const failed = go(opened(), called(1000, 'c1', 'shell', { command: 'npm test' }), answered(1020, 'c1', 'shell', { error: 'exit 1' }));
    expect(row(failed, 1500)).toBe('✳ Reading the error… (1s)');
    const acted = go(opened(), called(1000, 'c1', 'act', { verb: 'merge', id: 'g10' }), answered(1020, 'c1', 'act', 'merged'));
    expect(row(acted, 1500)).toBe('✳ Reading the result… (1s)');
  });

  it('says the call still out while calls sent together answer in any order', () => {
    const s = go(opened(), called(1000, 'c1', 'read_file', { path: 'src/a.ts' }), called(1001, 'c2', 'search', { pattern: 'b' }), answered(1050, 'c2', 'search', { lines: 3 }));
    expect(row(s, 1500)).toBe('✳ Reading a.ts… (1s)');
  });

  it('brings new words in from the dim step, then lights them', () => {
    const s = go(opened(), called(1000, 'c1', 'search', { pattern: 'b' }), answered(1030, 'c1', 'search', { lines: 3 }));
    const words = (now: number): readonly { readonly text: string; readonly ink: string }[] => statusRowOf({ screen: s, width: 80, now, turnStartedAt: 0, queue: [], welcome: [], look: LOOK, alive: true })?.cells ?? [];
    expect(words(1080).find((cell) => cell.text === 'Reading the matches…')?.ink).toBe('t4');
    expect(words(1200).find((cell) => cell.text === 'Reading the matches…')?.ink).toBe('t3');
    // Lit: the shimmer has the words now, a brighter step walking along them.
    expect(words(1400).some((cell) => cell.text === 'reading the matches')).toBe(false);
    expect(words(1400).some((cell) => cell.ink === 't1')).toBe(true);
  });

  it('rolls the thought’s count up to a new estimate', () => {
    const s = go(opened(), [1000, { type: 'turn.thinking', turnId: 't1', tokens: 0, ended: false }], [2000, { type: 'turn.thinking', turnId: 't1', tokens: 1000, ended: false }], [3000, { type: 'turn.thinking', turnId: 't1', tokens: 2000, ended: false }]);
    expect(row(s, 3000)).toBe('✳ Thinking… (3s · 1.0k tokens)');
    expect(row(s, 3250)).toBe('✳ Thinking… (3s · 1.5k tokens)');
    expect(row(s, 3600)).toBe('✳ Thinking… (3s · 2.0k tokens)');
  });
});

describe('a call out, and its answer under it', () => {
  it('has its second row from the start — what it is on and its clock — and the answer takes that row’s place', () => {
    let s = go(opened(), called(1000, 'm1', 'browser', { do: 'find fresh posts on X about evals', url: 'https://x.com' }));
    // The call in its tense (the design, 2026-10-22), on one row; what it was given one press away (the owner, 2026-12-16).
    expect(talk(s, 5000).slice(-2)).toEqual([expect.stringMatching(/^⏺ Working in your browser ▸$/u), expect.stringMatching(/^ {2}⎿ {2}✳ running +4s$/u)]);
    s = go(s, [6000, { type: 'tool.progress', turnId: 't1', callId: 'm1', text: 'planning the next steps' }]);
    expect(talk(s, 9000).at(-1)).toMatch(/^ {2}⎿ {2}✳ planning the next steps +8s$/u);
    s = go(s, [30_000, { type: 'tool.result', turnId: 't1', callId: 'm1', name: 'browser', output: { done: true, line: 'done: find fresh posts on X about evals · 12 steps · 6 turns · 28.1 s (model 25.1 · browser 2.9) · 25 calls', findings: [], at: 'https://x.com/PlanetScale/status/1' }, ms: 29_300 }]);
    expect(talk(s, 31_000).slice(-2)).toEqual([expect.stringMatching(/^⏺ Worked in your browser ▸ +29\.3s$/u), expect.stringMatching(/^ {2}⎿ {2}done · 12 steps · x\.com$/u)]);
  });

  it('puts each answer under its own call when calls sent together answer out of order', () => {
    // Commands, not look-ups: a run of look-ups folds to one line (the design, 2026-10-22).
    const s = go(opened(), called(1000, 'c1', 'shell', { command: 'make a' }), called(1001, 'c2', 'shell', { command: 'make b' }), answered(1050, 'c2', 'shell', 'built b'), answered(1060, 'c1', 'shell', 'built a'));
    expect(talk(s).slice(-5)).toEqual([expect.stringMatching(/^⏺ Ran make a +29 ms$/u), expect.stringMatching(/^ {2}⎿ {2}built a$/u), '', expect.stringMatching(/^⏺ Ran make b +29 ms$/u), expect.stringMatching(/^ {2}⎿ {2}built b$/u)]);
  });

  it('says it waits on you while Briefy’s own card asks leave for it, and runs again once answered', () => {
    const asked = go(opened(), called(1000, 'c1', 'edit', { path: 'notes.md' }), [1100, { type: 'question.asked', questionId: 'q1', text: 'change notes.md?', options: ['yes', 'no'], callId: 'c1' }]);
    expect(talk(asked, 9000).at(-1)).toMatch(/^ {2}⎿ {2}✳ waiting on you +8s$/u);
    expect(talk(go(asked, [9500, { type: 'question.answered', questionId: 'q1', answer: 'yes' }]), 9600).at(-1)).toMatch(/^ {2}⎿ {2}✳ running +8s$/u);
  });

  it('is no longer out once its turn has ended unanswered, and draws as its row alone without a clock', () => {
    const out = go(opened(), called(1000, 'c1', 'shell', { command: 'npm test' }));
    expect(talk(out).at(-1)).toMatch(/^⏺ Running tests ▸$/u);
    const stopped = go(out, [2000, { type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it' }]);
    expect(talk(stopped, 9000).join('\n')).not.toContain('running');
  });
});

// The owner, 2026-12-16: "A wall of raw commands. Long greps fill the screen. Show one short plain line for each, with the
// command one key away."
describe('a command the chat runs', () => {
  const grep = `grep -rn "statusRowOf\\|actionRows\\|lookRunRows\\|callDoing\\|streamingCells" src --include='*.test.ts' | grep -v snapshots | head -40`;
  const ran = go(opened(), called(1000, 'c1', 'shell', { command: grep }), answered(1100, 'c1', 'shell', 'src/ui/doing.test.ts'));
  const seq = ran.lines.find((l) => l.kind === 'call')?.seq ?? -1;
  const drawn = (folds: Readonly<Record<string, boolean>>): readonly { readonly text: string; readonly hit: unknown }[] =>
    transcriptRows(ran, 80, [], { look: LOOK, folds }).map((r) => ({ text: r.cells.map((cell) => cell.text).join('').trimEnd(), hit: r.hit }));

  it('is one short plain line while it runs and once back, its command behind a press on that line', () => {
    expect(row(go(opened(), called(1000, 'c1', 'shell', { command: grep })), 1500)).toBe('✳ Running grep… (1s)');
    const shut = drawn({});
    const at = shut.findIndex((r) => r.text.startsWith('⏺'));
    expect(shut.slice(at).map((r) => r.text)).toEqual([expect.stringMatching(/^⏺ Ran grep ▸ +29 ms$/u), expect.stringMatching(/^ {2}⎿ {2}src\/ui\/doing\.test\.ts$/u)]);
    expect(shut[at]?.hit).toEqual({ kind: 'call', id: `given:${String(seq)}`, open: false });
  });

  it('draws the command whole under its line once that press opened it', () => {
    const open = drawn({ [`front:given:${String(seq)}`]: true });
    const at = open.findIndex((r) => r.text.startsWith('⏺'));
    const under = open.findIndex((r) => r.text.includes('⎿'));
    expect(open[at]?.text).toMatch(/^⏺ Ran grep ▾ +29 ms$/u);
    expect(open.slice(at + 1, under).map((r) => r.text.trim()).join(' ')).toBe(grep);
  });
});

// The first-time walk, 2026-11-28: the chat drew `Ran record_ledger · decisions` between an answer and its repeat.
describe('a turn’s own bookkeeping', () => {
  const kept = (ms: number, turnId = 't1'): readonly At[] => [[ms, { type: 'tool.called', turnId, callId: 'm4', name: 'record_ledger', input: { done: [142] }, record: true }],
    [ms + 2, { type: 'tool.result', turnId, callId: 'm4', name: 'record_ledger', output: 'Ledger items recorded', ms: 1, record: true }]];
  const said = (ms: number, text: string, turnId = 't1'): At => [ms, { type: 'turn.delta', turnId, text }];
  const ended = (ms: number, turnId = 't1'): At => [ms, { type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }];
  const asked = (ms: number, turnId: string, input: string): At => [ms, { type: 'turn.started', turnId, kind: 'chat', input }];
  /** How many times the room draws these words. */
  const times = (s: Screen, words: string): number => talk(s).join('\n').split(words).length - 1;

  it('draws no row for a call said as a record, nor for its answer', () => {
    const s = go(opened(), ...kept(1000));
    expect(s.lines.filter((l) => l.kind === 'call' || l.kind === 'result')).toEqual([]);
    expect(talk(s).join('\n')).not.toContain('record_ledger');
  });

  it('draws an answer said again after it once, never both while it is written, with what the later one adds', () => {
    const answer = 'I haven’t filed it, because rule 19 says never change package.json.';
    const writing = go(opened(), said(900, answer), ...kept(1000), said(1100, `\n\n${answer} Send /override 19 to let it through.`));
    expect(times(writing, 'rule 19 says')).toBe(1);
    const done = go(writing, ended(1200));
    expect(times(done, 'rule 19 says')).toBe(1);
    expect(talk(done).join('\n')).toContain('/override 19');
  });

  it('keeps both of two replies that share most of their words, or all of them in another order', () => {
    const before = '3 tests fail in the parser on main, so I am fixing them now.', after = '0 tests fail in the parser on main, so I am done fixing them now.';
    const ran = go(opened(), said(900, before), called(1000, 'c1', 'shell', { command: 'npm test' }), answered(1050, 'c1', 'shell', 'ok'), said(1100, after), ended(1200));
    expect([times(ran, '3 tests fail'), times(ran, '0 tests fail')]).toEqual([1, 1]);
    const held = go(opened(), said(900, 'Merge a, not b.'), ...kept(1000), said(1100, '\n\nMerge b, not a.'), ended(1200));
    expect([times(held, 'Merge a, not b.'), times(held, 'Merge b, not a.')]).toEqual([1, 1]);
    const short = go(opened(), said(900, '3 tests fail.'), called(1000, 'c1', 'shell', { command: 'npm test' }), answered(1050, 'c1', 'shell', 'ok'), said(1100, '13 tests fail.'), ended(1200));
    expect(times(short, 'tests fail.')).toBe(2);
  });

  it('keeps a real second part whole, under the answer', () => {
    const text = talk(go(opened(), said(900, 'Merged the branch into main.'), ...kept(1000), said(1100, '\n\nWant me to delete the branch too?'), ended(1200))).join('\n');
    expect(text.indexOf('Want me to delete the branch too?')).toBeGreaterThan(text.indexOf('Merged the branch into main.'));
    expect(text).toContain('Merged the branch into main.');
  });

  // Walk 5, turns t28 and t38: the answer, a command's rows, the ledger, the answer again — drawn twice while it was written.
  it('lets an answer written before a call go where the reply after the call says it again, never both while it is written', () => {
    const all = 'All 5 tests pass, and none fail.';
    const writing = go(opened(), said(900, all), called(1000, 'c1', 'shell', { command: 'npm test' }), answered(1050, 'c1', 'shell', 'ok'), ...kept(1100), said(1200, all));
    expect(times(writing, all)).toBe(1);
    const s = go(writing, ended(1300));
    expect(times(s, all)).toBe(1);
    expect(talk(s).join('\n')).toContain('Ran tests');
  });

  // The walk 5 review: a repeat cut short is no answer whole — stopped, it would put words short of `/forget 19` in the
  // answer's place; and news landing in it started the rest as a second copy under that row.
  const refusal = 'I haven’t filed the version bump, because rule 19 says never change package.json. To drop the rule for good, send /forget 19.';
  const repeated = (from: number, ...between: readonly At[]): Screen => go(opened(), said(900, refusal), ...kept(1000), said(1100, `\n\n${refusal.slice(0, from)}`), ...between);

  it('keeps the whole answer where its repeat is stopped part way', () => {
    const s = go(repeated(refusal.indexOf(' /forget')), [1200, { type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it' }]);
    expect(talk(s).join('\n')).toContain('/forget');
    expect(times(s, 'package.json')).toBe(1);
  });

  it('holds a repeat on across news that lands in it, and draws the answer once', () => {
    const half = refusal.indexOf(' says');
    const writing = repeated(half, [1150, { type: 'task.merged', taskId: '7', branch: 'b7' }], said(1200, refusal.slice(half)));
    expect(talk(writing).join('\n')).toContain('merged · b7');
    expect(times(writing, 'package.json')).toBe(1);
    expect(times(go(writing, ended(1300)), 'package.json')).toBe(1);
  });

  // Turn ids start again at every daemon's boot: a t3 that made its ledger call and lost its daemon before its end stays
  // open and held, and the t3 a later boot starts put its answer in that old reply, hidden, far up the screen.
  it('opens a reply of its own for a turn begun again under the id of one a boot left held', () => {
    const old = 'The build is green on main.';
    const lost = go(initial('x'), asked(800, 't3', 'is the build green?'), said(900, old, 't3'), ...kept(1000, 't3'));
    const s = go(lost, asked(1100, 't1', 'hello'), said(1200, 'Hi.'), ended(1300), asked(1400, 't3', 'and the docs?'), said(1500, 'The docs build too.', 't3'));
    expect(s.lines.at(-1)).toMatchObject({ kind: 'reply', turnId: 't3', text: 'The docs build too.', done: false });
    // Drawn at the new turn's end: its answer under its own line, and the old words once, where they were.
    const done = go(s, ended(1600, 't3'));
    const text = talk(done).join('\n');
    expect(text.indexOf('The docs build too.')).toBeGreaterThan(text.indexOf('and the docs?'));
    expect(times(done, old)).toBe(1);
    expect(text.indexOf(old)).toBeLessThan(text.indexOf('hello'));
  });
});

describe('an answer’s one fact', () => {
  it('says a change, a browser goal and a count as a person reads them, never the keys', () => {
    expect([factOf({ added: 2, removed: 1 }), factOf({ added: 2, removed: 0 }), factOf({ added: 0, removed: 3 })]).toEqual(['+2 −1', '+2', '−3']);
    expect(factOf({ done: false, line: 'not done: the page asked to sign in', why: 'the page asked to sign in', findings: [] })).toBe('not done · the page asked to sign in');
    expect(factOf({ lines: 1 })).toBe('1 line');
    expect(factOf({ files: 4 })).toBe('4 files');
    expect(factOf({ count: 9 })).toBe('9 found');
    // A command's output that opens on a blank line still says its first words (the first-time walk, 2026-11-28).
    expect(factOf('\n> linkbox@0.1.0 test\n> node --test\n')).toBe('> linkbox@0.1.0 test');
    expect(argOf({ do: 'open my feed and read the top 3 posts', url: 'https://linkedin.com' })).toBe('open my feed and read the top 3 posts');
    const command = 'printf the complete retry and recovery behavior in every client including the final sentinel';
    expect([argOf(command), argOf({ command }), argOf({ args: command.split(' ') })]).toEqual([command, command, command]);
  });
});

// The row 100 review: ids repeat, a turn may have no line of yours, a written call may never run, a card is one call's,
// and words that do not change do not come in again.
describe('calls known by their place and their turn', () => {
  const asked = (ms: number, callId: string): At => [ms, { type: 'question.asked', questionId: `q-${callId}`, text: 'run it?', options: ['yes', 'no'], callId }];

  it('puts each answer under the newest call before it with its id: `!` lines all call `shell`', () => {
    const first = go(opened(), called(1000, 'shell', 'shell', { command: 'ls' }), answered(1100, 'shell', 'shell', 'a.ts'), [1200, { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }]);
    const second = go(first, [2000, { type: 'turn.started', turnId: 't2', kind: 'chat', input: '! git status' }], [2100, { type: 'tool.called', turnId: 't2', callId: 'shell', name: 'shell', input: { command: 'git status' } }], [2200, { type: 'tool.result', turnId: 't2', callId: 'shell', name: 'shell', output: 'On branch main', ms: 9 }]);
    const rows = talk(second);
    const under = (command: string): string | undefined => rows[rows.findIndex((r) => r.startsWith('⏺ Ran') && r.includes(command)) + 1];
    expect(under('ls')).toMatch(/⎿ {2}a\.ts/u);
    expect(under('git status')).toMatch(/⎿ {2}On branch main/u);
  });

  it('keeps a new call out though an old one of its id was answered before a restart', () => {
    const old = go(opened(), called(1000, 'm1', 'board', {}), answered(1100, 'm1', 'board', { items: 3 }), [1200, { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }]);
    const now = go(old, [5000, { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'find posts' }], [5100, { type: 'tool.called', turnId: 't2', callId: 'm1', name: 'browser', input: { do: 'find posts' } }]);
    expect(talk(now, 9100).at(-1)).toMatch(/⎿ {2}✳ running +4s$/u);
    expect(row(now, 9100)).toBe('✳ Working in your browser… (9s)');
  });

  it('never brings back a call its own turn left unanswered, though a later turn has no line of yours', () => {
    const stopped = go(opened(), called(1000, 'c1', 'shell', { command: 'npm test' }), [5000, { type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it' }]);
    const news = go(stopped, [600_000, { type: 'turn.started', turnId: 't9', kind: 'event', input: 'event: #7 finished' }]);
    expect(talk(news, 601_000).join('\n')).not.toContain('running');
    expect(row(news, 601_000)).not.toContain('npm');
  });

  it('lets go of the call the model was writing once any call runs or answers, a card’s own included, or a thought opens', () => {
    const writing = go(opened(), calling(1000, { path: 'a.ts' }, 4));
    expect(go(writing, [2000, { type: 'tool.called', turnId: 't1', callId: 'q1', name: 'ask_user', input: { text: 'which?' } }]).calling).toBeNull();
    expect(go(writing, answered(2000, 'u1', 'edit', { error: 'String to replace not found in file.' })).calling).toBeNull();
    expect(go(writing, [2000, { type: 'turn.thinking', turnId: 't1', tokens: 0, ended: false }]).calling).toBeNull();
  });

  it('says waiting on you only under the call its card asks leave for', () => {
    const both = go(opened(), called(1000, 'm1', 'browser', { do: 'find posts' }), called(1001, 'm2', 'shell', { command: 'rm -rf dist' }), [1500, { type: 'tool.progress', turnId: 't1', callId: 'm1', text: 'planning the next steps' }], asked(1600, 'm2'));
    const rows = talk(both, 3000);
    expect(rows[rows.findIndex((r) => r.startsWith('⏺ Working in your browser')) + 1]).toMatch(/✳ planning the next steps/u);
    expect(rows[rows.findIndex((r) => r.startsWith('⏺ Running rm')) + 1]).toMatch(/✳ waiting on you/u);
  });

  it('brings words in once: a call keeps the words it was written under, and a thought under your line changes no word', () => {
    const ink = (s: Screen, now: number, words: string): string | undefined => statusRowOf({ screen: s, width: 80, now, turnStartedAt: 0, queue: [], welcome: [], look: LOOK, alive: true })?.cells.find((cell) => cell.text === words)?.ink;
    const ran = go(opened(), calling(1000, { path: 'notes.md' }, 2), called(3000, 'u1', 'edit', { path: 'notes.md' }));
    // Lit — the shimmer's own step, or the word whole in it — never the dim steps it comes in by.
    expect(['t4', 't3']).not.toContain(ink(ran, 3010, 'Changing notes.md…'));
    const thought = go(opened(), [1000, { type: 'turn.thinking', turnId: 't1', tokens: 0, ended: false }]);
    expect(['t4', 't3']).not.toContain(ink(thought, 1050, 'Thinking…'));
    // …where a word that did change still comes in: the call's words at its first byte.
    expect(ink(go(opened(), calling(1000, { path: 'notes.md' })), 1010, 'Changing notes.md…')).toBe('t4');
  });
});

