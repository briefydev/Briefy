// E171's board phase: the drive tests' real mount at 200×50, with input/reduction through flush's completed paint.
// No process, store or second client harness is stood up here; the sidebar workload keeps its original setup.
import { summarize, type Summary } from '../../core/stats.js';
import { sleep } from '../../core/time.js';
import { askedFor, click, findText, mount, paintedAt, settle, type Mounted } from '../../engine/drive-fixture.js';
import type { Client } from '../../engine/loop.js';
import { attachParams, type BoardRow } from '../../core/rpc.js';
import { boardRow } from '../board-fixture.js';
import { recordRetention, type RetentionRecorder, type RetentionRun } from '../e91/retention.js';
import { until } from '../e91/stand.js';
import { showsRepo } from './click.js';

const DOWN = '\u001b[B';
const UP = '\u001b[A';
const SAMPLES = 100;
const WARM_UP = 20;
export const BOARD_SIZE = { cols: 200, rows: 50 };
const BASELINE_HISTORY = 30;
const HISTORY = 2_000;
const LARGE_HISTORY = 20_000;
export const BOARD_HISTORIES = [BASELINE_HISTORY, HISTORY, LARGE_HISTORY];
const READ_AHEAD_MS = 200;
const OPEN_READS = ['task.hunks', 'task.events', 'task.timeline'];
const HALF = 2;
const PAINT_WAIT_MS = 10_000;
const PROJECTS = ['/r/triage', '/r/other'] as const;
const DRIVE_HOURS = 3;
const HOUR_MS = 3_600_000;
const DRIVE_PAUSE_MS = 250;
const SNAPSHOT_DRAIN_MS = 30_000;

type Switching = { readonly worker: boolean; readonly next: Summary; readonly previous: Summary; readonly click: Summary };
type BoardDrive = { readonly directory: string; readonly turns: number; readonly events: number };
type Recording = { readonly run: RetentionRun; readonly started: (recorder: RetentionRecorder) => void };
export type BoardReading = { readonly tasks: number; readonly down: Summary; readonly row: Summary; readonly wheel: Summary; readonly selection: Summary; readonly project: Summary; readonly tabs: readonly Switching[]; readonly calls: readonly string[]; readonly drive?: BoardDrive };
export type BoardScale = { readonly readings: readonly BoardReading[]; readonly ok: boolean };

/** The detail identifies the selected task even when it has scrolled out of the list window. */
const lit = (app: Client): string | null => /#(\d+) · raw-op/u.exec(app.frame().join('\n'))?.[1] ?? null;

const noSlower = (before: Summary, after: Summary): boolean => after.p50 <= before.p50 && after.p95 <= before.p95;
/** No fraction of growth passes; absolute targets still need a quiet real terminal before merge. */
export const boardWithin = (before: BoardReading, after: BoardReading): boolean =>
  before.calls.length === 0 && after.calls.length === 0
  && (['down', 'row', 'wheel', 'selection', 'project'] as const).every((via) => noSlower(before[via], after[via]))
  && before.tabs.length === HALF && after.tabs.length === before.tabs.length
  && after.tabs.every((tab, i) => {
    const base = before.tabs[i];
    return tab.worker === base?.worker && (['next', 'previous', 'click'] as const).every((via) => noSlower(base[via], tab[via]));
  });

const LABELS = ['Board', 'Changes', 'Review', 'Checks'];
const tabAt = (m: Mounted, label: string): { readonly x: number; readonly y: number } => {
  const rows = m.app.frame();
  const y = rows.findIndex((r) => r.includes('Board') && r.includes('Changes'));
  const x = rows[y]?.indexOf(label) ?? -1;
  if (x < 0) throw new Error(`board tab ${label} was not drawn`);
  return { x, y };
};
const tabSwitches = (m: Mounted, press: (bytes: string) => void, sample: (via: 'next' | 'previous' | 'click', ms: number) => void): void => {
  for (const via of ['next', 'previous', 'click'] as const) {
    for (let step = 1; step <= LABELS.length; step += 1) {
      const index = (via === 'previous' ? LABELS.length - step : step) % LABELS.length;
      const label = LABELS[index] ?? 'Board';
      const at = tabAt(m, label);
      const since = performance.now();
      if (via === 'click') click(m, at.x + Math.floor(label.length / HALF), at.y + 1);
      else press(via === 'next' ? ']' : '[');
      const ms = performance.now() - since;
      // The chosen tab's underline is the panels' own continuous edge (2026-11-11), `─` where it was `▔`.
      if (m.app.frame()[at.y + 1]?.[at.x] !== '─') throw new Error(`${via} did not paint ${label}`);
      sample(via, ms);
    }
  }
};
const sampleTurn = async (i: number, phase: string, progress: (stage: string) => void): Promise<void> => {
  if ((i + 1) % WARM_UP === 0) progress(`${phase} ${String(Math.max(0, i + 1 - WARM_UP))}/${String(SAMPLES)}`);
  // Inputs arrive on separate turns, outside the timed samples.
  await sleep(0);
};
const measureTabs = async (m: Mounted, press: (bytes: string) => void, calls: string[], progress: (stage: string) => void): Promise<readonly Switching[]> => {
  press('\r');
  await sleep(READ_AHEAD_MS);
  const tabs: Switching[] = [];
  for (const worker of [false, true]) {
    press('\u0001'); press(worker ? '1' : '0');
    const boardTab = tabAt(m, 'Board');
    click(m, boardTab.x, boardTab.y);
    tabSwitches(m, press, () => undefined);
    await settle();
    const before = m.fake.asked.length;
    const samples: Record<'next' | 'previous' | 'click', number[]> = { next: [], previous: [], click: [] };
    for (let i = 0; i < WARM_UP + SAMPLES; i += 1) {
      tabSwitches(m, press, (via, ms) => { if (i >= WARM_UP) samples[via].push(ms); });
      m.term.written.length = 0;
      await sampleTurn(i, `${worker ? 'worker' : 'Briefy'} tabs`, progress);
    }
    calls.push(...m.fake.asked.slice(before).map((a) => a.method));
    tabs.push({ worker, next: summarize(samples.next), previous: summarize(samples.previous), click: summarize(samples.click) });
  }
  return tabs;
};
const answerBoard = (method: string): unknown => method === 'repo.state' ? { branch: 'main', dirty: [], moreDirty: 0, commits: [], ahead: null }
  : method === 'task.hunks' ? { hunks: [] } : ['prs.list', 'task.events', 'task.timeline'].includes(method) ? [] : null;

/** Both projects carry the same load; switches use the client's real attachment reads. */
const mountBoard = (board: readonly BoardRow[]): Mounted => {
  let here: string = PROJECTS[0];
  return mount({ board, size: BOARD_SIZE,
    repos: () => PROJECTS.map((repo) => ({ repo, name: repo.slice('/r/'.length), attached: repo === here, tasks: board.length, counts: {}, branch: 'main' })),
    answer: (method, params) => {
      if (method === 'repo.attach') {
        const { cwd } = attachParams.parse(params);
        if (!PROJECTS.some((repo) => repo === cwd)) throw new Error(`unknown board project: ${cwd}`);
        here = cwd;
        return { repo: here, folder: here, candidate: 'fake:model', adapters: [], terminals: [] };
      }
      if (method === 'status') return { candidate: 'fake:model', prefixHash: '', busy: false, pending: [] };
      if (method === 'board.list') return board;
      if (method === 'transcript.tail') return [];
      return method === 'profile.get' ? 'auto-edits' : answerBoard(method);
    },
  });
};

const inputTurn = (m: Mounted, press: (bytes: string) => void): { readonly wheel: number; readonly selection: number } => {
  const first = findText(m, 'task 1:');
  const before = m.app.frame().join('\n');
  const since = performance.now();
  press(`\u001b[<65;${String(first.col + 1)};${String(first.row + 1)}M`);
  const wheelMs = performance.now() - since;
  if (m.app.frame().join('\n') === before || lit(m.app) !== '1') throw new Error('board wheel did not scroll independently of selection');
  press(`\u001b[<64;${String(first.col + 1)};${String(first.row + 1)}M`);
  const second = findText(m, 'task 2:');
  const at = performance.now();
  click(m, second.col, second.row);
  const selectionMs = performance.now() - at;
  if (lit(m.app) !== '2') throw new Error('board row click did not paint task 2');
  click(m, first.col, first.row);
  if (lit(m.app) !== '1') throw new Error('board row click did not restore task 1');
  return { wheel: wheelMs, selection: selectionMs };
};
const measureInputs = async (m: Mounted, press: (bytes: string) => void, progress: (stage: string) => void): Promise<Pick<BoardReading, 'wheel' | 'selection'>> => {
  const wheel: number[] = [], selection: number[] = [];
  for (let i = 0; i < WARM_UP + SAMPLES; i += 1) {
    const ms = inputTurn(m, press);
    if (i >= WARM_UP) { wheel.push(ms.wheel); selection.push(ms.selection); }
    m.term.written.length = 0;
    await sampleTurn(i, 'wheel/selection', progress);
  }
  return { wheel: summarize(wheel), selection: summarize(selection) };
};

const projectTurn = async (m: Mounted, i: number): Promise<number> => {
  const repo = PROJECTS[(i + 1) % PROJECTS.length];
  if (repo === undefined) throw new Error('no board project to switch to');
  const name = repo.slice('/r/'.length);
  const target = findText(m, ` ${name}`);
  const completed = paintedAt(m, (rows) => showsRepo(rows, name), PAINT_WAIT_MS);
  const since = performance.now();
  click(m, target.col, target.row);
  await completed;
  return performance.now() - since;
};
const measureProjects = async (m: Mounted, press: (bytes: string) => void, progress: (stage: string) => void): Promise<Summary> => {
  press('\u0001'); press('0');
  const samples: number[] = [];
  for (let i = 0; i < WARM_UP + SAMPLES; i += 1) {
    const ms = await projectTurn(m, i);
    if (i >= WARM_UP) samples.push(ms);
    m.term.written.length = 0;
    await sampleTurn(i, 'project', progress);
  }
  return summarize(samples);
};

/** Restore the board and retire harness output/call history before recording or another turn. */
const readyBoard = (m: Mounted, press: (bytes: string) => void): void => {
  const tab = tabAt(m, 'Board');
  click(m, tab.x, tab.y);
  press(UP);
  m.term.written.length = 0;
  m.fake.asked.length = 0;
  m.fake.calls.length = 0;
};
/** Reuse the measured inputs for real elapsed hours, rotating row events across the full task load.
 *  Only current rows and scalar totals survive a turn; the recorder streams samples and runtime heaps. */
const driveBoard = async (m: Mounted, board: BoardRow[], press: (bytes: string) => void, recording: Recording): Promise<BoardDrive> => {
  readyBoard(m, press);
  const recorder = await recordRetention({ ...recording.run, workload: { ...recording.run.workload,
    kind: 'board-input-project', tasks: board.length, projects: PROJECTS.length, durationHours: DRIVE_HOURS,
    betweenTurnsMs: DRIVE_PAUSE_MS, size: BOARD_SIZE, boundary: 'real client with simulated terminal and wire' } });
  recording.started(recorder);
  const began = performance.now();
  let turns = 0;
  while (performance.now() - began < DRIVE_HOURS * HOUR_MS) {
    recorder.check();
    inputTurn(m, press);
    const index = turns % board.length;
    const previous = board[index];
    const repo = PROJECTS[turns % PROJECTS.length];
    if (previous === undefined || repo === undefined) throw new Error('the board drive has no task or project to update');
    const at = Date.now();
    const row = { ...previous, lastAction: `board drive ${String(turns)}`, updatedAt: at };
    board[index] = row;
    m.fake.emit({ type: 'task.row', taskId: row.id, row, seq: WARM_UP + SAMPLES + turns + 1, at, repo });
    m.app.flush();
    await projectTurn(m, turns);
    // Attachment restores that project's focus; select the board through its tab before the next wheel.
    readyBoard(m, press);
    turns += 1;
    await sleep(DRIVE_PAUSE_MS);
  }
  // Let the recorder's last scheduled checkpoint finish before releasing the mount.
  await sleep(SNAPSHOT_DRAIN_MS);
  recorder.check();
  return { directory: recording.run.directory, turns, events: turns };
};

const boardAt = async (tasks: number, progress: (stage: string) => void, recording?: Recording): Promise<BoardReading> => {
  const now = Date.now();
  const board = Array.from({ length: tasks }, (_, i) => ({ ...boardRow(i, 'running'), at: now, updatedAt: now }));
  progress('mounting');
  const m = mountBoard(board);
  progress('mounted');
  const press = (bytes: string): void => { m.term.feed(bytes); m.app.flush(); };
  try {
    m.app.flush();
    await settle();
    press('\t');
    await sleep(READ_AHEAD_MS);
    // The selected task's detail is read once as the board opens; on a loaded runner it landed in the samples' calls.
    if (!await until(() => OPEN_READS.every((method) => askedFor(m, method).length > 0))) {
      throw new Error(`the board never read its selected detail (${OPEN_READS.filter((method) => askedFor(m, method).length === 0).join(', ')}):\n${m.app.frame().join('\n')}`);
    }
    progress('ready');
    const asked = m.fake.asked.length;
    const first = board[0];
    if (first === undefined) throw new Error('the board fixture is empty');
    const down: number[] = [], row: number[] = [];
    for (let i = 0; i < WARM_UP + SAMPLES; i += 1) {
      const at = performance.now();
      press(DOWN);
      const keyMs = performance.now() - at;
      if (lit(m.app) !== '2') throw new Error('board ↓ did not paint task 2');
      press(UP);
      const changed = { ...first, lastAction: `reading src/module-${String(i)}.ts`, updatedAt: now + i };
      const since = performance.now();
      m.fake.emit({ type: 'task.row', taskId: changed.id, row: changed, seq: i + 1, at: now + i, repo: '/r/triage' });
      m.app.flush();
      const rowMs = performance.now() - since;
      // A persisted row acknowledges the worker; it must keep the finer action already drawn from events.
      if (lit(m.app) !== first.id || !m.app.frame().some((r) => r.includes(first.lastAction))) throw new Error('task.row lost the selected task action');
      if (i >= WARM_UP) { down.push(keyMs); row.push(rowMs); }
      // The terminal is a write-through sink, not an ever-growing ANSI archive.
      m.term.written.length = 0;
      await sampleTurn(i, 'sample', progress);
    }
    const inputs = await measureInputs(m, press, progress);
    const calls = m.fake.asked.slice(asked).map((a) => a.method);
    // Open the worker outside the samples; each tab must measure held content on both cockpit tabs.
    const tabs = await measureTabs(m, press, calls, progress);
    // Attachment RPCs belong to project switching, outside the held-input zero-call gate above.
    const project = await measureProjects(m, press, progress);
    const drive = recording === undefined ? {} : { drive: await driveBoard(m, board, press, recording) };
    // The fake wire records every call: frames, arrows and tab switches need no daemon round trip.
    return { tasks, down: summarize(down), row: summarize(row), ...inputs, project, tabs, calls, ...drive };
  } finally { m.app.quit(); }
};

/** E171 runs this beside render-100, before its process workload; render100 remains synchronous for E15.
 *  The scale runner requests a three-hour retention drive on the largest warmed mount. */
export const boardScale = async (record: (r: BoardReading) => void = () => undefined, progress: (tasks: number, stage: string) => void = () => undefined, retention?: RetentionRun): Promise<BoardScale> => {
  const readings: BoardReading[] = [];
  const evidence: { recorder: RetentionRecorder | null } = { recorder: null };
  const recording = retention === undefined ? undefined : { run: retention, started: (recorder: RetentionRecorder): void => { evidence.recorder = recorder; } };
  try {
    for (const tasks of BOARD_HISTORIES) {
      const r = await boardAt(tasks, (stage) => { progress(tasks, stage); }, tasks === LARGE_HISTORY ? recording : undefined);
      record(r);
      readings.push(r);
    }
  } finally {
    // boardAt has quit and released the client before the cleanup heap is collected.
    await evidence.recorder?.stop();
  }
  return { readings, ok: readings.slice(1).every((after, i) => {
    const before = readings[i];
    return before !== undefined && boardWithin(before, after);
  }) };
};
