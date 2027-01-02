// The front wakes when something lands (tasks 2026-09-17 row 1), and a pause is said as a pause (row 8).
import { describe, expect, it, vi } from 'vitest';
import { createBus, stampedSchema, type NewsAbout, type Stamped } from '../core/events.js';
import { until } from '../workers/fixture.js';
import { offlineFront } from './fixture.js';
import { EVENT_PREFIX } from './front-state.js';
import { createWake, standsOf, wakeLine, shownNews } from './front-wake.js';
import { BY_CHAT, BY_YOU } from '../tools/types.js';
import { FRONT_ONLY, NO_CHANGES } from '../core/words.js';
import { FRONT } from '../core/budgets.js';
import { claimPause } from './reopen.js';
import { formOf } from '../ui/forms.js';
import { reduceTree, emptyTree } from '../ui/tree.js';
import { REPLAYED_EVENTS } from '../core/rpc.js';

const WAIT_MS = 5_000;
const stamped = (e: Record<string, unknown>): Stamped => stampedSchema.parse({ seq: 1, at: 1, repo: '', ...e });

/** A wake on a bus of the test's, what it pushed, whether each push was routine, and what each line was about. */
const woken = (taskOf?: Parameters<typeof createWake>[0]['taskOf']): { readonly bus: ReturnType<typeof createBus>; readonly pushed: string[]; readonly routine: boolean[]; readonly about: NewsAbout[]; readonly wake: ReturnType<typeof createWake> } => {
  const bus = createBus();
  const pushed: string[] = [];
  const routine: boolean[] = [];
  const about: NewsAbout[] = [];
  return { bus, pushed, routine, about, wake: createWake({ bus, push: (input, r, news) => { pushed.push(input); routine.push(r); about.push(...news); return Promise.resolve(); }, ...(taskOf === undefined ? {} : { taskOf }) }) };
};
const done = { type: 'task.done', taskId: '1', summary: 'added split', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'feat/split', firstDone: false, reviewOf: null } as const;

it.each([['awaiting', 'waits'], ['failed', 'failed'], ['dropped', 'dropped']] as const)('describes a persisted %s interruption in the front and its form', (state, word) => {
  const event = stamped({ type: 'goal.dropped', goalId: 'g1', state, reason: 'saved reason' });
  expect(wakeLine(event)).toBe(`goal g1 ${word} — saved reason`);
  expect(formOf(event)).toMatchObject({ subject: word, ink: state === 'awaiting' ? 'accent' : 'fail' });
});

describe('what the daemon wakes the front with', () => {
  it('says user acceptance with its open findings on chat, timeline and board, including reconnects', () => {
    const accepted = stamped({ type: 'task.review-accepted', taskId: '7', reviewTaskId: '9', adapter: 'reviewer', upTo: 'tip', followups: '#12', findings: [{ path: 'save.ts', line: 9, severity: 'must-fix', claim: 'shutdown loses updates' }] });
    expect(wakeLine(accepted)).toBe('owner accepted 1 must-fix on #7; follow-up tasks #12 — the review findings remain open there');
    expect(formOf(accepted)).toMatchObject({ verb: 'owner accepted', task: '7', result: '1 must-fix remain open in follow-up tasks #12' });
    // Only the daemon makes a row (`ui/tree.ts filed`, 2026-12-09): the acceptance is said on the row its filing made.
    const tree = [stamped({ type: 'task.created', taskId: '7', brief: 'save on shutdown', compiled: null }), accepted].reduce(reduceTree, emptyTree());
    expect(tree.tasks['7']?.lastAction).toBe('Owner accepted open findings; follow-up tasks #12');
    expect(REPLAYED_EVENTS).toContain(accepted.type);
  });
  it.each(['opening worker thread and executor', 'adapter diagnostic '.repeat(30)])('keeps the recovery hold visible ahead of the startup diagnostics: %s', (diagnostic) => {
    const message = `worker produced no events in 300s (no WorkerEvent, including thinking, text, tool or usage); last observed: ${diagnostic}; cause unknown; startup recovery stopped after two silent attempts; /resume 7 tries again`;
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '7', message }))).toMatch(
      /^task #7 failed — startup recovery stopped after two silent attempts; worker produced no events in 300s .+ · \/resume 7 tries again from its checkpoint$/u,
    );
  });

  it('turns every landing into one line naming the next step, and nothing else into anything', () => {
    expect(wakeLine(stamped({ type: 'task.done', taskId: '76', summary: '6 local branches, no remotes\nmore', confidence: 0.9, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-76', firstDone: false, reviewOf: null }))).toBe(
      `task #76 done — 6 local branches, no remotes · /merge 76 lands it, /drop 76 discards it · /report 76 has the details\n${FRONT_ONLY}its branch is briefy/task-76; the branch goes once it lands`,
    );
    expect(wakeLine(stamped({ type: 'task.done', taskId: '9', summary: 'verdict', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: '7' }))).toBeNull();
    // One that changed no file has nothing to land, nor to throw away.
    expect(wakeLine(stamped({ ...done, taskId: '78', branch: 'feat/read', changed: 0 }))).toBe(`task #78 done — added split · /report 78 has the details\n${FRONT_ONLY}its branch is feat/read`);
    // A goal's task lands with its goal: news of a goal's audit never says `/merge 2188 lands it`.
    expect(wakeLine(stamped({ ...done, taskId: '2188', branch: 'chore/audit-board-rows' }), new Map(), (id) => ({ goal: id === '2188' ? 'g176' : null, landing: 'yours', resumes: false }))).toBe(
      `task #2188 done — added split · /report 2188 has the details\n${FRONT_ONLY}its branch is chore/audit-board-rows; it lands with goal g176; the branch goes once it lands`,
    );
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '77', message: 'verifier: test failed' }))).toBe('task #77 failed — verifier: test failed · /resume 77 tries again from its checkpoint');
    // A stop you made is said as yours (task row 113): "failed — killed by you" read as a failure to explain.
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '77', message: 'killed by you' }))).toBe('task #77 stopped by you');
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '77', message: 'killed by you: removed from the crew' }))).toBe('task #77 stopped by you — removed from the crew');
    // The sixth walk, 2026-11-29: in the row's own words, and no next step after a stop you made.
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '23', message: 'killed by you: stopped with /kill' }))).toBe('task #23 stopped by you with /kill');
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '23', message: 'killed by you: removed from the crew\nits checkout is kept' }))).toBe('task #23 stopped by you — removed from the crew');
    // A stop Briefy made itself is its own tidying, and no news (2026-12-15: it took a chat turn to say).
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '4871', message: 'stopped by Briefy: its early review no longer wanted' }))).toBeNull();
    // A review Briefy ended on a change with nothing to read is news, a stop and no failure, with nothing `/resume` takes up.
    const empty = stamped({ type: 'task.failed', taskId: '31', message: NO_CHANGES });
    expect(wakeLine(empty, new Map(), () => standsOf({ state: 'failed', summary: NO_CHANGES }, { takes: false }))).toBe('task #31 stopped by Briefy — there was no change to review');
    expect(standsOf({ state: 'failed', summary: 'verifier: test failed' }, { takes: false }).resumes).toBe(true);
    // A goal merged says where it went, and the checkout only where Briefy made the merge there: a PR's landed nothing in it.
    expect(['abc1234', undefined].map((sha) => wakeLine(stamped({ type: 'goal.merged', goalId: 'g1', branch: 'goal/x', into: 'main', ...(sha === undefined ? {} : { sha }) })))).toEqual(['goal g1 merged into main — it landed in the checkout', 'goal g1 merged into main']);
    // A shadow hold is the row's alone: no news.
    expect(wakeLine(stamped({ type: 'task.alert', taskId: '4', kind: 'shadow-held', detail: 'not taken — full-auto not switched on' }))).toBeNull();
    expect(wakeLine(stamped({ type: 'task.paused', taskId: '77', why: 'by the leash: 3 parks', lift: '/resume 77' }))).toBe('task #77 paused by the leash: 3 parks — /resume 77 carries on');
    // Walk 8: your own pause is on the task's row; as news it stayed under the chat after the task ran on and merged.
    expect(wakeLine(stamped({ type: 'task.paused', taskId: '5', why: BY_YOU, lift: '/resume 5' }))).toBeNull();
    // The chat's own pause, on a turn nobody typed, is Briefy's: it is news, and Briefy may carry it on.
    expect(wakeLine(stamped({ type: 'task.paused', taskId: '5', why: BY_CHAT, lift: '/resume 5' }))).toBe('task #5 paused by the chat — /resume 5 carries on');
    expect(wakeLine(stamped({ type: 'task.paused', taskId: '7', ...claimPause('7') }))).toBe(`task #7 paused ${claimPause('7').why} — ${claimPause('7').lift} carries on`);
    expect(wakeLine(stamped({ type: 'task.merged', taskId: '76', branch: 'b', files: ['a', 'b'], auto: true }))).toBe('task #76 merged by Briefy — 2 files landed in the checkout · /report 76 has the details\nfor you, not to say: its branch b goes with the merge: read the work on the branch it landed on, or with /diff 76');
    // A goal's task lands on the goal's branch, not in the checkout (live drive, 2026-12-11).
    expect(wakeLine(stamped({ type: 'task.merged', taskId: '18', branch: 'b', files: ['a', 'b'], auto: true, into: 'feat/goal' }))).toBe('task #18 merged by Briefy — 2 files landed on feat/goal · /report 18 has the details\nfor you, not to say: its branch b goes with the merge: read the work on feat/goal, or with /diff 18');
    // GitHub's merge of a PR lists no files (task row 62): "nothing to list" sent the model off to explain it.
    expect(wakeLine(stamped({ type: 'task.merged', taskId: '4', branch: 'b', files: [], auto: false }))).toBe('task #4 merged · /report 4 has the details\nfor you, not to say: its branch b goes with the merge: read the work on the branch it landed on, or with /diff 4');
    expect(wakeLine(stamped({ type: 'goal.dropped', goalId: 'g3', reason: 'the folder is gone' }))).toBe('goal g3 dropped — the folder is gone');
    // One killed task and a branch that failed its checks: one task failed, and the branch's problem said apart.
    expect(wakeLine(stamped({ type: 'goal.done', goalId: 'g6', summary: '#113 failed', done: 0, failed: 2, notes: 1 }))).toBe('goal g6 failed — #113 failed · 0 done · 1 failed · 1 problem on its branch');
    // Not met with nothing failed: its report's own state, never "done" off a count of 0, and no merge offered. A goal
    // judged before its count was corrected counted completion's note beside no failure: no negative count is said.
    const gap = 'note: task #2 has no current completion evidence or explicit owner waiver';
    for (const notes of [0, 1]) {
      expect(wakeLine(stamped({ type: 'goal.done', goalId: 'g9', state: 'failed', summary: gap, done: 1, failed: 0, notes }))).toBe(`goal g9 not met — ${gap} · 1 done · 0 failed — /report g9`);
    }
    // A failure's why goes whole: cut at 200 characters, the chat would end it in `…` at one word on every screen and
    // never reach the failing test.
    const red = `the goal branch fails its own checks: test ✗ (${'FAIL src/harness/merge-after.test.ts > names the failing test '.repeat(4)}· AssertionError: expected 1 to be 2)`;
    // goals.ts joins its notes and every task's part with ' · ': the notes lead and go whole, the rest stops at one ceiling.
    const failed = wakeLine(stamped({ type: 'goal.done', goalId: 'g7', summary: [red, '#2 failed', '#3 done'].join(' · '), done: 1, failed: 1, notes: 1 })) ?? '';
    expect([red.length > 200, failed.includes(red), failed.includes('#3 done'), failed.includes('…')]).toEqual([true, true, true, false]);
    const many = wakeLine(stamped({ type: 'goal.done', goalId: 'g8', summary: [red, ...Array.from({ length: 40 }, (_, i) => `#${String(i)} failed — ${'x'.repeat(80)}`)].join(' · '), done: 0, failed: 40, notes: 1 })) ?? '';
    expect([many.includes(red), many.includes('… /report g8 has the rest'), many.length < 1700]).toEqual([true, true, true]);
    expect(wakeLine(stamped({ type: 'task.failed', taskId: '8', message: red }))).toBe(`task #8 failed — ${red} · /resume 8 tries again from its checkpoint`);
    // A park is said once (row 41): its own words open with "not started — ", and the event turn read it twice.
    expect(wakeLine(stamped({ type: 'task.alert', taskId: '1', kind: 'no-start', detail: 'x', why: "not started — .briefy.json doesn't read as a checks list: fix it and commit it, then `/resume 1`" }))).toBe(
      "task #1 is not started — .briefy.json doesn't read as a checks list: fix it and commit it, then `/resume 1`",
    );
    expect(wakeLine(stamped({ type: 'task.alert', taskId: '5', kind: 'no-start', detail: 'x', why: 'plan profile: which db? — answer the card to start' }))).toBe('task #5 is not started — plan profile: which db? — answer the card to start');
    expect(wakeLine(stamped({ type: 'task.alert', taskId: '5', kind: 'no-start', detail: 'waiting for a worker' }))).toBeNull();
    // Full-auto's closing word (2026-09-22 drive, row 5, from E139): woken whole, the id leading once, so the front can offer its commands.
    const closing = 'handed back — nothing more will happen to this on its own · 2 must-fix were found and the fix round is spent · /report 6 has them · /merge 6 lands the work';
    expect(wakeLine(stamped({ type: 'task.alert', taskId: '6', kind: 'no-take', detail: closing }))).toBe(`#6: ${closing}`);
    // A goal's hold is a goal's news, never `#g1:` (the repeat walk, 2026-11-28).
    expect(wakeLine(stamped({ type: 'task.alert', taskId: 'g1', kind: 'no-take', detail: closing }))).toBe(`goal g1 ${closing}`);
    // A waived review's word is longer, and at 200 characters a four-digit id lost `/merge` in mid-word: the chat is
    // asked to name the next command from this line, so the word that carries the commands goes whole.
    const waived = 'handed back — nothing more will happen to this on its own · not reviewed: the judge saw the task line and the report, not the diff, and asked for no review · /report 4795 has the detail · /review 4795 buys one · /merge 4795 lands the work';
    expect([waived.length > 200, wakeLine(stamped({ type: 'task.alert', taskId: '4795', kind: 'no-take', detail: waived }))]).toEqual([true, `#4795: ${waived}`]);
    expect(wakeLine(stamped({ type: 'task.started', taskId: '5', workerId: 'w', adapter: 'a', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false }))).toBeNull();
    // A PR's word stays on its row.
    expect(wakeLine(stamped({ type: 'task.alert', taskId: '1', kind: 'pr', detail: 'updated PR #7' }))).toBeNull();
  });

  // The trials, 2026-12-24: the chat told of work as done offered /merge seconds before, and after, Briefy merged it.
  it.each([
    ['done', false, '/merge 1 lands it, /drop 1 discards it · '],
    ['done', true, 'Briefy lands it next, or says why not · '],
    ['merged', true, ''],
    ['running', false, ''],
  ] as const)('offers the merge of work now %s (full-auto %s) only where it is yours to make, off the row as the line is said', async (state, takes, offer) => {
    const bus = createBus(), pushed: string[] = [], now = { state: 'done' };
    const wake = createWake({ bus, push: (input) => { pushed.push(shownNews(input)); return Promise.resolve(); }, stands: () => standsOf(now, { takes }) });
    bus.emit({ ...done, branch: 'feat/split' });
    // …which moves on while the line waits for its review.
    now.state = state;
    bus.emit({ type: 'task.reviewed', taskId: '1', reviewTaskId: '2', adapter: 'r', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
    bus.emit({ type: 'goal.done', goalId: 'g1', summary: '', done: 1, failed: 0, notes: 0 });
    await until(() => pushed.length > 0, WAIT_MS);
    wake.stop();
    expect(pushed.join('\n').split('\n')).toEqual([
      `${EVENT_PREFIX}task #1 done — added split · ${offer}/report 1 has the details`,
      'review of #1: no must-fix — /report 1 has the details',
      `goal g1 done · 1 done · 0 failed — ${{ yours: '/merge g1 lands it, ', briefy: 'Briefy lands it next, or says why not, ', none: '' }[standsOf(now, { takes }).landing]}/diff g1 reads it`,
    ]);
  });

  it('leaves a room’s work to its driver on full-auto', () => {
    expect([standsOf({ state: 'done', room: 'room-1' }, { takes: true }).landing, standsOf({ state: 'done', room: '' }, { takes: true }).landing]).toEqual(['yours', 'briefy']);
  });

  // The chips learn a news line's task and outcome from what the push carries, never from the line's words.
  it('carries each line’s task and whether the work failed beside the words', async () => {
    const { bus, pushed, about, wake } = woken();
    bus.emit({ ...done, taskId: '3', branch: '' });
    bus.emit({ type: 'task.failed', taskId: '4', message: 'its checks are red' });
    await until(() => about.length === 2, WAIT_MS);
    wake.stop();
    expect(pushed).toHaveLength(1);
    expect(about).toEqual([{ taskId: '3' }, { taskId: '4', failed: true }]);
  });

  // The merge chip is held back by `failed` (`ui/offer.ts`): a goal not met offers none, whatever its count.
  it('carries a goal not met with nothing failed as failed work', async () => {
    const { bus, about, wake } = woken();
    bus.emit({ type: 'goal.done', goalId: 'g3', state: 'failed', summary: 'every part was stopped or removed by you', done: 0, failed: 0, notes: 0 });
    await until(() => about.length === 1, WAIT_MS);
    wake.stop();
    expect(about).toEqual([{ goalId: 'g3', failed: true }]);
  });

  it('says on the done line of a repo’s first work no check gated that none is declared, and how to get them', async () => {
    const { bus, pushed, wake } = woken();
    bus.emit({ type: 'task.verified', taskId: '3', passed: true, ungated: true, firstUngated: true, checks: [] });
    bus.emit({ ...done, taskId: '3', branch: '' });
    await until(() => pushed.length === 1, WAIT_MS);
    wake.stop();
    expect(pushed).toEqual([`${EVENT_PREFIX}task #3 done — added split · ungated — no checks ran · no check is declared in .briefy.json, so only a review, where one runs, gates work here; /checks ci adds checks if you want them · /report 3 has the details`]);
  });

  // Row 41 (2026-10-01): the row said `ungated` and the front, told only "done", reported a pass.
  it('says ungated on the done line of a task whose newest verdict ran no check, and nothing of it where one ran', async () => {
    const { bus, pushed, wake } = woken();
    bus.emit({ type: 'task.verified', taskId: '3', passed: true, ungated: true, checks: [] });
    bus.emit({ ...done, taskId: '3', branch: '' });
    bus.emit({ type: 'task.verified', taskId: '4', passed: true, checks: [] });
    bus.emit({ ...done, taskId: '4', branch: '' });
    await until(() => pushed.join('\n').includes('#4'), WAIT_MS);
    wake.stop();
    expect(pushed.join('\n').split('\n').map((l) => l.replace(EVENT_PREFIX, ''))).toEqual(['task #3 done — added split · ungated — no checks ran · /report 3 has the details', 'task #4 done — added split · /report 4 has the details']);
  });

  // The third 17-job matrix, 2026-11-30: the only red was already red on main, origin was a folder and the head was on it,
  // and the done line said "PR not opened (gh blocked in jail) · accepted over red checks: test".
  it('says a red already on the base as still red, and Briefy’s own word on the pull request', async () => {
    const { bus, pushed, wake } = woken();
    bus.emit({ type: 'task.verified', taskId: '6', passed: false, checks: [{ name: 'test', ok: false, evidence: 'ℹ fail 1', rule: '' }] });
    bus.emit({ type: 'task.alert', taskId: '6', kind: 'declared', detail: 'still red, as before: 1 test already failing on main — the verifier: …', onBase: { tests: 1, branch: 'main' } });
    bus.emit({ type: 'task.landing', taskId: '6', branch: 'feat/json', landsOn: 'main', publishes: 'push', pushed: 'json-flag', published: 'no pull request: origin is a folder on this computer; the branch is pushed to origin/json-flag' });
    bus.emit({ ...done, taskId: '6', branch: '', summary: 'added --json; PR not opened (gh blocked in jail)' });
    await until(() => pushed.join('\n').includes('#6'), WAIT_MS);
    wake.stop();
    expect(pushed.join('\n').replace(EVENT_PREFIX, '')).toBe('task #6 done — added --json; PR not opened (gh blocked in jail) · still red, as before: 1 test already failing on main · no pull request: origin is a folder on this computer; the branch is pushed to origin/json-flag · /report 6 has the details');
  });

  // Step 4 (#179): the verifier refused, the judge took the report, and the chat was told only "done". Run 4: a check
  // whose program the sandbox could not start held the work, and the done line said Briefy lands it next. Held work is
  // the person's to land, and a check that never ran says so in its row's own words.
  it.each([
    { checks: [{ name: 'test', ok: false, evidence: 'Startup Error', rule: '' }, { name: 'lint', ok: true, evidence: '', rule: '' }, { name: 'typecheck', ok: false, evidence: 'TS5033', rule: '' }], branch: '', said: 'accepted over red checks: test, typecheck · /report 5 has the details' },
    { checks: [{ name: 'test', ok: false, notChecked: true, evidence: 'could not start: /bin/sh: node: command not found\nmore', rule: '' }], branch: 'feat/split', said: 'test could not start: /bin/sh: node: command not found · /merge 5 checks it again and lands it if green, /drop 5 discards it · /report 5 has the details' },
    { checks: [{ name: 'lint', ok: false, evidence: '2 errors', rule: '' }, { name: 'test', ok: false, notChecked: true, evidence: 'not run: its own files could not be laid', rule: '' }], branch: 'feat/split', said: 'accepted over red checks: lint · test not run: its own files could not be laid · /merge 5 checks it again and lands it if green, /drop 5 discards it · /report 5 has the details' },
    // Timed out alone: Briefy lands it where the merge queue takes it, and where not, its hold's own line says why.
    { checks: [{ name: 'test', ok: false, evidence: 'timed out, not failed — stopped at 5m00s', rule: '' }], branch: 'feat/split', said: 'accepted over red checks: test · Briefy lands it next, or says why not · /report 5 has the details' },
  ] as const)('says the red checks on the done line of a task taken over them, held as yours on full-auto: $said', async ({ checks, branch, said }) => {
    const bus = createBus(), pushed: string[] = [];
    const wake = createWake({ bus, push: (input) => { pushed.push(shownNews(input)); return Promise.resolve(); }, stands: () => standsOf({ state: 'done' }, { takes: true }) });
    bus.emit({ type: 'task.verified', taskId: '5', passed: false, checks: [...checks] });
    bus.emit({ ...done, taskId: '5', branch });
    // Work on a branch waits for its review's end (`reviewing`); one that says nothing of its own lets the line go.
    bus.emit({ type: 'task.unreviewed', taskId: '5', why: 'waived' });
    await until(() => pushed.join('\n').includes('#5'), WAIT_MS);
    wake.stop();
    expect(pushed.join('\n').replace(EVENT_PREFIX, '')).toBe(`task #5 done — added split · ${said}`);
  });

  it('pushes one turn per landing, never two at once, and batches what lands while one is reporting', async () => {
    const bus = createBus();
    const pushed: string[] = [];
    let release = (): void => undefined;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wake = createWake({
      bus,
      push: async (input) => {
        pushed.push(input);
        if (pushed.length === 1) await first;
      },
    });
    bus.emit({ type: 'task.failed', taskId: '1', message: 'died' });
    await until(() => pushed.length === 1, WAIT_MS);
    bus.emit({ type: 'task.failed', taskId: '2', message: 'died' });
    bus.emit({ type: 'task.failed', taskId: '3', message: 'died' });
    await new Promise((r) => setImmediate(r));
    expect(pushed).toHaveLength(1);
    release();
    await until(() => pushed.length === 2, WAIT_MS);
    expect(pushed[1]).toBe('event: task #2 failed — died · /resume 2 tries again from its checkpoint\ntask #3 failed — died · /resume 3 tries again from its checkpoint');
    wake.stop();
    bus.emit({ type: 'task.failed', taskId: '4', message: 'died' });
    await new Promise((r) => setImmediate(r));
    expect(pushed).toHaveLength(2);
  });

  it('reports every new silent failure, including one after the user resumes a held task', async () => {
    const { bus, pushed, wake } = woken();
    try {
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        bus.emit({ type: 'task.resumed', taskId: '7' });
        bus.emit({ type: 'task.failed', taskId: '7', message: `worker produced no events in 300s; attempt ${String(attempt)}; cause unknown` });
        await until(() => pushed.length === attempt, WAIT_MS);
      }
      expect(pushed).toHaveLength(4);
      expect(pushed[3]).toBe('event: task #7 failed — worker produced no events in 300s; attempt 4; cause unknown · /resume 7 tries again from its checkpoint');
    } finally { wake.stop(); }
  });

  // A stop you made must not wake the model for a paid turn, which can tell the user a stopped agent has "nothing
  // built" over the lines it wrote. It is news you made: said as it landed, no model on it.
  it('says a stop you made as it landed, with no model, and still sends a real failure to the model', async () => {
    const w = woken();
    w.bus.emit({ type: 'task.failed', taskId: '5', message: 'killed by you: removed from the crew' });
    await until(() => w.pushed.length === 1, WAIT_MS);
    w.bus.emit({ type: 'task.failed', taskId: '6', message: 'died' });
    await until(() => w.pushed.length === 2, WAIT_MS);
    expect(w.routine).toEqual([true, false]);
    w.wake.stop();
  });
});

describe('a task you stopped, as the chat is told of it', () => {
  const line = (row: Parameters<typeof standsOf>[0], shut = false): string | null =>
    wakeLine(stamped({ type: 'task.failed', taskId: '12', message: 'killed by you: stopped from the board' }), new Map(), () => standsOf(row, { takes: true, shut }));
  const said = 'task #12 stopped by you from the board';

  it('names the resume the stop box named, on the line that is not drawn', () => {
    const told = line({ state: 'failed', room: '', dismissedAt: 0 }) ?? '';
    expect(told).toBe(`${said}\n${FRONT_ONLY}/resume 12 goes on from where it stopped, when the user asks for it`);
    expect(shownNews(told)).toBe(said);
  });

  it('names none for work a resume does not take up: gone on already, a closed room, a removed row, a dropped goal', () => {
    const over = { state: 'failed', room: '', dismissedAt: 0 };
    expect([line({ ...over, state: 'running' }), line({ ...over, room: 'session-1' }), line({ ...over, dismissedAt: 5 }), line(over, true)]).toEqual([said, said, said, said]);
  });
});

describe('the front on a landing', () => {
  it('reports it unasked as an event turn, after the turn in flight, and closes it — without a model', async () => {
    // No login at all: the offline front says the news as it is, and no vendor is paid for a test.
    const b = await offlineFront();
    const turns: string[] = [];
    b.bus.subscribe((e) => {
      if (e.type === 'turn.started') turns.push(`${e.kind}:${e.input}`);
      if (e.type === 'turn.delta') turns.push(`delta:${e.text}`);
      if (e.type === 'turn.done') turns.push('done');
    });
    const typed = b.front.run('/status');
    b.bus.emit({ type: 'task.done', taskId: '76', summary: 'six branches', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
    await typed;
    await until(() => turns.filter((t) => t === 'done').length === 2, WAIT_MS);
    expect(turns[0]).toBe('command:/status');
    expect(turns.slice(-3)).toEqual(['event:event: task #76 done — six branches · /report 76 has the details', 'delta:task #76 done — six branches · /report 76 has the details', 'done']);
    await b.stop();
  });
});

// **T57 row 3: never "clean" while one stands.** This line read the verdict's `blockers`, which counted
// `severity === 'blocker'` alone, so a review that found four `must-fix` woke the front with "0 blockers" — and
// the front, told there was nothing to read, offered the merge as the next step.
describe('what the front is told a review found', () => {
  const verdict = (o: Record<string, unknown>): string | null => wakeLine(stamped({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'raw-openai', findings: [], ...o }));

  it('names the count and the command that reads them', () => {
    expect(verdict({ blockers: 0, blocking: 4, findings: [{ path: 'src/slugify.js', line: 12, severity: 'must-fix', claim: 'against the spec' }] })).toBe('review of #1: 4 must-fix — /review 1 reads them');
    expect(verdict({ blockers: 3, blocking: 3, fixTaskId: '8' })).toBe('review of #1: 3 must-fix — /review 1 reads them · fix task #8 filed');
    // The sixth walk, 2026-11-29: where they go is the verdict's own field, never a hold said beside it.
    expect(verdict({ blockers: 1, blocking: 1, inSession: true })).toBe('review of #1: 1 must-fix — /review 1 reads them · its own session takes them');
  });

  it('says a quiet review is quiet, and counts its notes as notes', () => {
    expect(verdict({ blockers: 0, blocking: 0 })).toBe('review of #1: no must-fix — /report 1 has the details');
    expect(verdict({ blockers: 0, blocking: 0, findings: [{ path: 'README.md', line: 1, severity: 'nit', claim: 'a full stop' }] })).toBe('review of #1: no must-fix · 1 note — /report 1 has the details');
  });

  it('says a change of behaviour nobody asked for first and whole, and counts only the rest as notes', () => {
    const money = { path: 'ledger/billing/money.py', line: 8, severity: 'nit', claim: 'out of scope', unasked: 'changes-behaviour', effect: 'round_money(2.675) was 2.67, is 2.68' };
    const spaces = { path: 'ledger/reports/r_07.py', line: 1, severity: 'nit', claim: 'strips spaces', unasked: 'harmless' };
    expect(verdict({ blockers: 0, blocking: 0, findings: [money, spaces] })).toBe('review of #1: changes behaviour nobody asked for: ledger/billing/money.py:8 — round_money(2.675) was 2.67, is 2.68 · no must-fix · 1 note — /report 1 has the details');
    expect(verdict({ blockers: 0, blocking: 0, findings: [{ ...money, effect: undefined }] })).toBe('review of #1: changes behaviour nobody asked for: ledger/billing/money.py:8 — unconfirmed, as its reviewer named no input: out of scope · no must-fix — /report 1 has the details');
  });

  it('says three changes nobody asked for, and the cut, with the command that shows them all and starts nothing', () => {
    const four = [1, 2, 3, 4].map((line) => ({ path: 'a.py', line, severity: 'nit', claim: 'out of scope', unasked: 'changes-behaviour', effect: `f(${String(line)}) changed` }));
    expect(verdict({ blockers: 0, blocking: 0, findings: four })).toBe('review of #1: changes behaviour nobody asked for: a.py:1 — f(1) changed · a.py:2 — f(2) changed · a.py:3 — f(3) changed · 1 more — /report 1 shows them all · no must-fix — /report 1 has the details');
  });

  it('reads a verdict stored before T57 by the only count it has', () => {
    expect(verdict({ blockers: 2 })).toBe('review of #1: 2 must-fix — /review 1 reads them');
  });
});

describe('a pause is a pause (row 8)', () => {
  // …and wears its own word (the 2026-09-22 drive, row 3). It used to land as `queued`, which left the *why* as
  // the only trace of the pause — so the bar read the worker's `done`, the sidebar the replayed `working`, and
  // no surface ever said `/resume 77`.
  it('draws a paused row that says who asked and what carries on, and the room says the same', () => {
    const paused = stamped({ type: 'task.paused', taskId: '77', why: 'by the leash', lift: '/resume 77' });
    const t = reduceTree(reduceTree(emptyTree(), stamped({ type: 'task.created', taskId: '77', brief: 'x', compiled: null })), paused);
    expect(t.tasks['77']?.state).toBe('paused');
    expect(t.tasks['77']?.summary).toBe('paused by the leash — /resume 77');
    // The row and the summary carry one sentence, so a client that only read the board says what a client that
    // replayed the event says.
    expect(t.tasks['77']?.lastAction).toBe('paused by the leash — /resume 77');
    const line = formOf(paused);
    expect(line?.kind === 'pair' && `${line.verb} ${line.subject} ${line.result}`).toBe('#77 paused by the leash /resume 77');
  });
});
// Plan step 3 (2026-10-13): one stop was said as a failed goal, and nothing told the front whose words the brief broke.
describe('a goal waiting on a stopped task', () => {
  it('is news with the user’s own words for the goal, and a row that says it waits, never that it failed', () => {
    const waiting = stamped({ type: 'goal.waiting', goalId: 'g11', taskId: '166', reason: 'waiting on #166: conflict: remove the setup rows — /resume 166, or /resume 166 <what holds>', words: 'Redesign the + new-task box as a capsule' });
    // The wait in one breath, the user's words on the front's own line, never drawn (the first-time walk, 2026-11-28).
    expect(wakeLine(waiting)).toBe(`goal g11 waits on #166 — /resume 166, or /resume 166 <what holds>\n${FRONT_ONLY}the user's own words for it: “Redesign the + new-task box as a capsule”`);
    expect(shownNews(wakeLine(waiting) ?? '')).toBe('goal g11 waits on #166 — /resume 166, or /resume 166 <what holds>');
    // A goal nobody typed (a heal main-watch filed): none of its words are the user's.
    expect(wakeLine(stamped({ type: 'goal.waiting', goalId: 'g12', taskId: '176', reason: 'waiting on #176: conflict', words: '' }))).toBe(`goal g12 waits on #176\n${FRONT_ONLY}nobody typed this goal: every line of it is Briefy’s`);
    // A goal done says its tally and its commands, never every task's summary glued into one paragraph.
    expect(wakeLine(stamped({ type: 'goal.done', goalId: 'g1', state: 'done', summary: '#5 done: a · #6 done: b', done: 2, failed: 0, notes: 0 }))).toBe('goal g1 done · 2 done · 0 failed — /merge g1 lands it, /diff g1 reads it');
    // …and what its reviews left open (developer drive, 2026-12-10: five notes, each a count behind its own /report, and the
    // goal said only that it merged): the count drawn, the notes whole on the front's own line, for it to tell and judge.
    const open = ['#3 nit src/server.js:33 — PATCH cannot change a priority', '#5 nit src/server.js:71 — an empty limit blocks every request'];
    const leftOpen = wakeLine(stamped({ type: 'goal.done', goalId: 'g1', state: 'done', summary: '#3 done: a', done: 2, failed: 0, notes: 0, open })) ?? '';
    expect(leftOpen).toBe(`goal g1 done · 2 done · 0 failed — /merge g1 lands it, /diff g1 reads it · its reviews left 2 findings open\n${FRONT_ONLY}those findings, each in full at /report <task>: ${open.join(' · ')}`);
    expect(shownNews(leftOpen)).toBe('goal g1 done · 2 done · 0 failed — /merge g1 lands it, /diff g1 reads it · its reviews left 2 findings open');
    const line = formOf(waiting);
    // The line says the goal's id, which the chat draws as the goal's words (`ui/work-title.ts`), never `goal g11`.
    expect(line?.kind === 'pair' && `${line.verb} ${line.subject}`).toBe('g11 waits on #166');
    expect(line?.kind === 'pair' && line.ink).not.toBe('fail');
  });

  // The phone, 2026-11-25: a picture sent with the goal's line was quoted as the Mac's path to it.
  it('says a picture the line carried as a picture, and a file of the repo as typed', () => {
    const words = 'Save the attached picture as docs/flowers.jpg in this repo. @/Users/me/.briefy/drops/1795589755422-sent-1.jpg @docs/old.png';
    const said = wakeLine(stamped({ type: 'goal.waiting', goalId: 'g1', taskId: '7', reason: 'waiting on #7: paused', words }));
    expect(said).toContain('the user\'s own words for it: “Save the attached picture as docs/flowers.jpg in this repo. (a picture) @docs/old.png”');
    expect(said).not.toContain('/drops/');
  });
});
describe('a race in the front’s news', () => {
  it('says no checks nor review of a room still racing, and the winner as the race settles (2026-09-30)', async () => {
    const { bus, pushed, wake } = woken();
    const reviewed = (taskId: string): void => {
      bus.emit({ type: 'task.reviewed', taskId, reviewTaskId: '', adapter: 'a', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
    };
    bus.emit({ type: 'room.race', race: 'rr5', taskIds: ['5', '6'], winner: '', line: '' });
    bus.emit({ type: 'task.done', taskId: '6', summary: 'added clamp', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'feat/room-codex-5', firstDone: false, reviewOf: null });
    reviewed('5');
    bus.emit({ type: 'room.race', race: 'rr5', taskIds: ['5', '6'], winner: '5', line: '#5 won — done sooner (16 s vs 41 s) · its ready card is up' });
    // The last room's review, still being delivered as the race settles on it.
    reviewed('6');
    await until(() => pushed.length > 0, WAIT_MS);
    expect(pushed.join('\n')).toContain('race rr5: #5 won');
    expect(pushed.join('\n')).not.toContain('review of #');
    expect(pushed.join('\n')).not.toContain('/merge 6');
    // Once it has settled, each room is yours again, and its news is news.
    reviewed('6');
    expect(await until(() => pushed.join('\n').includes('review of #6'), WAIT_MS)).toBe(true);
    wake.stop();
  });
});

describe('a task’s done news and its review', () => {
  /** Nothing said while #1's review is out; then its verdict of `blockers` must-fix, and the news it lets go. */
  const heldUntilReviewed = async (w: Pick<ReturnType<typeof woken>, 'bus' | 'pushed'>, blockers: number): Promise<void> => {
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    expect(w.pushed).toEqual([]);
    w.bus.emit({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'a', blockers, blocking: blockers, fixTaskId: blockers > 0 ? '2' : '', findings: [] });
    await until(() => w.pushed.length > 0, WAIT_MS);
  };

  it('land as one report: no "merge it" before the review has spoken (the first run, 2026-09-30)', async () => {
    const { bus, pushed, wake } = woken();
    bus.emit(done);
    await heldUntilReviewed({ bus, pushed }, 1);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toContain('task #1 done');
    expect(pushed[0]).toContain('review of #1: 1 must-fix');
    wake.stop();
  });

  // The fifth walk, 2026-11-29: a leg that changed nothing ends in a hold on its row, never a verdict, and its done waited
  // the whole hold for one. The hold lets it go, said with it, so the chat never offers the merge without the must-fix.
  const stands = '1 must-fix standing, no fix task — nothing changed since its review · /review 1 reads them';
  /** What a review that found nothing to read leaves on the row and says (`review-size.ts reviewWork`). */
  it.each([
    ['waived by the judge, or the dial off', { type: 'task.unreviewed', taskId: '1', why: 'waived' }, ''],
    ['a hold saying what its review found still stands', { type: 'task.alert', taskId: '1', kind: 'no-take', detail: stands }, `#1: ${stands}`],
    ['a word its row carries: nothing changed to read', { type: 'task.alert', taskId: '1', kind: 'declared', detail: NO_CHANGES }, ''],
  ] as const)('lets the done news go where no review comes: %s', async (_what, ending, said) => {
    const { bus, pushed, wake } = woken(() => ({ goalId: null, mode: 'implement', lastAction: NO_CHANGES }));
    bus.emit(done);
    bus.emit(ending);
    await until(() => pushed.length > 0, WAIT_MS);
    // One report: the done and what ended its wait, never the hold first and the done ten minutes on.
    expect([pushed.length, ['task #1 done', said].every((part) => pushed[0]?.includes(part) === true)]).toEqual([1, true]);
    wake.stop();
  });

  // The sixth walk, 2026-11-29: the review's size, said to the room as the review starts, let #15's done line and its
  // `/merge 15` out before the review. A word only the room hears is no ending: the done waits for the verdict.
  it('holds the done news through a word its row does not carry, and says it with the verdict', async () => {
    const { bus, pushed, wake } = woken(() => ({ goalId: null, mode: 'implement', lastAction: 'reviewing' }));
    bus.emit(done);
    bus.emit({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'review: quick · 4 lines changed, a small change — one call on another model' });
    await heldUntilReviewed({ bus, pushed }, 0);
    expect([pushed.length, pushed[0]?.includes('review of #1: no must-fix')]).toEqual([1, true]);
    wake.stop();
  });
});

// The third walk, 2026-11-28: goal g1's final check (#15, a review itself) was done at 22:57:37, the goal merged at
// 22:58:16, and its done line was said at 23:07:37 — the whole ten-minute hold later — under an unrelated pause.
describe('a goal step’s done news is said at its time, never after its goal', () => {
  const rows: Record<string, { readonly goalId: string | null; readonly mode: string }> = { '15': { goalId: 'g1', mode: 'review' }, '7': { goalId: 'g1', mode: 'implement' } };
  const goalDone = { type: 'goal.done', goalId: 'g1', state: 'done', summary: '', done: 2, failed: 0, notes: 0 } as const;
  const settled = (): Promise<void> => new Promise<void>((resolve) => { setImmediate(resolve); });

  it('a review’s own done — a goal’s final check — waits for no review of it', async () => {
    const { bus, pushed, wake } = woken((id) => rows[id] ?? null);
    bus.emit({ ...done, taskId: '15', branch: 'chore/review-add-search-command-3' });
    await until(() => pushed.length > 0, WAIT_MS);
    expect(pushed[0]).toContain('task #15 done');
    wake.stop();
  });

  /** A wake on these rows, with task #7's done news held for its review. */
  const heldStep = (): ReturnType<typeof woken> => {
    const w = woken((id) => rows[id] ?? null);
    w.bus.emit({ ...done, taskId: '7' });
    return w;
  };

  it('a held step goes with its goal’s own line, before it, in one report', async () => {
    const { bus, pushed, wake } = heldStep();
    await settled();
    expect(pushed).toEqual([]);
    bus.emit(goalDone);
    await until(() => pushed.length > 0, WAIT_MS);
    expect(pushed).toHaveLength(1);
    // …with the front's own line of the step between them (`FRONT_ONLY`): its branch and its goal, never drawn.
    expect((pushed[0] ?? '').split('\n').map((l) => l.split(' — ')[0])).toEqual([`${EVENT_PREFIX}task #7 done`, `${FRONT_ONLY}its branch is feat/split; it lands with goal g1; the branch goes once it lands`, 'goal g1 done · 2 done · 0 failed']);
    wake.stop();
  });

  it('a goal merged drops what is still held: its merge is said, and nothing of the step after the hold runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { bus, pushed, wake } = heldStep();
      bus.emit({ type: 'goal.merged', goalId: 'g1', branch: 'feat/search-command' });
      vi.advanceTimersByTime(FRONT.reviewHoldMs + 1);
      await settled();
      expect(pushed).toEqual([`${EVENT_PREFIX}goal g1 merged`]);
      wake.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

// **Routine news needs no model.** Measured on a real store, 81 event turns called no tool, and 12 of the 14 newest
// only re-worded a line that already named its next command — at 3.6 s and a paid turn each.
describe('which news is routine', () => {
  type Emitted = Parameters<ReturnType<typeof createBus>['emit']>[0];
  const reviewed = (blocking: number): Emitted => ({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'a', blockers: blocking, blocking, fixTaskId: '', findings: [] });
  const goal = (failed: number): Emitted => ({ type: 'goal.done', goalId: 'g2', summary: 'all of it', done: 2, failed, notes: 0 });
  const failed: Emitted = { type: 'task.failed', taskId: '5', message: 'verifier: test failed' };
  const cases: readonly (readonly [string, readonly Emitted[], boolean])[] = [
    ['a done task off any branch', [{ ...done, branch: '' }], true],
    ['a merge, even one that lists no files', [{ type: 'task.merged', taskId: '1', branch: 'b', files: [], auto: false }], true],
    ['a goal merged', [{ type: 'goal.merged', goalId: 'g2', branch: 'b' }], true],
    ['a pause', [{ type: 'task.paused', taskId: '1', why: 'by the leash', lift: '/resume 1' }], true],
    ['a review with no must-fix', [reviewed(0)], true],
    ['a done task and its clean review, as one report', [done, reviewed(0)], true],
    ['a goal done with nothing failed', [goal(0)], true],
    ['a failure', [failed], false],
    ['a done task beside a failure, in one batch', [{ ...done, branch: '' }, failed], false],
    ['a done task and a review with a must-fix', [done, reviewed(1)], false],
    ['a goal with a failure', [goal(1)], false],
    ['a goal not met with nothing failed', [{ type: 'goal.done', goalId: 'g2', state: 'failed', summary: 'all of it', done: 2, failed: 0, notes: 0 }], false],
    ['a goal done with a review note left open', [{ type: 'goal.done', goalId: 'g2', summary: 'all of it', done: 2, failed: 0, notes: 0, open: ['#3 nit a.ts:1 — x'] }], false],
    ['a dropped goal', [{ type: 'goal.dropped', goalId: 'g2', reason: 'the folder is gone' }], false],
    ['a hold', [{ type: 'task.alert', taskId: '1', kind: 'no-take', detail: 'the review was by the model that wrote it' }], false],
    ['a park', [{ type: 'task.alert', taskId: '1', kind: 'no-start', detail: 'x', why: 'plan profile: which db?' }], false],
  ];
  for (const [what, events, expected] of cases) {
    it(`${what}: ${expected ? 'said as it landed' : 'the model’s'}`, async () => {
      const { bus, routine, wake } = woken();
      for (const e of events) bus.emit(e);
      await until(() => routine.length > 0, WAIT_MS);
      wake.stop();
      expect(routine).toEqual([expected]);
    });
  }
});
