// The budget this file exists to keep: what one delegated task costs the conversation — and, since UITodo C,
// what shape it takes: a C2 pair or one quiet memo, never a sentence of prose.
import { describe, expect, it } from 'vitest';
import { decidedForm, formOf, riskOf } from './forms.js';
import type { Proved } from './proved.js';
import { initial, reduce, type Keyed, type Line, type Screen } from './state.js';
import { stampedSchema, type Stamped } from '../core/events.js';
import { taskFailed } from '../harness/fault.js';
import { USAGE_LIMIT } from '../providers/plan-limits.js';
import { transcriptRows } from './conversation.js';
import { textOf } from './paint/model.js';
import { titleOf } from './work-title.js';
import { NO_CHANGES } from '../core/words.js';


let seq = 0;
const ev = (o: Record<string, unknown>): Stamped => {
  seq += 1;
  return stampedSchema.parse({ seq, at: seq * 1000, ...o });
};

/** Everything the bus emits for one task that ran, was reviewed and was merged — the p-limit session, in order. */
const oneTask = (): readonly Stamped[] => [
  ev({ type: 'task.created', taskId: '1', brief: 'add a test that clearQueue leaves the already-running job alone: activeCount stays 1 and that promise still resolves' }),
  ev({ type: 'pool.state', adapter: 'raw-openai', state: 'ready', spares: 1 }),
  ev({ type: 'task.started', taskId: '1', workerId: 'w1', adapter: 'raw-openai', cwd: '/r', rulesHash: 'a', cardHash: 'b', reason: 'unused in the window', light: false }),
  ev({ type: 'task.verified', taskId: '1', passed: true, checks: [{ name: 'committed', ok: true, evidence: 'df32dc9' }, { name: 'test', ok: true, evidence: '23 tests' }] }),
  ...['a lesson', 'a decision because why', 'another because why', 'a third because why', 'a fourth because why'].map((text, i) =>
    ev({ type: 'memory.written', id: 10 + i, kind: i === 0 ? 'project' : 'decision', text, source: 'task:1', supersedes: null }),
  ),
  ev({ type: 'task.done', taskId: '1', summary: 'Added the test, verified activeCount is unaffected by clearQueue and the running promise still resolves.', confidence: 0.9, workerId: 'w1', kept: { facts: 1, decisions: 4 }, branch: 'briefy/task-1', firstDone: true, reviewOf: null }),
  ev({ type: 'review.priced', taskId: '1', reviewTaskId: '2', ms: 120_000, costUsd: 0, tokens: 305_587 }),
  ev({
    type: 'task.reviewed',
    taskId: '1',
    reviewTaskId: '2',
    adapter: 'raw-ollama',
    blockers: 0,
    fixTaskId: '',
    findings: [
      { severity: 'nit', path: 'test.js', line: 206, claim: '`await Promise.resolve()` is dead ceremony: `limit()` calls `enqueue`, which runs `resumeNext()` synchronously when under the limit, so activeCount is already 1' },
      { severity: 'nit', path: 'test.js', line: 204, claim: 'The three queued promises are created and discarded, so after clearQueue they stay forever-pending and unasserted' },
      { severity: 'nit', path: 'test.js', line: 207, claim: 'Lines 207-208 and 213 restate exactly what the existing clearQueue test already asserts' },
    ],
  }),
  ev({ type: 'task.merged', taskId: '1', branch: 'briefy/task-1' }),
];

const asides = (events: readonly Stamped[]): readonly Keyed[] => {
  const end = events.reduce<Screen>((s, e) => reduce(s, e), initial('front'));
  return end.lines.filter((l) => l.kind === 'pair' || l.kind === 'memo' || l.kind === 'note');
};

type Pair = Extract<Keyed, { kind: 'pair' }>;
const asPair = (l: Keyed | Line | null | undefined): Pair => {
  if (l?.kind !== 'pair') throw new Error(`not a pair: ${JSON.stringify(l)}`);
  return { ...l, seq: 0 };
};
const pairOf = (e: Stamped, proved: Proved = {}): Pair => asPair(formOf(e, proved));

/** A task's finished row once these events, then its `task.done`, have landed in order. */
const doneRow = (taskId: string, before: readonly Stamped[]): Pair => {
  const events = [...before, ev({ type: 'task.done', taskId, summary: 'Did it.', confidence: 1, workerId: 'w1', kept: { facts: 1, decisions: 0 }, branch: `briefy/task-${taskId}`, firstDone: false, reviewOf: null })];
  return asPair(events.reduce<Screen>((s, e) => reduce(s, e), initial('front')).lines.find((l) => l.kind === 'pair' && l.key === `done:${taskId}`));
};

describe('what a task costs the conversation', () => {
  it('is two pairs under the block — never prose, never the reviewer\'s words', () => {
    const said = asides(oneTask());
    // The finish, the review and — since task row 62 (the R20 review) — the merge you typed: three pairs of one task,
    // which the conversation draws as that task's one card (`screens/task-card.ts`).
    expect(said.map((l) => l.kind)).toEqual(['pair', 'pair', 'pair']);
    expect(asPair(said[2])).toMatchObject({ key: 'merged:1', subject: 'merged · briefy/task-1', task: '1' });
    // The estimate stays from the row that filed the review; the verdict lands under it, with the reviewer.
    expect(asPair(said[1])).toMatchObject({ subject: '#1 → #2', fact: '~2 min · ~306k', result: 'no blockers · 3 notes', right: 'raw-ollama' });
    expect(JSON.stringify(said)).not.toContain('dead ceremony');
    expect(JSON.stringify(said)).not.toContain('forever-pending');
  });

  // A finish says its line even though the room has its `⇡ ready` row. The row is the *state*; it is not the answer to
  // the line the developer typed. The line is the headline; that it verified and what was kept is the trace's. The next
  // key is not said on the row — `d diff · m merge` is the `?` overlay's.
  it('says a finish as what changed, with no key strip, what it verified and kept in the trace', () => {
    const done = pairOf(ev({ type: 'task.done', taskId: '5', summary: 'Did it.', confidence: 1, workerId: 'w5', kept: { facts: 1, decisions: 2 }, branch: 'briefy/task-5', firstDone: false, reviewOf: null }), { 5: null });
    expect(done).toMatchObject({ ink: 'accent', verb: '#5', subject: 'Did it.', fact: '', result: '', right: '', why: 'verified · kept 1 fact, 2 decisions' });
    const bare = pairOf(ev({ type: 'task.done', taskId: '6', summary: 'Did it.', confidence: 1, workerId: 'w6', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-6', firstDone: false, reviewOf: null }), { 6: null });
    expect(bare).toMatchObject({ result: '', why: 'verified' });
    // The repo's first finish teaches where the work waits; the ones after it do not repeat the lesson.
    const first = pairOf(ev({ type: 'task.done', taskId: '7', summary: 'Did it.', confidence: 1, workerId: 'w7', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-7', firstDone: true, reviewOf: null }));
    expect(first.fact).toBe('briefy/task-7');
  });

  // The done line is the report's headline and what needs you — never the worker's story. The questions are not joined
  // with ` · ` and cut at 72, or every one after the first would be lost.
  it('says a finish as its headline and, where it asks, its open questions as a note: one whole line each', () => {
    const finish = (summary: string, needs?: readonly string[], leftOpen?: readonly string[]): ReturnType<typeof pairOf> =>
      pairOf(ev({ type: 'task.done', taskId: '8', summary, confidence: 1, workerId: 'w8', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-8', firstDone: false, reviewOf: null, ...(needs === undefined ? {} : { needs }), ...(leftOpen === undefined ? {} : { leftOpen }) }));
    const story = finish('Added the retry in 3f9a2c1d. I started by reading the route, then wrote the test.');
    expect(story.subject).toBe('Added the retry.');
    expect(story.result).toBe('');
    expect(finish('Retry an upload', ['Retry a cancelled upload?'])).toMatchObject({ subject: 'Retry an upload', result: 'open questions\n• Retry a cancelled upload?', right: '' });
    const long = 'Should a cancelled upload be retried on the next launch, or dropped with a note in the log for the user?';
    expect(finish('Retry an upload', ['Retry a cancelled upload?', long]).result.split('\n')).toEqual(['open questions', '• Retry a cancelled upload?', `• ${long}`]);
    expect(finish('Retry an upload', []).result).toBe('');
    expect(finish('Retry an upload', ['Keep it?'], ['Assumed port 3000.']).result).toBe('open questions\n• Keep it?\n• Assumed port 3000.');
  });

  // A task no check ran must not read `verified` on its row, the word a gate earns. The line says neither; the trace
  // says which, and never `verified` where no check ran.
  it('says ungated in the trace, never verified, for a finish no check ran, and neither on the line', () => {
    const finish = (taskId: string, ungated: Record<string, unknown>): Pair =>
      doneRow(taskId, [ev({ type: 'task.verified', taskId, passed: true, ...ungated, checks: [{ name: 'checks', ok: true, evidence: 'ungated — no checks ran · .briefy.json declares no checks' }] })]);
    expect(finish('31', { ungated: true })).toMatchObject({ result: '', why: 'ungated — no checks ran · kept 1 fact' });
    expect(finish('32', {})).toMatchObject({ result: '', why: 'verified · kept 1 fact' });
    // An investigation's verdict passes with no check in it: none runs on work of that kind.
    expect(doneRow('33', [ev({ type: 'task.verified', taskId: '33', passed: true, checks: [] })])).toMatchObject({ result: '', why: 'not checked — no checks run on work of this kind · kept 1 fact' });
  });

  it('says the three decisions Briefy makes for you, one line each, the detail in the trace', () => {
    // The answerer: a worker's open question closed from memory rather than by waking the developer.
    const answered = pairOf(ev({ type: 'task.answered', taskId: '12', question: 'which package manager?', answer: 'npm — package-lock.json is committed', from: 'memory' }));
    expect(answered).toMatchObject({ verb: '#12', result: '', why: 'npm — package-lock.json is committed' });
    expect(answered.subject).toContain('answered from memory');
    expect(formOf(ev({ type: 'task.answered', taskId: '12', question: 'q', answer: 'a', from: 'user' }))).toBeNull();
    // A worker changed for a reason you would act on is still said: the verifier refused a lighter one, or one may still be running.
    const relit = pairOf(ev({ type: 'task.alert', taskId: '9', kind: 'rotate', detail: "raw-ollama → codex · the verifier would not take a lighter worker's report" }));
    expect(relit).toMatchObject({ ink: 'accent', verb: '#9', subject: 'raw-ollama → codex' });
    const loose = pairOf(ev({ type: 'task.alert', taskId: '9', kind: 'rotate', detail: 'codex-3 did not close · rotated off its task, it may still be running', why: 'EPERM' }));
    expect(loose).toMatchObject({ ink: 'accent', verb: '#9', subject: 'codex-3 did not close', why: 'EPERM' });
    // A card a grant answered, so no card was ever raised: one line, and the target is the trace's.
    const granted = pairOf(ev({ type: 'task.alert', taskId: '3', kind: 'granted', detail: 'allowed without asking — an "always" you gave covers run: npm test', why: 'npm test' }));
    expect(granted).toMatchObject({ ink: 'accent', verb: '#3', result: '', why: 'npm test' });
    expect(granted.subject).toContain('an "always" you gave');
    // A host reached on an egress grant is that same line; one on Briefy's list, which nearly every task reaches, is the trace's alone.
    const site = pairOf(ev({ type: 'task.alert', taskId: '3', kind: 'granted', detail: 'reached example.com:443 without asking — an "always for this repo" you gave covers it', why: 'cdn.example.com:443' }));
    expect(site).toMatchObject({ ink: 'accent', verb: '#3', why: 'cdn.example.com:443' });
    expect(formOf(ev({ type: 'task.alert', taskId: '3', kind: 'reached', detail: "reached npmjs.org:443 without asking — on Briefy's list of hosts", why: 'registry.npmjs.org:443' }))).toBeNull();
  });

  it('keeps a memory I caused and drops one a worker, the scan or the workflows caused — a reconfirmation the same way', () => {
    const mine = ev({ type: 'memory.written', id: 1, kind: 'rule', text: 'never use --no-verify', source: 'turn:t1', supersedes: null });
    const scanned = ev({ type: 'memory.written', id: 2, kind: 'project', text: 'repo: pl', source: 'scan', supersedes: null });
    const learned = ev({ type: 'memory.written', id: 3, kind: 'workflow', text: 'workflow “log in” — browser, learned on 2 sites (a, b): []', source: 'workflows', supersedes: null });
    expect(formOf(mine)).toEqual({ kind: 'memo', text: 'kept m1: never use --no-verify' });
    expect(formOf(scanned)).toBeNull();
    expect(formOf(learned)).toBeNull();
    expect(formOf(ev({ type: 'memory.duplicate', id: 1, text: 'never use --no-verify', source: 'turn:t2' }))).toEqual({ kind: 'memo', text: 'already known: never use --no-verify' });
    expect(formOf(ev({ type: 'memory.duplicate', id: 3, text: 'workflow “log in” — browser, learned on 2 sites (a, b): []', source: 'workflows' }))).toBeNull();
    // `/import`'s own answer lists every line it kept and knew (row 52): a memo each would say it all twice.
    expect(formOf(ev({ type: 'memory.written', id: 4, kind: 'feedback', text: 'answers stay short', source: 'import:~/r/AGENTS.md', supersedes: null }))).toBeNull();
    expect(formOf(ev({ type: 'memory.duplicate', id: 4, text: 'answers stay short', source: 'import:~/.codex/AGENTS.md' }))).toBeNull();
  });

  // Row 52: a fact a task found wrong is said whoever's it is — a worker's lapses by itself, mine waits on me.
  it('says a disputed fact, and names /forget only for one that stands', () => {
    expect(formOf(ev({ type: 'memory.disputed', id: 4, text: 'the API speaks JSON', why: 'it speaks msgpack now', source: 'task:7', until: null }))).toEqual({ kind: 'memo', text: 'disputed: the API speaks JSON — it speaks msgpack now · /forget m4 if so' });
    expect(formOf(ev({ type: 'memory.disputed', id: 5, text: 'vite builds as is', why: 'it needs esbuild approved', source: 'task:7', until: 1 }))).toEqual({ kind: 'memo', text: 'disputed: vite builds as is — it needs esbuild approved · it lapses unless a task relies on it' });
  });

  it('says nothing for a note that aged out, and `forgot:` for one I forgot', () => {
    expect(formOf(ev({ type: 'memory.expired', id: 4, text: 'the login form lives in src/auth' }))).toBeNull();
    expect(formOf(ev({ type: 'memory.forgotten', id: 1, kind: 'rule', text: 'never use --no-verify' }))).toEqual({ kind: 'memo', text: 'forgot: never use --no-verify' });
  });

  // Task row 97: a rule the settings dialog keeps or sets back shows where it stands there — no line in the chat, as a
  // theme picked there leaves none.
  it('says nothing for a rule the settings dialog keeps or forgets', () => {
    expect(formOf(ev({ type: 'memory.written', id: 6, kind: 'rule', text: 'allow co-author lines', source: 'settings', supersedes: null }))).toBeNull();
    expect(formOf(ev({ type: 'memory.forgotten', id: 6, kind: 'rule', text: 'always rebase merges', quiet: true }))).toBeNull();
  });

  it('lets a review speak through its verdict, not through its own done line', () => {
    const own = ev({ type: 'task.done', taskId: '2', summary: 'The added test is correct.', confidence: 0.8, workerId: 'w2', kept: { facts: 2, decisions: 0 }, reviewOf: '1' });
    expect(formOf(own)).toBeNull();
  });

  it('leads with what blocks, and never claims a fix is coming when the round is spent', () => {
    const blocked = pairOf(ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '2', adapter: 'raw-ollama', blockers: 2, blocking: 2, fixTaskId: '7', findings: [] }));
    expect(blocked.result).toBe('2 must-fix → #7 takes them');
    const spent = pairOf(ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '2', adapter: 'raw-ollama', blockers: 2, blocking: 2, fixTaskId: '', findings: [] }));
    expect(spent.result).toBe('2 must-fix → yours to fix · the round is spent');
    // The sixth walk, 2026-11-29: an empty fix id is normal where the writer's own session takes them (decision 22).
    expect(pairOf(ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '2', adapter: 'raw-ollama', blockers: 2, blocking: 2, fixTaskId: '', inSession: true, findings: [] })).result).toBe('2 must-fix');
  });

  // T57: this row read `blockers`, which counted `severity === 'blocker'` alone, so a review that found four
  // `must-fix` drew as `no blockers · 4 notes` — the four were counted as notes.
  it('says a must-fix on the row, and never counts one as a note', () => {
    const found = [0, 1, 2, 3].map((n) => ({ severity: 'must-fix', path: 'src/slug.js', line: n, claim: 'against the spec' }));
    const four = pairOf(ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'raw-ollama', blockers: 4, blocking: 4, fixTaskId: '', findings: found }));
    expect(four.result).toBe('4 must-fix → yours to fix · the round is spent');
  });

  it('leads the verdict with a change of behaviour nobody asked for, before the good news', () => {
    const money = { severity: 'nit', path: 'ledger/billing/money.py', line: 8, claim: 'out of scope', unasked: 'changes-behaviour' as const, effect: 'round_money(2.675) was 2.67, is 2.68' };
    const row = pairOf(ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'raw-ollama', blockers: 0, blocking: 0, fixTaskId: '', findings: [money, { severity: 'nit', path: 'b.py', line: 1, claim: 'spaces' }] }));
    expect(row.result).toBe('changes behaviour nobody asked for: ledger/billing/money.py:8 — round_money(2.675) was 2.67, is 2.68 · no blockers · 1 note');
    // …and apart, so a card short of rows folds the rest of the verdict before this warning.
    expect(row.unasked).toEqual({ said: 'changes behaviour nobody asked for: ledger/billing/money.py:8 — round_money(2.675) was 2.67, is 2.68', rest: 'no blockers · 1 note' });
  });

  // A verdict stored before T57 carries `blockers` and no `blocking`: it still reads as what it meant.
  it('reads an old verdict by the only count it has', () => {
    const old = pairOf(ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '2', adapter: 'raw-ollama', blockers: 3, fixTaskId: '9', findings: [] }));
    expect(old.result).toBe('3 must-fix → #9 takes them');
  });

  // Fix 4: a one-call review has no task of its own — its row is keyed by the task it read, says what it is, and
  // its verdict lands on that same row rather than beside it.
  it('draws a one-call review as one row: `#1 · one call`, then the verdict on the same key', () => {
    const head = pairOf(ev({ type: 'review.priced', taskId: '1', reviewTaskId: '', ms: 0, costUsd: 0, tokens: 0 }));
    expect([head.key, head.subject, head.fact, head.live]).toEqual(['review-of:1', '#1 · one call', 'reading the diff', undefined]);
    const verdict = pairOf(ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'plan-session:model-b', blockers: 0, fixTaskId: '', findings: [{ severity: 'nit', path: 'README.md', line: 2, claim: 'a full stop' }] }));
    expect([verdict.key, verdict.subject, verdict.result, verdict.right]).toEqual(['review-of:1', '#1 · one call', 'no blockers · 1 note', 'plan-session:model-b']);
  });

  it('leaves the verifier to the row, passed or refused', () => {
    expect(formOf(ev({ type: 'task.verified', taskId: '1', passed: true, checks: [{ name: 'committed', ok: true, evidence: 'abc' }] }))).toBeNull();
    expect(formOf(ev({ type: 'task.verified', taskId: '1', passed: false, checks: [{ name: 'committed', ok: false, evidence: 'nothing on the branch' }] }))).toBeNull();
  });

  it('draws a failure as the red state row whose why is its card’s words, whole', () => {
    const message = `verifier: ${'a'.repeat(200)}`;
    const failed = pairOf(ev({ type: 'task.failed', taskId: '2', message }));
    // The why is the task's failure in the one set of words the corner and the composer's fix read (design #286, slice 3);
    // its result is what failed and the chat's card says the step out of it, so the row carries no keys of its own.
    expect(failed).toMatchObject({ ink: 'fail', verb: '#2', subject: 'failed', result: 'The work didn’t pass its checks', right: '', why: taskFailed('2', message) });
    // Never cut to a row: the chat draws it whole, on its card (`fault-card.ts`), and folds what runs past its rows.
    const untaught = pairOf(ev({ type: 'task.failed', taskId: '3', message: 'x'.repeat(200) }));
    expect(untaught.result).toBe('X'.concat('x'.repeat(199)));
    expect(untaught.why).toBe(taskFailed('3', 'x'.repeat(200)));
  });

  it('draws a kill you made as stopped, never the red failure — and says how (T66 row 2)', () => {
    expect(pairOf(ev({ type: 'task.failed', taskId: '6', message: 'killed by you: stopped with /kill' }))).toMatchObject({ verb: '#6', subject: 'stopped', result: 'by you with /kill' });
    expect(pairOf(ev({ type: 'task.failed', taskId: '6', message: 'killed by you while paused' }))).toMatchObject({ subject: 'stopped', result: 'by you while paused' });
    // A reason that is no way of stopping is set off from it, as the chat's news says it too (`front-wake.ts`).
    expect(pairOf(ev({ type: 'task.failed', taskId: '6', message: 'killed by you: removed from the crew' }))).toMatchObject({ result: 'by you — removed from the crew' });
    expect(pairOf(ev({ type: 'task.failed', taskId: '6', message: 'killed by you: stopped from the board' })).ink).not.toBe('fail');
    expect(formOf(ev({ type: 'task.failed', taskId: '6', message: 'stopped by Briefy: its early review no longer wanted' }))).toBeNull();
    expect(pairOf(ev({ type: 'task.failed', taskId: '6', message: NO_CHANGES }))).toMatchObject({ subject: 'stopped', result: 'by Briefy — there was no change to review' });
  });

  // Task row 62 (the R20 review): a typed merge was drawn nowhere — its command answered in the corner, which expires,
  // and the card went on offering `m merge` over merged work. It is a fact on the card now, told apart from one taken.
  it('draws a merge you asked for as yours and one made for you as taken (R29)', () => {
    expect(pairOf(ev({ type: 'task.merged', taskId: '4', branch: 'briefy/task-4', files: ['src/a.ts'], auto: false }))).toMatchObject({ subject: 'merged · briefy/task-4', result: 'src/a.ts' });
    const taken = pairOf(ev({ type: 'task.merged', taskId: '5', branch: 'briefy/task-5', files: ['src/utils/greatest.js', 'src/utils/greatest.test.js'], auto: true }), { 5: null });
    expect(taken).toMatchObject({ subject: 'taken for you · briefy/task-5', result: 'verified · reviewed clean · src/utils/greatest.js, src/utils/greatest.test.js' });
    // Must-fix left after the fix round merge on full-auto as a note, said on the merge, never "reviewed clean".
    expect(pairOf(ev({ type: 'task.merged', taskId: '6', branch: 'b', files: [], auto: true, note: '1 must-fix stand unfixed' }), { 6: null })).toMatchObject({ result: 'verified · note: 1 must-fix stand unfixed' });
  });

  it('says verified on a merge taken for you only where a project check ran and passed', () => {
    const verdict = (over: Record<string, unknown>): Stamped => ev({ type: 'task.verified', taskId: '8', passed: true, checks: [{ name: 'test', ok: true, evidence: '3 passed' }], ...over });
    const done = (disposition?: string): Stamped => ev({ type: 'task.done', taskId: '8', summary: 'Did it.', confidence: 1, workerId: 'w8', kept: { facts: 0, decisions: 0 }, branch: 'feat/x', firstDone: false, reviewOf: null, ...(disposition === undefined ? {} : { completion: { receipt: 'r', head: 'a'.repeat(40), tree: 'b'.repeat(40), disposition } }) });
    const card = (...before: readonly Stamped[]): string => {
      const events = [...before, ev({ type: 'task.merged', taskId: '8', branch: 'feat/x', files: ['a.js'], auto: true })];
      return asPair(events.reduce<Screen>((s, e) => reduce(s, e), initial('front')).lines.find((l) => l.kind === 'pair' && l.key === 'merged:8')).result;
    };
    const own = { ungated: true, checks: [{ name: 'checks', ok: true, evidence: 'ungated — none of the project’s checks ran · .briefy.json: test' }] };
    const nothing = { ungated: true, checks: [{ name: 'checks', ok: true, evidence: 'ungated — no checks ran' }] };
    expect(card(verdict({}), done())).toBe('verified · reviewed clean · a.js');
    expect(card(verdict(nothing), done())).toBe('checks not run · reviewed clean · a.js');
    expect(card(verdict({ checks: [] }), done())).toBe('not checked · reviewed clean · a.js');
    expect(card(verdict(own), done())).toBe('the project’s checks not run · reviewed clean · a.js');
    expect(card(verdict({ passed: false, checks: [{ name: 'test', ok: false, evidence: '1 failed' }] }), done())).toBe('accepted over red checks: test · reviewed clean · a.js');
    // A chat that opened after the verdict reads the finish's own record, and claims nothing where that is missing too.
    expect(card(done('ungated'))).toBe('checks not run · reviewed clean · a.js');
    expect(card(done('passing'))).toBe('verified · reviewed clean · a.js');
    expect(card(done('accepted'))).toBe('its checks did not pass · reviewed clean · a.js');
    expect(card(done())).toBe('reviewed clean · a.js');
    // The newest verdict is the one that stands.
    expect(card(verdict(nothing), done(), verdict({}), done())).toBe('verified · reviewed clean · a.js');
  });

  it('draws a no-start as `⏺ #N codex → other` / `⎿ couldn\'t start`, the vendor\'s text kept for the transcript only', () => {
    const rotated = pairOf(ev({ type: 'task.alert', taskId: '26', kind: 'no-start', detail: "codex → raw-ollama · couldn't start", why: 'spawn ENOENT: exit 127' }));
    expect(rotated).toMatchObject({ ink: 'fail', verb: '#26', subject: 'codex → raw-ollama', result: "couldn't start", why: 'spawn ENOENT: exit 127' });
    // An alert that merely *is* belongs to its row: a task parked on purpose says `no-start` too but carries
    // no vendor text (R20 review: it drew as a failure).
    // `no-take` is said here now (2026-09-22 drive, row 5): it is where the work stands when nothing more will
    // happen to it, and the row alone was the one surface it reached.
    expect(pairOf(ev({ type: 'task.alert', taskId: '26', kind: 'no-take', detail: 'handed back — nothing more will happen to this on its own · /report 6 has them' }))).toMatchObject({ ink: 'accent', verb: '#26', subject: 'handed back — nothing more will happen to this on its own', result: '/report 6 has them' });
    expect(pairOf(ev({ type: 'task.alert', taskId: '6', kind: 'no-take', detail: 'handed back — nothing more will happen to this on its own · 2 must-fix were found and the fix round is spent · /report 6 has them · /merge 6 lands the work' }))).toMatchObject({ ink: 'accent', verb: '#6', subject: 'handed back — nothing more will happen to this on its own', result: '2 must-fix were found and the fix round is spent · /report 6 has them · /merge 6 lands the work' });
    expect(formOf(ev({ type: 'task.alert', taskId: '4', kind: 'no-start', detail: 'plan profile: q1 · q2 — answer the card to start' }))).toBeNull();
    expect(formOf(ev({ type: 'task.alert', taskId: '', kind: 'no-start', detail: 'BRIEFY_JAIL=off: workers run unconfined on this daemon' }))).not.toBeNull();
  });

  it('says what the supervisor did to a task, in accent, because the task is still running', () => {
    // It rotates the worker and leaves the task going, so no `task.failed` ever carries the reason and the row's
    // `lastAction` is overwritten by the worker's next tool call. The worker's words never rotate it: a stored alert
    // that says so draws nothing.
    expect(formOf(ev({ type: 'task.alert', taskId: '9', kind: 'trajectory', detail: '2 sycophancy tells: the session is agreeing, not thinking' }))).toBeNull();
    const moved = pairOf(ev({ type: 'task.alert', taskId: '9', kind: 'model-mismatch', detail: 'served m-two, task started on m-one' }));
    expect(moved).toMatchObject({ ink: 'accent', verb: '#9' });
    expect(moved.subject).toContain('task started on');
  });

  it('draws what briefy read the checks contract as — a task no check gates — in accent, not red', () => {
    const declared = pairOf(ev({ type: 'task.alert', taskId: '32', kind: 'declared', detail: 'ungated · no checks — nothing here to run, so commit and summary are the gate' }));
    expect(declared).toMatchObject({ ink: 'accent', verb: '#32', subject: 'ungated', result: 'no checks — nothing here to run, so commit and summary are the gate' });
  });

  // The review of slice 5: dropping the 72-column clip dropped its flattening too, so a worker's multi-line summary
  // reached the row as a raw `\n` inside a cell. Every drawn word is on one line, whole and uncut; `why` keeps its lines.
  it('lays a multi-line summary, reason or command on one line, every word kept and none cut at a count', () => {
    const long = `${'a sentence the worker wrote over many lines '.repeat(3)}\nand its end`;
    const said = [
      pairOf(ev({ type: 'task.done', taskId: '8', summary: `Added the test.\n\n- ${long}`, confidence: 1, workerId: 'w8', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-8', firstDone: false, reviewOf: null })),
      pairOf(ev({ type: 'task.alert', taskId: '9', kind: 'model-mismatch', detail: `served another model:\nmoved · ${long}` })),
      pairOf(ev({ type: 'task.answered', taskId: '9', from: 'memory', question: 'which\nport?', answer: 'the one in\n.env' })),
      pairOf(ev({ type: 'goal.waiting', goalId: 'g1', taskId: '9', reason: `it asked:\n${long}`, words: '' })),
      asPair(decidedForm({ questionId: 'q2', text: 'w1', options: [], taskId: '3', detail: { who: 'w1', run: "run: cat <<'EOF'\nhello\nEOF", reach: 'worktree', reversible: false } }, 'deny')),
    ];
    for (const p of said) for (const field of [p.subject, p.fact, p.result, p.right]) expect(field).not.toMatch(/\n|\s{2}/u);
    // A finish's line is its headline: the rest of its summary is the report's, never the line's.
    expect(said[0]?.subject).toBe('Added the test.');
    expect(said[1]?.result).toContain('and its end');
    expect(said[2]).toMatchObject({ subject: 'answered from memory · which port?', fact: 'the one in .env', why: 'the one in\n.env' });
    expect(said[4]?.subject).toBe("denied · cat <<'EOF' hello EOF");
  });

  it('draws a refusal nobody was asked about, and nothing for an allowance the dial promised', () => {
    const card = { questionId: 'q1', text: 'w1: run: rm -rf dist', options: [], taskId: '3', detail: { who: 'w1', run: 'run: rm -rf dist', reach: 'worktree', reversible: false } };
    const denied = asPair(decidedForm(card, 'deny'));
    expect(denied.subject).toBe('denied · rm -rf dist');
    expect(denied.result).toContain('/why');
    expect(asPair(decidedForm(card, 'unanswered'))).toMatchObject({ subject: 'not run · rm -rf dist', result: 'nobody answered' });
    expect(decidedForm(card, 'allow')).toBeNull();
  });
});

// S206: the room said the plan's limit; it says the plan is back, and nothing for its limit heard again.
describe('a plan held for its usage limit', () => {
  const word = (status: string): Stamped => ev({ type: 'worker.quota', adapter: 'codex', status, utilization: null, resetsAt: null, window: USAGE_LIMIT });
  it('is said back in the room when it answers again', () => {
    const back = formOf(word('allowed'));
    expect(back?.kind === 'pair' ? back.subject : back).toContain('answers again');
    expect(formOf(word('rejected'))).toBeNull();
  });
});

/** The chat's rows once `events` have landed, each id drawn as `titles` names it. */
const drawn = (events: readonly Stamped[], titles: Readonly<Record<string, string>>): readonly string[] =>
  transcriptRows(events.reduce<Screen>((s, e) => reduce(s, e), initial('front')), 100, [], { look: { depth: 'truecolor', theme: 'clay' }, titled: (id) => titles[id] ?? '' }).map(textOf);

/** Each task's title as the client makes it of its ask (`work-title.ts titleOf`): a label, its cut marked. */
const labels = (briefs: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(briefs).map(([id, brief]) => [id, titleOf(id, { goals: {}, tasks: { [id]: { brief, name: '', reviewOf: null, goal: '', mode: 'implement' } } })]));
/** An ask longer than a label. */
const SEARCH = 'Add a search command that finds links whose title or URL contains all the given words, ignoring case.';

// The fifth walk, 2026-11-29: the approved line said two steps on one row as one sentence — "⎿ Add a search command
// that finds links whose title Add an export command that writes all links as JSON or CSV". The sixth: on rows of their
// own, a step cut short still read whole, with no `…`.
describe('a plan approved', () => {
  it('says each of its steps on a row of its own, by its title, a cut one marked', () => {
    const titles = { g1: 'add a search command and an export command', ...labels({ '7': SEARCH, '8': 'Add an export command that writes all links as JSON or CSV' }) };
    expect(drawn([ev({ type: 'goal.approved', goalId: 'g1', taskIds: ['7', '8'] })], titles)).toEqual([
      '⏺ add a search command and an export command: approved',
      '  ⎿  Add a search command that finds links whose title or URL contains all…',
      '     Add an export command that writes all links as JSON or CSV',
    ]);
  });
});

// The sixth walk, 2026-11-29: a done card's head read "Add a `search` command that finds links whose title add search
// command: case-insensitive match…" — a cut title and the headline after it, as one sentence.
describe('a cut title before other words', () => {
  it('ends in its mark on a finished task’s head, so the headline after it is not read as its end', () => {
    const rows = drawn([ev({ type: 'task.done', taskId: '7', summary: 'add search command: case-insensitive match.', confidence: 1, workerId: 'w7', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-7', firstDone: false, reviewOf: null })], labels({ '7': SEARCH }));
    // The whole card, inside its frame: said once, on the two rows a pane of 100 columns takes.
    expect(rows.slice(1, -1).map((r) => r.replaceAll('│', '').trim())).toEqual(['⏺ Add a search command that finds links whose title or URL contains all…: add search command:', 'case-insensitive match.']);
  });
});

// The fifth walk, 2026-11-29: a `/tell` to a paused task left no line in the chat, only the corner's word, though it was
// on record. Your words to a task are read back; Briefy's own, and the words a resume carries, are not. The review of that
// fix: the receipt folded into the paused task's card, drawn where the task first appeared, out of view.
describe('words you told a task', () => {
  // The sixth walk: its head read "Add an `edit` command that changes a stored link's title keeps your message".
  it('are kept at the foot of the chat, as you said them, not in the task card that has scrolled away', () => {
    const brief = "Add a --json flag to the list command so that it prints every stored link as JSON, and works with --tag.";
    const told = (o: Record<string, unknown>): Stamped => ev({ type: 'task.told', taskId: '17', text: 'a test that list --json prints [] with no links', ...o });
    const rows = drawn([
      ev({ type: 'task.created', taskId: '17', brief, compiled: { task: brief, constraints: [], doneWhen: [], mode: 'code' } }),
      ev({ type: 'task.started', taskId: '17', workerId: 'w17', adapter: 'raw-ollama', cwd: '/w', rulesHash: 'r', cardHash: 'c', reason: 'first', light: false }),
      ev({ type: 'task.paused', taskId: '17', why: 'by you', lift: '/resume 17' }),
      told({}), told({ by: 'briefy', text: 'Fix what the review found' }), told({ atResume: true, text: 'carry on' }),
    ], labels({ '17': brief }));
    expect(rows.slice(-2)).toEqual(['⏺ Add a --json flag to the list command so that it prints every stored…: keeps your message', '  ⎿  a test that list --json prints [] with no links']);
    expect(rows.filter((r) => r.includes('keeps your message'))).toHaveLength(1);
    expect(rows.filter((r) => r.includes('paused'))).not.toHaveLength(0);
  });
});

describe('a store that stopped taking writes', () => {
  it('is drawn as a failure while it lasts, and as news when it is over', () => {
    const detail = '/h/briefy.sqlite stopped taking writes';
    expect(pairOf(ev({ type: 'store.degraded', detail }))).toMatchObject({ ink: 'fail', subject: 'the store stopped taking writes', result: detail });
    const over = pairOf(ev({ type: 'store.degraded', detail: 'takes writes again', over: true }));
    expect(over).toMatchObject({ subject: 'the store takes writes again', result: 'takes writes again' });
    expect(over.ink).not.toBe('fail');
  });
});

describe('a reminder the chat had set', () => {
  it('says what became of it in one row of its own', () => {
    expect(pairOf(ev({ type: 'chat.timer', said: 'missed', prompt: 'check the deploy', when: '1 Jan 15:00' })).subject).toBe('the reminder “check the deploy” was due at 1 Jan 15:00 while the chat was closed');
    expect(pairOf(ev({ type: 'chat.timer', said: 'unset', prompt: 'check the deploy', when: '1 Jan 17:00' })).subject).toBe('the reminder “check the deploy” (1 Jan 17:00) is no longer set in this chat');
    expect(pairOf(ev({ type: 'chat.timer', said: 'left', prompt: 'stand-up', when: '0 9 * * 1-5', why: 'a new conversation' })).subject).toBe('the reminder “stand-up” (0 9 * * 1-5) will not run while the chat that set it is closed: a new conversation');
  });
});

describe('repositories a line made below the project', () => {
  it('says where they went, and in the fail ink where one is still there, whatever the chat passed on', () => {
    const said = 'Briefy moved aside the git repositories this line made below the project’s root, never deleting them, to /h/set-aside/p: sub/.git.';
    const went = pairOf(ev({ type: 'chat.repos', turnId: 't1', command: 'git init -q sub', folder: '/h/set-aside/p', moved: 1, left: 0, said }));
    expect(went).toMatchObject({ verb: 'briefy', subject: 'moved aside the repositories a line made below the project', result: said });
    expect(went.ink).not.toBe('fail');
    expect(pairOf(ev({ type: 'chat.repos', turnId: 't1', command: 'x', folder: '', moved: 0, left: 1, said: 'Still below the project’s root, not moved: sub/.git (why).' }))).toMatchObject({ ink: 'fail', subject: 'a repository below the project was not moved aside' });
  });
});

// A look that still asks does so for what it reads, and a read is never undone — "can be undone" would tell the user a
// yes is safe to take back.
describe('what a card says its run can change', () => {
  it('says a read changes nothing but is seen, an edit in the worktree can change files there, and a reach past it is irreversible', () => {
    expect([
      riskOf('shell reading OUTSIDE the worktree', { reversible: true }),
      riskOf('one file in the worktree', { reversible: true }),
      riskOf('shell in the worktree', { reversible: false }),
      riskOf('shell reaching OUTSIDE the worktree', { reversible: false }),
    ]).toEqual(['only reads: changes nothing, but what it reads is seen', 'can be undone', 'can change files in the worktree', 'irreversible']);
  });
});
