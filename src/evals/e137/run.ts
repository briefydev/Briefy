// User flow: the daemon is killed under a task, a new client opens, and every screen says paused and `/resume`.
// E137 — **a task a restart paused says so, and says how it carries on** (2026-09-22 drive, row 3).
//
// The drive: `kill -9` on the daemon, then a brand-new client opened minutes later. The store was right —
// `state=paused`, a summary naming `/resume` — and every screen disagreed: the sidebar read `notes-api ·
// working · quiet 4m`, the worker pane drew `⣽ thinking 4m36s` with a live spinner, the status bar read `#4
// working 4m36s · 0k tokens`. The word `paused` and the line `/resume 4` reached no surface at all.
//
// The cause was one missing half of one act: `afterRestart` wrote the row and emitted nothing (R29), so the
// last word any client heard about that task was the `task.started` of the worker that had died with the
// daemon — replayed out of the transcript, drawn as live.
//
// So this eval restarts a **real daemon over a real store**: a first boot runs a task on a worker slow enough
// to still be running, the boot is abandoned without a stop — which is what a SIGKILL leaves — and the second
// boot is the recovery path. What it then reads is what a **brand-new client** reads: `board.list` and
// `transcript.tail` through the daemon's own handlers, seeded and replayed exactly as `engine/session.ts`
// does it. Every surface below is drawn from that one tree.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sleep } from '../../core/time.js';
import { fetchAll } from '../../engine/attach.js';
import { handlersFor } from '../../harness/handlers.js';
import type { Booted } from '../../harness/booted.js';
import { tempRepo } from '../../workers/fixture.js';
import type { Stamped } from '../../core/events.js';
import { reduceTree, restoreTree, type Tree } from '../../ui/tree.js';
import { statusSaid } from '../../ui/status.js';
import { offersOf } from '../../ui/offer.js';
import { liveTasks } from '../../ui/screens/live.js';
import { tasksScreen } from '../../ui/screens/tasks.js';
import { statusRow } from '../../ui/screens/status-row.js';
import { cockpitFrom } from '../../ui/screens/cockpit-live.js';
import { emptyWatched } from '../../ui/screens/live-worker.js';
import { hereRepo } from '../../ui/live.js';
import { paneOnWorker, rowTexts } from '../frame-fixture.js';
import { bootOn, caseGroup, clientOn, held, OK_COLUMN, runEval, runningRows, slowWorker, write, type Checks } from '../kit.js';

const LINE = 'put the limiter on the retry path';
/** Longer than the eval: this worker is still running when the first boot is abandoned. */
const LEG_MS = 60_000;
const SETTLE_MS = 100;
const POLLS = 100;
const NOW = 300_000;
const WINDOW = 200_000;
const WIDE = 160;

type Restarted = { readonly b: Booted; readonly id: string; readonly tree: Tree; readonly replay: readonly Stamped[] };
type Held = Checks & { readonly ok: boolean };

const stateOf = (b: Booted, id: string): { readonly state: string; readonly summary: string } => {
  const rows = b.store.tasks();
  const row = (rows.ok ? rows.value : []).find((r) => r.id === id);
  return { state: row?.state ?? '', summary: row?.summary ?? '' };
};

/** One daemon killed and booted again, and the tree a client that arrives afterwards would hold: the board
 *  first, then the tail over it — `session.ts`'s own two steps, in its own order.
 *
 *  **On a dial that asks.** A folder nobody dialled is on full-auto, switched on (`shadow.ts DEFAULT_PROFILE`, the owner
 *  2026-12-04), and there the restart carries the task on by itself (`restart.ts goOn`): the pause it wrote is lifted
 *  before any client reads it. Every other dial leaves it for the owner's `/resume`, which is what these screens say. */
const ASKS = { dial: 'auto-edits' } as const;
const restarted = async (): Promise<Restarted> => {
  const repo = await tempRepo();
  const db = join(await mkdtemp(join(tmpdir(), 'briefy-e137-')), 'store.sqlite');
  const first = await bootOn(repo, db, [slowWorker(LEG_MS)], ASKS);
  const id = '1';
  first.store.ensureTask(id, LINE, 'implement');
  first.tasks.start(id, LINE, 'implement');
  for (let i = 0; i < POLLS && runningRows(first) === 0; i += 1) await sleep(SETTLE_MS);
  // The daemon dies here: no stop, no cleanup — the store is what a SIGKILL leaves behind.
  const b = await bootOn(repo, db, [slowWorker(LEG_MS)], ASKS);
  const { rows, replay } = await fetchAll(clientOn(handlersFor(b).handlers));
  return { b, id, tree: replay.reduce(reduceTree, restoreTree(rows)), replay };
};

/** One case: what it saw written out under its name, and the checks it made of it. */
const reading = (label: string, saw: string, checks: readonly (readonly [string, boolean])[]): Held => {
  write(`  ${label}:\n${saw.split('\n').map((l) => `    ${l}`).join('\n')}`);
  return held(checks);
};

/** The frame a client would draw with that task's pane in front of it, off the restored tree — with the repo
 *  row a real session starts with (`hereRepo`), because the sidebar's top half is half of what the drive read. */
const frameOf = (r: Restarted): ReturnType<typeof paneOnWorker> => {
  const f = paneOnWorker({ events: r.replay, taskId: r.id, now: NOW, tree: r.tree, diffOff: true });
  return { ...f, extra: { ...f.extra, repos: hereRepo(f.repoPath) } };
};

// ── 1. the row and the news are one act ─────────────────────────────────────────────────────────────────────

const announcesIt = (r: Restarted): Held => {
  const row = stateOf(r.b, r.id);
  const said = r.replay.filter((e) => e.type === 'task.paused');
  const pause = said.at(0);
  return reading('the store and the stream', `row: ${row.state} · ${row.summary}\nsaid: ${said.length === 0 ? '(nothing)' : JSON.stringify(pause)}`, [
    ['the row a restart found running is paused', row.state === 'paused'],
    ['…and its summary names the command that carries on', row.summary === `paused by a restart — /resume ${r.id}`],
    ['the pause is announced, not only written (R29)', pause?.type === 'task.paused'],
    ['…with the two halves every surface builds its sentence from', pause?.type === 'task.paused' && pause.why === 'by a restart' && pause.lift === `/resume ${r.id}`],
    ['…once, not once per row it walked', said.length === 1],
    ['and a client that arrives later hears it out of the transcript', r.tree.tasks[r.id]?.state === 'paused'],
  ]);
};

// ── 2. the status bar ───────────────────────────────────────────────────────────────────────────────────────

const theBarSaysIt = (r: Restarted): Held => {
  const said = statusSaid(frameOf(r).status);
  return reading('the status bar', said, [
    ['the bar names the task as paused', said.includes(`#${r.id} paused`)],
    ['…and offers the one line that lifts it', said.includes(`/resume ${r.id}`)],
    ['and it no longer reads `working`, which it did for four and a half minutes', !said.includes('working')],
    ['nor `done`, which is what its dead worker would have made of it', !said.includes('done')],
  ]);
};

// ── 3. the sidebar ──────────────────────────────────────────────────────────────────────────────────────────

const theSidebarSaysIt = (r: Restarted): Held => {
  const view = cockpitFrom(frameOf(r));
  const crew = view.sidebar.workers.map((w) => `${w.tab} ${w.state} · ${w.label}`);
  const repos = view.sidebar.repos.map((repo) => `${repo.name} ${repo.state}`);
  return reading('the sidebar', [...repos, ...crew].join('\n'), [
    ['the crew row wears the word', view.sidebar.workers.some((w) => w.taskId === r.id && w.state === 'paused')],
    ['no row on it still reads `working`', !view.sidebar.workers.some((w) => w.state === 'working')],
    ['the repo row is not idle either — a task waiting on you is news about the repo', view.sidebar.repos.some((repo) => repo.state === 'paused')],
    ['…and no longer `working`, which is what the drive read', !view.sidebar.repos.some((repo) => repo.state === 'working')],
  ]);
};

// ── 4. the pane, the board row, and the next move ───────────────────────────────────────────────────────────

const SPINNER = /[✢✳✶✻]/u;

const theRestSaysIt = (r: Restarted): Held => {
  const f = frameOf(r);
  const pane = statusRow({ tree: r.tree, taskId: r.id, watched: emptyWatched, now: NOW, windowTokens: WINDOW, waiting: null, still: true, to: WIDE }).map((cell) => cell.text).join('');
  const board = rowTexts(tasksScreen(liveTasks(f.live))).filter((line) => line.includes(`#${r.id}`)).join('\n');
  const chips = offersOf({ reply: `#${r.id} stopped when the daemon did`, said: '', tasks: [{ taskId: r.id, state: r.tree.tasks[r.id]?.state ?? '', paused: false }], selected: r.id });
  return reading('the pane, the board row and the chips', `pane:  ${pane}\nboard: ${board}\nchips: ${chips.map((c) => `[${c.key}] ${c.label} → ${c.line}`).join(' · ')}`, [
    ['the pane says the pause in the words the row carries', pane.includes(`paused by a restart — /resume ${r.id}`)],
    ['…and draws no spinner over a worker that is gone', !SPINNER.test(pane)],
    ['the board row says it in the middle column, where the adapter it can no longer reach used to be', board.includes('paused by a restart')],
    ['and the next move offered is the one that carries it on', chips.some((c) => c.line === `/resume ${r.id}`)],
  ]);
};

await runEval<Checks>({
  id: 'e137',
  casesPath: 'src/evals/sets/e137.jsonl',
  defaultLimit: 4,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: 'gate: a restart announces the pause it writes, and a client that attaches afterwards reads `paused` and `/resume <id>` on the bar, the sidebar, the worker pane, the board row and the chips — never `working`',
  run: async () => {
    const r = await restarted();
    const group = await caseGroup('e137', 'restart-paused', [
      ['e137-01 the restart announces what it wrote', () => announcesIt(r)],
      ['e137-02 the status bar', () => theBarSaysIt(r)],
      ['e137-03 the sidebar', () => theSidebarSaysIt(r)],
      ['e137-04 the pane, the board row and the next move', () => theRestSaysIt(r)],
    ]);
    await r.b.stop();
    return [group];
  },
});
