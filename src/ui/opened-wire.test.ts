// The wire behind the three surfaces (pass 4 §2): what a real answer becomes, and what a missing or malformed
// one becomes — a surface with a sentence on it, never a crash and never a guess (R25).
import { describe, expect, it } from 'vitest';
import { usageLines } from '../harness/spend-usage.js';
import { openedView } from './opened-wire.js';
import { KEY } from './keys.js';
import { err, ok } from '../core/result.js';
import type { Client } from './client.js';
import { reportScreen } from './screens/report.js';
import { textOf } from './paint/model.js';

const ROW = { id: '1', at: 1, updatedAt: 2, brief: 'add a retry', mode: 'implement', state: 'done', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: 'Added the retry.', worktree: '/w/task-1', branch: 'briefy/task-1', goalId: null, dependsOn: null, base: null, reviewOf: null };
const REPORT = { kind: 'report', summary: 'Added the retry.', changes: [{ path: 'src/a.ts', kind: 'modified', note: '' }], decisions: ['because'], lessons: [], done_when: [], findings: [] };

/** A daemon that answers exactly the methods named, and says so for the rest — which is what a daemon that has
 *  not been taught one of these reads like from here. */
const answering = (table: Readonly<Record<string, unknown>>): Pick<Client, 'call'> => ({
  call: (method: string) => Promise.resolve(method in table ? ok(table[method]) : err(`unknown method: ${method}`)),
});

/** A daemon whose `task.events` answers from `events` by the types asked, and whose other methods are `table`'s. */
const tracing = (events: Readonly<Record<string, readonly unknown[]>>, table: Readonly<Record<string, unknown>>): Pick<Client, 'call'> => ({ call: (method, params) => {
  const asked: unknown = typeof params === 'object' && params !== null && 'types' in params ? params.types : [];
  const types = Array.isArray(asked) ? asked.filter((type): type is string => typeof type === 'string') : [];
  if (method === 'task.events') return Promise.resolve(ok(types.flatMap((type) => events[type] ?? [])));
  return Promise.resolve(method in table ? ok(table[method]) : err(`unknown method: ${method}`));
} });

const at = (): { readonly now: number } => ({ now: 0 });
/** Task 1's report as its screen draws it at 100 columns, read through `client`: one string a row. */
const reportRows = async (client: Pick<Client, 'call'>): Promise<readonly string[]> => {
  const view = await openedView(client, { kind: 'report', arg: '1', at: 0 }, at);
  if (view?.kind !== 'report') throw new Error('report did not open');
  return reportScreen(view.report, 100).rows.map(textOf);
};

describe('the report', () => {
  it('shows all three execution lists from the newest verification', async () => {
    const execution = { ran: ['src/a.test.ts'], setupFailed: ['src/setup.test.ts'], leftOut: ['src/left.test.ts'] };
    const event = { type: 'task.verified', taskId: '1', passed: false, checks: [{ name: 'test', ok: false, rule: '', evidence: 'setup red', execution }], seq: 2, at: 2, repo: '' };
    const screen = (await reportRows(answering({
      'board.list': [ROW], 'board.report': JSON.stringify(REPORT),
      'task.events': [event, { ...event, seq: 1, checks: [] }],
    }))).join('\n');
    expect(screen).toContain('tests run: src/a.test.ts');
    expect(screen).toContain('setup failed: src/setup.test.ts');
    expect(screen).toContain('left out: src/left.test.ts');
  });
  // Walk 2, 2026-11-28: a clean task's `/report` showed its usage and Changed alone, while the board said `checks ✓ test 5
  // passed · ✓ 6 more in Checks` and its review `no must-fix · 1 note`. Both are said, off the verifier's and the
  // reviewer's own events — and the worker's own claim of a check (its done-when) is not what fills them.
  it('says the checks the verifier ran and the reviewer’s verdict, from their own records', async () => {
    const pass = (name: string): { readonly name: string; readonly ok: true; readonly rule: string; readonly evidence: string } => ({ name, ok: true, rule: '', evidence: 'fine' });
    const verified = { type: 'task.verified', taskId: '1', passed: true, checks: [{ ...pass('test'), evidence: 'ℹ tests 5\nℹ pass 5\nℹ fail 0' }, ...['brief', 'committed', 'summary', 'constraints', 'suite held'].map(pass)], seq: 3, at: 3, repo: '' };
    const reviewed = { type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'w:x-opus-5', blockers: 0, blocking: 0, fixTaskId: '', findings: [{ path: 'package.json', line: 10, severity: 'nit', claim: 'the test script names no pattern' }], seq: 4, at: 4, repo: '' };
    const client = tracing({ 'task.verified': [verified], 'task.reviewed': [reviewed] }, { 'board.list': [ROW], 'board.report': JSON.stringify(REPORT), 'task.findings': reviewed.findings });
    const screen = await reportRows(client);
    expect(screen.map((l) => l.trim())).toEqual(expect.arrayContaining(['✓ test 5 passed · ✓ 5 more in Checks', '✓ no blockers · 1 note — read by x-opus-5']));
    expect(screen.some((l) => l.includes('Checks') && l.includes('─'))).toBe(true);
    expect(screen.some((l) => l.includes('Review') && l.includes('─'))).toBe(true);
    expect(screen.join('\n')).toContain('the test script names no pattern');
    // A merge its checks held back is the newer result: said first, and the merge offered is one more try.
    const red = { type: 'merge.red', taskId: '1', into: 'main', checks: ['test'], seq: 5, at: 5, repo: '' };
    const held = (await reportRows(tracing({ 'task.verified': [verified], 'merge.red': [red] }, { 'board.list': [ROW], 'board.report': JSON.stringify(REPORT) }))).map((l) => l.trim());
    const at = held.indexOf('✗ test red on the merge into main');
    expect(held.slice(at, at + 2)).toEqual(['✗ test red on the merge into main', '✓ test 5 passed · ✓ 5 more in Checks']);
    expect(held.join('\n')).toContain('merge it again');
    // No verdict and no checks on record: neither section is drawn.
    expect((await reportRows(answering({ 'board.list': [ROW], 'board.report': JSON.stringify(REPORT) }))).join('\n')).not.toMatch(/Checks|Review/u);
  });

  it('says what settled each must-fix, and the verdict as it was while one is open', async () => {
    const must = { path: 'src/util.js', line: 12, severity: 'must-fix', claim: 'remove(id) drops the store' };
    const reviewed = { type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'w:x-opus-5', blockers: 2, blocking: 2, fixTaskId: '5', findings: [must, must], seq: 4, at: 4, repo: '' };
    const report = async (...findings: readonly object[]): Promise<readonly string[]> =>
      (await reportRows(tracing({ 'task.reviewed': [reviewed] }, { 'board.list': [ROW], 'board.report': JSON.stringify(REPORT), 'task.findings': findings }))).map((l) => l.trim());
    const aside = { ...must, superseded: 'meant' }, fixed = { ...must, severity: 'nit', fixed: must.claim }, unfixed = { ...must, severity: 'nit', unfixed: must.claim };
    expect(await report(fixed, aside)).toEqual(expect.arrayContaining(['✓ every must-fix settled · 1 fixed · 1 set aside — read by x-opus-5', expect.stringMatching(/^• fixed src\/util\.js:12/u), expect.stringMatching(/^• set aside src\/util\.js:12/u)]));
    const drawn = await report(must, aside), at = (part: RegExp): number => drawn.findIndex((l) => part.test(l));
    const order = [at(/Review.*─/u), at(/^• set aside src\/util\.js:12/u), at(/Risks or follow-ups/u), at(/^• must-fix src\/util\.js:12/u)];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(drawn.join(' ')).toContain('remove(id) drops the store — meant');
    expect((await report(aside)).join('\n')).not.toContain('Risks or follow-ups');
    for (const open of [must, unfixed]) expect(await report(aside, open)).toContain('✗ 2 must-fix → #5 takes them — read by x-opus-5');
  });

  // What a task made is read off its own record (`core/made.ts`), and Kept says it in the record's lines.
  it('says in Kept what the task made: Briefy’s copy and its frames, its newest draft, and its final once taken', async () => {
    const film = { path: 'out/final.mp4', sha256: 'ab'.repeat(32), bytes: 1, at: 'ab/abab/final.mp4', sheet: 'ab/abab/sheet.png' };
    const verified = { type: 'task.verified', taskId: '1', passed: true, checks: [{ name: 'render', ok: true, rule: '', evidence: 'rendered', kept: [film] }], seq: 3, at: 3, repo: '' };
    const saved = (as: 'draft' | 'final', name: string, seq: number) => ({ type: 'task.saved', taskId: '1', folder: 'Cart', files: [{ ...film, as, saved: `Exports/${as === 'draft' ? 'Drafts' : 'Final'}/${name}`, why: '' }], seq, at: seq, repo: '' });
    const kept = async (events: Readonly<Record<string, readonly unknown[]>>): Promise<string> =>
      (await reportRows(tracing({ 'task.verified': [verified], ...events }, { 'board.list': [ROW], 'board.report': JSON.stringify(REPORT) }))).map((row) => row.trim()).join('\n');
    const made = await kept({});
    expect(made).toContain('out/final.mp4 — film, 1 KB');
    expect(made).toContain('Briefy’s copy → artifacts/ab/abab/final.mp4');
    expect(made).toContain('its frames → artifacts/ab/abab/sheet.png');
    const drafted = await kept({ 'task.saved': [saved('draft', 'Cart_2026-11-29_v01.mp4', 4), saved('draft', 'Cart_2026-11-29_v02.mp4', 5)] });
    expect([drafted.includes('draft in your folder → Exports/Drafts/Cart_2026-11-29_v02.mp4'), drafted.includes('v01'), drafted.includes('final in your folder')]).toEqual([true, false, false]);
    const taken = await kept({ 'task.saved': [saved('draft', 'Cart_2026-11-29_v02.mp4', 5), saved('final', 'Cart_2026-11-29_v02.mp4', 7)], 'task.merged': [{ type: 'task.merged', taskId: '1', branch: 'briefy/task-1', seq: 6, at: 6, repo: '' }] });
    expect(taken).toContain('final in your folder → Exports/Final/Cart_2026-11-29_v02.mp4');
  });

  it('reads the selected report body through board.report rather than a stale board body', async () => {
    const reads: [string, unknown][] = [];
    let summary = 'fresh canonical report';
    const client: Pick<Client, 'call'> = { call: (method, params) => {
      reads.push([method, params]);
      if (method === 'board.list') return Promise.resolve(ok([{ ...ROW, report: JSON.stringify(REPORT) }]));
      if (method === 'board.report') return Promise.resolve(ok(JSON.stringify({ ...REPORT, summary })));
      return Promise.resolve(err('unavailable'));
    } };
    const view = await openedView(client, { kind: 'report', arg: '1', at: 0 }, at);
    expect(view).toMatchObject({ report: { summary: 'fresh canonical report' } });
    expect(reads.filter(([method]) => method === 'board.report')).toEqual([['board.report', { id: '1' }]]);
    summary = 'updated after reopening';
    const reopened = await openedView(client, { kind: 'report', arg: '1', at: 1 }, at);
    expect(reopened).toMatchObject({ report: { summary } });
    expect(reads.filter(([method]) => method === 'board.report')).toHaveLength(2);
    const unavailable = await openedView(answering({ 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }] }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(unavailable).toMatchObject({ report: { summary: "#1's report could not be read: unknown method: board.report" } });
  });

  it('reads the row the board already carries', async () => {
    const view = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }] }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(view?.kind).toBe('report');
    expect(view?.kind === 'report' && view.report.changes[0]?.path).toBe('src/a.ts');
    // `/open`'s answer rides the same row, which is where the audit puts it.
    expect(view?.kind === 'report' && view.report.worktree).toBe('/w/task-1');
    expect(view?.kind === 'report' && view.report.keys.some((k) => k.key === KEY.diff)).toBe(true);
  });

  // The fifth walk, 2026-11-29: the report of a task already merged said "d its diff · m merge it · esc back".
  it('offers its merge only while a merge is its next move, as the chat’s chip does', async () => {
    const board = (row: Readonly<Record<string, unknown>>): Pick<Client, 'call'> => answering({ 'board.list': [{ ...ROW, ...row }], 'board.report': JSON.stringify(REPORT) });
    const keysOf = async (row: Readonly<Record<string, unknown>>): Promise<readonly string[]> => {
      const view = await openedView(board(row), { kind: 'report', arg: '1', at: 0 }, at);
      return view?.kind === 'report' ? view.report.keys.map((k) => k.key) : [];
    };
    expect(await Promise.all([{}, { state: 'merged' }, { goalId: 'g1' }, { reviewing: true }].map(keysOf))).toEqual([[KEY.diff, KEY.merge, 'esc'], [KEY.diff, 'esc'], [KEY.diff, 'esc'], [KEY.diff, 'esc']]);
    expect(await Promise.all([{}, { state: 'merged' }].map(async (row) => (await reportRows(board(row))).join('\n').includes('merge it')))).toEqual([true, false]);
  });

  // The owner, 2026-10-15: the fields the face draws ride through as the worker wrote them; a report from before them reads as empty.
  it('reads the counts, commands, open questions and risks the face draws, and none from a report without them', async () => {
    const full = { ...REPORT, changes: [{ path: 'src/a.ts', kind: 'modified', note: '', added: 4, removed: 1 }], done_when: [{ criterion: 'c', met: true, evidence: 'ok', command: 'npm test' }], needs_answer: ['Q?'], open_questions: ['Assumed A.'], risks: ['R'], notes: 'the story' };
    const view = await openedView(answering({ 'board.report': JSON.stringify(full), 'board.list': [{ ...ROW, report: JSON.stringify(full) }] }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(view).toMatchObject({ report: { changes: [{ added: 4, removed: 1 }], doneWhen: [{ command: 'npm test' }], needsAnswer: ['Q?'], openQuestions: ['Assumed A.'], risks: ['R'] } });
    expect(JSON.stringify(view)).not.toContain('the story');
    const bare = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }] }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(bare?.kind === 'report' ? [bare.report.needsAnswer, bare.report.openQuestions, bare.report.risks] : null).toEqual([[], [], []]);
  });

  it('takes the last task that reported when the line named none', async () => {
    const rows = [{ ...ROW, id: '1', reported: true }, { ...ROW, id: '2', reported: false }];
    const view = await openedView(answering({ 'board.list': rows, 'board.report': JSON.stringify(REPORT) }), { kind: 'report', arg: '', at: 0 }, at);
    expect(view?.kind === 'report' && view.report.id).toBe('1');
  });

  // The 2026-09-22 drive, row 2: task #6's review stored three `must-fix` with path, line and claim, and
  // `/report 6` drew 13 green ticks and no findings section at all — because the row's `report` column is the
  // *worker's* report and the reviewer's list is not on the board at all.
  it('draws what the review found, which no board row carries', async () => {
    const found = [{ path: 'src/util.js', line: 12, severity: 'must-fix', claim: 'remove(id) drops the whole store on a missing id' }];
    const view = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }], 'task.findings': found }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(view?.kind === 'report' && view.report.findings).toEqual(found);
    // A task nobody reviewed still shows what its own builder flagged, and a daemon too old to answer is the same case.
    const own = { ...REPORT, findings: [{ path: 'src/a.ts', line: 1, severity: 'nit', claim: 'the builder’s own note' }] };
    const alone = await openedView(answering({ 'board.report': JSON.stringify(own), 'board.list': [{ ...ROW, report: JSON.stringify(own) }], 'task.findings': [] }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(alone?.kind === 'report' && alone.report.findings[0]?.claim).toBe('the builder’s own note');
    // And a review stands against a row whose report cannot be read at all — the findings are the reviewer's.
    const unreadable = await openedView(answering({ 'board.report': '{ not json', 'board.list': [{ ...ROW, id: '4', report: '{ not json' }], 'task.findings': found }), { kind: 'report', arg: '4', at: 0 }, at);
    expect(unreadable?.kind === 'report' && unreadable.report.findings).toEqual(found);
  });


  // The 2026-09-22 drive, row 6: task #1 truly cost $1.0283 — $0.7841 to its tester, $0.2442 to the builder — and
  // every screen showed $0.24. The modal now says the whole bill and where it went; a review of the task is its own
  // task with its own row, so its cost is named beside the total rather than folded into it.
  it('says what the whole task cost, and whose the money was', async () => {
    const cost = { costUsd: 1.0283, shares: [{ role: 'tester', costUsd: 0.7841 }, { role: 'builder', costUsd: 0.2442 }], reviews: [{ taskId: '2', costUsd: 0.942 }] };
    const view = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }], 'task.cost': cost }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(view?.kind === 'report' && view.report.cost).toEqual({ total: '$1.03', split: 'tester $0.78 · builder $0.24', reviews: ['reviewed by #2 $0.94'], usage: [], short: '' });
  });

  it('draws no cost line for a task nothing priced, nor from a daemon too old to be asked', async () => {
    // A plan login books $0, and `$0.00` for an hour of quota is the lie `units.ts` refuses on every other surface.
    const free = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }], 'task.cost': { costUsd: 0, shares: [], reviews: [] } }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(free?.kind === 'report' && free.report.cost).toEqual({ total: '', split: '', reviews: [], usage: [], short: '' });
    const old = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }] }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(old?.kind === 'report' && old.report.cost.total).toBe('');
  });

  it('spends no line on a split of one: a task with one leg is its own total', async () => {
    const cost = { costUsd: 0.24, shares: [{ role: 'builder', costUsd: 0.24 }], reviews: [] };
    const view = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }], 'task.cost': cost }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(view?.kind === 'report' && view.report.cost).toEqual({ total: '$0.24', split: '', reviews: [], usage: [], short: '' });
  });

  // Walk 3, 2026-11-28: a conversion's report listed twelve rows, each rename as a whole add and a whole delete, beside
  // the offer's "7 files · +82 −24". Changed is git's list — a rename one row — with the worker's words for each path.
  it('lists the change as git counts it, a rename once, and the lock file in its one line', async () => {
    const own = { ...REPORT, changes: [{ path: 'src/store.ts', kind: 'added', note: 'renamed from .js', added: 73, removed: 0 }, { path: 'src/store.js', kind: 'deleted', note: '', added: 0, removed: 54 }, { path: 'package-lock.json', kind: 'modified', note: '' }] };
    const client = answering({ 'board.report': JSON.stringify(own), 'board.list': [{ ...ROW, report: JSON.stringify(own) }], 'task.hunks': { files: [{ file: 'src/store.ts', added: 19, removed: 0 }], quiet: [{ file: 'package-lock.json', added: 9, removed: 1 }], hunks: [] } });
    const view = await openedView(client, { kind: 'report', arg: '1', at: 0 }, at);
    expect(view?.kind === 'report' && view.report.changes).toEqual([{ path: 'src/store.ts', kind: 'added', note: 'renamed from .js', added: 19, removed: 0 }]);
    expect(view?.kind === 'report' && view.report.lock).toBe('and package-lock.json — a lock file, not shown');
    // A daemon that cannot list it leaves the worker's own list standing.
    const old = await openedView(answering({ 'board.report': JSON.stringify(own), 'board.list': [{ ...ROW, report: JSON.stringify(own) }] }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(old?.kind === 'report' && old.report.changes).toHaveLength(3);
  });

  // The 2026-10-16 usage accounting: the tokens by kind and model, the tool calls and the cache hits, said under the
  // cost — and said where nothing is priced, because a plan login's tokens are real though its dollars are not.
  it('says the task’s usage by kind and model even where nothing is priced, and a ledger it could not read', async () => {
    const usage = { turns: 2, tokens: { input: 1000, output: 200, cacheRead: 500, cacheWrite: 0 }, byModel: [{ model: 'opus', input: 1000, output: 200, cacheRead: 500, cacheWrite: 0, turns: 2 }], toolCalls: { count: 3, measured: 2, rows: 2 }, cache: { read: 500, inputSide: 1000, hitTurns: 1 } };
    const free = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }], 'task.cost': { costUsd: 0, shares: [], reviews: [], usage } }), { kind: 'report', arg: '1', at: 0 }, at);
    const said = free?.kind === 'report' ? free.report.cost : null;
    expect(said?.total).toBe('');
    expect(said?.usage).toEqual(usageLines(usage));
    expect(said?.usage.join('\n')).toContain('3 tool calls over 2 turns');
    // …and the face's one row (walk 3, the owner: "we dont need to show history"): the model, the turns, every token.
    expect(said?.short).toBe('opus · 2 turns · 2k tokens, 500 of them from the cache');
    const lost = await openedView(answering({ 'board.report': JSON.stringify(REPORT), 'board.list': [{ ...ROW, report: JSON.stringify(REPORT) }], 'task.cost': { costUsd: 0, shares: [], reviews: [], usage: { failed: 'disk I/O error' } } }), { kind: 'report', arg: '1', at: 0 }, at);
    expect(lost?.kind === 'report' && lost.report.cost.usage).toEqual(['the ledger could not be read — disk I/O error']);
  });

  it('says what is wrong rather than drawing an empty box', async () => {
    const none = await openedView(answering({ 'board.list': [] }), { kind: 'report', arg: '9', at: 0 }, at);
    expect(none?.kind === 'report' && none.report.summary).toContain('no task #9');
    // A row that has not reported yet, and a row whose report will not parse, are two different sentences.
    const waiting = await openedView(answering({ 'board.report': null, 'board.list': [{ ...ROW, id: '3', state: 'running', summary: '', report: null }] }), { kind: 'report', arg: '3', at: 0 }, at);
    expect(waiting?.kind === 'report' && waiting.report.summary).toContain('running');
    const bad = await openedView(answering({ 'board.report': '{ not json', 'board.list': [{ ...ROW, id: '4', report: '{ not json' }] }), { kind: 'report', arg: '4', at: 0 }, at);
    expect(bad?.kind === 'report' && bad.report.summary).toBe('Added the retry.');
  });

  it('opens a stopped task on what there is of it: its state, what it left and where, and its last words', async () => {
    const lines = ['#1 is stopped — it has written no report', 'killed by you while running', '#1 left 2 changed files uncommitted, on no branch: src/a.ts, src/b.ts — kept in /w/task-1 — /resume 1 goes on from there', 'branch: briefy/task-1', 'its worker’s last words:', 'The parser is written.'];
    const row = { ...ROW, state: 'failed', summary: 'killed by you while running' };
    const rows = await reportRows(answering({ 'board.list': [row], 'board.report': null, 'task.report': lines.join('\n') }));
    const screen = rows.map((r) => r.trim()).join(' ');
    expect(lines.filter((line) => !screen.includes(line))).toEqual([]);
    expect(screen.split('briefy/task-1')).toHaveLength(2);
    // A daemon that has no such words leaves the row's own.
    expect((await reportRows(answering({ 'board.list': [row], 'board.report': null }))).join('\n')).toContain('killed by you while running');
  });
});

describe('memory', () => {
  it('puts the grants under what you have told briefy, in one list', async () => {
    const view = await openedView(
      answering({ 'memory.list': [{ id: 3, kind: 'rule', text: 'never use --no-verify', source: 'turn:t1', provenance: 'user', repo: '/fixture', expiresAt: null }], 'grants.list': [{ id: 9, tool: 'Bash', target: 'npm test', state: 'until 2026-10-11', used: 2 }] }),
      { kind: 'memory', arg: '', at: 0 },
      at,
    );
    expect(view?.kind === 'memory' && view.memory.kept[0]?.note).toBe('kept · /fixture');
    expect(view?.kind === 'memory' && view.memory.grants[0]?.target).toBe('npm test');
  });

  it('draws what it could read when the other half could not be read at all', async () => {
    const view = await openedView(answering({ 'memory.list': [] }), { kind: 'memory', arg: 'rule', at: 0 }, at);
    expect(view?.kind === 'memory' && view.memory.grants).toEqual([]);
  });
});
