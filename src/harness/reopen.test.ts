import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import * as bins from '../providers/cli-bins.js';
import { rangeOf } from '../workers/adapter.js';
import { nestedCheckout } from '../workers/nested-fixture.js';
import { pastVersion, testedRange } from '../workers/tested-fixture.js';
import { nameFolders } from '../workers/named-folders.js';
import * as unreached from '../workers/unreached.js';
import * as proofs from '../workers/proven-versions.js';
import { emptyReport } from '../workers/report.js';
import { taskIn } from '../memory/store.js';
import { bootHarness, filedTask } from './fixture.js';
import { answerEvents, answerLease, answerRunner, answerStandins, fakeCompletionTree } from './model-fixture.js';
import { pausedBy } from './legs.js';
import { keptOn } from './kept-session.js';
import { keptAfter, resumeControls, startSaid, UNCONFINED, type Kept } from './reopen.js';
import { createTaskRunner, type TaskRunner } from './tasks.js';
import { answerInWorker } from './worker-answer.js';

const lease = answerLease(async function* () { await Promise.resolve(); yield* []; });

// Decision 22: a review's findings go into the writer's saved session only where a resume would reopen it — the checkout
// still the row's, on the CLI and model this task is placed on. Else a fix task. A long context is no reason: the CLI
// compacts its own session, and a row kept with the old ceiling it passed reopens all the same.
describe("whether a finished task's saved session can take its review's findings", () => {
  const here = mkdtempSync(join(tmpdir(), 'kept-checkout-'));
  it.each([
    { case: 'its own checkout and route', kept: {}, worktree: here, why: null },
    { case: 'another model', kept: { model: 'model-b' }, worktree: here, why: "it would run on codex's own model, not the model-b that wrote it" },
    { case: 'another CLI', kept: { adapter: 'other-cli' }, worktree: here, why: 'other-cli, which wrote it, is not offered for it now' },
    { case: 'a context past the old ceiling', kept: {}, worktree: here, why: null, old: { contextTokens: 101, ceiling: 100 } },
    { case: 'a checkout the row moved off', kept: {}, worktree: '/elsewhere', why: 'its checkout is not the one it ran in' },
    { case: 'a checkout given back', kept: {}, worktree: '', why: 'its checkout is not the one it ran in' },
  ])('$case', ({ kept, worktree, why, old }) => {
    const h = bootHarness();
    try {
      const saved: Kept = { adapter: 'codex', model: null, workerId: 'w1', home: here, cwd: here, session: 's1', why: 'awaiting feedback', ...kept };
      const id = filedTask(h, 'persist pending updates', { state: 'done' });
      h.store.updateTask(id, { workerId: 'w1', worktree, reopen: JSON.stringify({ ...old, ...saved }) });
      const { reopens } = resumeControls(answerRunner(h, lease).options, { run: vi.fn<TaskRunner['run']>(), going: new Map(), active: new Map(), rowOf: (taskId) => taskIn(h.store, taskId), held: () => undefined, busy: () => 'busy' });
      expect(reopens(id)).toBe(why);
    } finally { h.store.close(); }
  });
  // The resume runs on the model the row records (`task-routing.ts savedRoute`), so the session must say the same one.
  it('keeps a session started on no named model as written by the model the row learned it served', () => {
    const h = bootHarness();
    try {
      const id = filedTask(h, 'persist pending updates', { state: 'done' });
      h.store.updateTask(id, { workerId: lease.worker.id, adapter: lease.adapter, model: 'model-b', worktree: here });
      const held = { ...lease, worker: { ...lease.worker, kept: () => ({ home: here, cwd: here, session: 's1' }) } };
      const patch = keptAfter(held, taskIn(h.store, id), { outcome: ok(emptyReport({ summary: 'done' })) });
      expect(keptOn(patch?.reopen ?? '')).toMatchObject({ adapter: 'codex', model: 'model-b', session: 's1' });
    } finally { h.store.close(); }
  });
});

// Plan S1: with the jail off, every task's start says so on its row, not only the daemon log.
describe("a task's start, with the jail off", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it('says the worker runs unconfined while BRIEFY_JAIL=off, after what the session said', () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    expect(startSaid({}, lease)).toBe(` · ${UNCONFINED}`);
    expect(startSaid({ anew: 'the old one ended' }, lease)).toBe(` · fresh session from its checkpoint: the old one ended · ${UNCONFINED}`);
  });
  it('says why the user’s own work runs with no sandbox, and only there', () => {
    vi.stubEnv('BRIEFY_JAIL', '');
    expect([startSaid({}, { ...lease, open: true }), startSaid({}, lease)]).toEqual([' · no sandbox: its work was typed at this machine, and the sites it reaches are not asked about', '']);
  });
  it('says nothing of it while the jail is on', () => {
    vi.stubEnv('BRIEFY_JAIL', '');
    expect(startSaid({}, lease)).not.toContain(UNCONFINED);
  });
});

describe("a task's start, in a checkout that lacks packages of a folder below the top", () => {
  it('names the folder after what the session said', async () => {
    expect(startSaid({ anew: 'the old one ended' }, { ...lease, worktree: await nestedCheckout() })).toContain('the old one ended · set up with other package versions than the main checkout in client (vitest 4.1.12, there 3.2.7)');
  });
});

describe("a task's start, where a folder of yours did not answer", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('says each one, and nothing once they answer', () => {
    const late = vi.spyOn(unreached, 'unopenedSaid').mockReturnValue(['one folder did not answer', 'another did not']);
    expect(startSaid({}, lease)).toBe(' · one folder did not answer · another did not');
    late.mockReturnValue([]);
    expect(startSaid({}, lease)).toBe('');
  });
  it('says each folder you named for workers that was refused, and why', () => {
    nameFolders(['sdks', '/']);
    try {
      expect(startSaid({}, lease)).toBe(' · workerReads names sdks — it stays closed to workers and the chat’s commands: name it by its full path, or from ~/ · workerReads names / — it stays closed to workers and the chat’s commands: it holds your whole home');
    } finally { nameFolders([]); }
    expect(startSaid({}, lease)).toBe('');
  });
});

// Plan scenario 12: "Unknown or incompatible protocol behavior must surface a capability limitation, preserve work and
// block the affected unattended action." A worker on a CLI version its route's controls were not tested on says so on the
// task's start line where someone can answer, and is held before its first turn where nobody is asked.
describe("a task's start, on its route's CLI", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  // A version just past the Codex exec route's newest, read from its range.
  const CODEX = testedRange('codex'), PAST = pastVersion(CODEX.newest);
  const UNTESTED = `codex ${PAST} is newer than the versions Briefy was tested on (${rangeOf(CODEX)})`;
  type Start = { readonly lines: readonly string[]; readonly ran: boolean; readonly turns: number; readonly row: { readonly state: string; readonly summary: string } | null };
  /** One answer task, its worker spawned on `bin`, which says it is `version`; `nobody`: nobody is asked here;
   *  `unread`: the task's spend history becomes unreadable once its worker is leased — past the gate's own reading at
   *  admission, which pauses the row itself (`gate.ts`), so the start's watch (`spend.ts taskWatch`) is what refuses. */
  const startOn = async (o: { readonly bin: string; readonly version: string; readonly nobody: boolean; /** Its worker has no sandbox. */ readonly open?: true; readonly unread?: true; /** A control Briefy's own check saw broken on this version. */ readonly broken?: string }): Promise<Start> => {
    const h = bootHarness();
    vi.spyOn(bins, 'cliVersion').mockResolvedValue(ok(o.version));
    if (o.broken !== undefined) vi.spyOn(proofs, 'failedHere').mockResolvedValue({ why: o.broken, held: true, due: false });
    fakeCompletionTree({ cwd: '/stand-in' });
    answerStandins();
    const answered = emptyReport({ summary: 'Named the CLI its route runs' });
    const turns: string[] = [];
    const lease = { ...answerLease(answerEvents(turns, () => [{ type: 'output', output: answered }])), bin: o.bin, ...(o.open === true ? { open: true as const } : {}) };
    const { options, acquire } = answerRunner(h, lease);
    const usage = h.store.usage.bind(h.store);
    if (o.unread === true) acquire.mockImplementation(() => {
      vi.spyOn(h.store, 'usage').mockImplementation((filter) => (filter.taskId === undefined ? usage(filter) : err(new Error('ledger unavailable'))));
      return Promise.resolve(ok(lease));
    });
    const runner = createTaskRunner({ ...options, nobodyAsked: () => o.nobody, commandsUnasked: (by) => by.open !== true && o.nobody });
    try {
      const asked = await answerInWorker({ ...h, runner })('which CLI does this route run?', { mode: 'investigate' });
      const row = h.store.task('1');
      return { lines: h.seen.flatMap((e) => (e.type === 'task.started' ? [e.reason] : [])), ran: asked.ok, turns: turns.length, row: row.ok ? row.value : null };
    } finally {
      h.store.close();
      // A second run in one test spies `daemonGit` again: over its own spy it would call itself.
      vi.restoreAllMocks();
    }
  };

  it('says nothing more and holds nothing on a version its route was tested on, with nobody asked', async () => {
    const tested = await startOn({ bin: '/cli/codex', version: '0.160.0', nobody: true });
    expect(tested).toMatchObject({ ran: true, turns: 1 });
    expect(tested.lines).toHaveLength(1);
    expect(tested.lines).toEqual((await startOn({ bin: '', version: PAST, nobody: true })).lines);
    expect(tested.lines[0]).not.toContain('tested on');
  });

  it('runs where someone can answer, and says once that a newer version is untested', async () => {
    const { lines: [line, ...more], ran, turns } = await startOn({ bin: '/cli/codex', version: PAST, nobody: false });
    expect({ ran, turns, more }).toEqual({ ran: true, turns: 1, more: [] });
    expect(line?.split(' · ').filter((part) => part === UNTESTED)).toHaveLength(1);
    expect(line?.endsWith(` · ${UNTESTED}`)).toBe(true);
  });

  // 2026-12-02: four tasks were held here by a check that could not start ("this repo tracks no file the check could
  // use"). A check that proved nothing is a note on the start line; only a control that did not hold holds a task.
  it('runs where nobody is asked and the check of its version could not start, saying so once on its start line', async () => {
    const { lines: [line, ...more], ran, turns } = await startOn({ bin: '/cli/codex', version: PAST, nobody: true });
    expect({ ran, turns, more }).toEqual({ ran: true, turns: 1, more: [] });
    expect(line).toContain(` · ${UNTESTED} · Briefy’s own check of this version proved nothing either way: the check could not start: `);
  });

  // …and a control that did not hold still holds the start before its first turn, the row paused and saying why.
  it('holds a start where nobody is asked on a version whose control did not hold in Briefy’s own check', async () => {
    const held = await startOn({ bin: '/cli/codex', version: PAST, nobody: true, broken: 'a command wrote outside its sandbox' });
    expect(held).toMatchObject({ lines: [], ran: false, turns: 0, row: { state: 'paused' } });
    expect(held.row?.summary).toContain('Briefy’s own check of this version did not pass: a command wrote outside its sandbox');
  });

  it('starts a worker with no sandbox on that version, whose sandbox check is none of its own', async () => {
    const { lines: [line], ran, turns } = await startOn({ bin: '/cli/codex', version: PAST, nobody: true, open: true, broken: 'a command wrote outside its sandbox' });
    expect({ ran, turns }).toEqual({ ran: true, turns: 1 });
    expect(line?.endsWith(` · ${UNTESTED}`)).toBe(true);
  });

  // Every start refused before its first turn ends one way: the row says paused and why, never `queued` with nothing —
  // in the gate's own words for the same fault (`spend.ts allowanceUnavailable`).
  it('holds a start whose spend history is lost after admission the same way, its reason on the row', async () => {
    const held = await startOn({ bin: '/cli/codex', version: '0.160.0', nobody: false, unread: true });
    expect(held).toMatchObject({ lines: [], ran: false, turns: 0, row: { state: 'paused' } });
    expect(pausedBy(held.row?.summary ?? '')).toBe('spend allowance unavailable: ledger unavailable; restore readable, complete usage before resuming');
  });
});
