// E155 — a room's keystroke, key to screen (rooms P1a, task row 1; reference performance.md R10, "a latency gate").
// The owner's words: "smooth ui transition with superpowerfull performance". What a person feels in a room is the
// time from a key to its echo on the pane, set against the same program on a bare terminal; research put Briefy at
// 79 ms added idle (two trailing 33 ms timers) and 165 KB per update (the whole screen and its scrollback).
//
// Two processes, as a person has them: the daemon half is `room.ts` — Briefy's own pty worker, jail, interpreter,
// frame tick, `serve` and `fanOut` — and this process is the client half: Briefy's own `connect`, the pane's own
// fetch (`screenFetch`: `task.frame`, one in flight, merged onto the copy) and the pane's own inking
// (`vendorRows`), then the painter's next turn. "Rows ready" is the moment the echoed glyph is in the rows the
// next paint draws; the paint itself is E36's and E91's gate. A key is typed every 80–200 ms, a typist's pace.
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ROOM_LATENCY, UI, WORKER } from '../../core/budgets.js';
import { emptyExtra, type Extra } from '../../ui/live.js';
import type { ScreenView } from '../../core/rpc.js';
import { err } from '../../core/result.js';
import { onRuntime } from '../../core/runtime.js';
import { sleep } from '../../core/time.js';
import { connect, type Client } from '../../ui/client.js';
import { vendorRows } from '../../ui/screens/vendor-ink.js';
import { screenFetch } from '../../engine/screen-fetch.js';
import { spawnPty } from '../../workers/pty.js';
import { workerEnv } from '../../workers/env.js';
import { jailedAt, tempDir, until } from '../../workers/fixture.js';
import { caseGroup, held, OK_COLUMN, runEval, summarize, write, type Checks } from '../kit.js';
import { FLOOD_AFTER_MS, programSource, ROOM, sizedAs, TASK, type Load } from './program.js';

const ROOM_TS = join(import.meta.dirname, 'room.ts');
const GLYPHS = 'αβγδεζηθικλμνξοπρστυφχψω';
const KEYS = 60;
const PACE_MS = 80;
const PACE_SPREAD_MS = 120;
const ECHO_WAIT_MS = 3000;
const BOOT_MS = 20_000;
/** The flood's own keys: fewer, since each may wait behind a screen the daemon is still reading. */
const FLOOD_KEYS = 20;
const DECIMALS = 1;
/** How long a room is given to close on SIGTERM before it is killed. */
const STOP_MS = 2000;
const RESIZES = 20;
/** What a resize goes between: a smaller pane, and the room's own. */
const SIZES = [{ cols: 120, rows: 40 }, ROOM] as const;

type Sample = { readonly ms: number; readonly bytes: number };
type Round = { readonly echoes: readonly Sample[]; readonly keyCalls: readonly number[]; readonly lost: number };

const fmt = (ms: number): string => ms.toFixed(DECIMALS);
/** A prime step through the spread, so the gaps between keys cover it rather than repeat. */
const PACE_STEP = 37;
const paced = (i: number): number => PACE_MS + ((i * PACE_STEP) % PACE_SPREAD_MS);
const count = (view: ScreenView | undefined, glyph: string): number => (view === undefined ? 0 : view.rows.reduce((n, row) => n + row.reduce((m, run) => m + run.t.split(glyph).length - 1, 0), 0));

/** True once `arm`'s callback is called, false if `ms` pass first: an echo, or a ready line, waited for. */
const heard = (ms: number, arm: (done: () => void) => void): Promise<boolean> =>
  new Promise((resolve) => {
    arm(() => {
      resolve(true);
    });
    setTimeout(() => {
      resolve(false);
    }, ms);
  });

/** The program on a bare pty (the same jail, the same pty): the echo a native terminal gets. */
const native = async (program: string, cwd: string): Promise<readonly number[]> => {
  let seen = '';
  let echo: { readonly glyph: string; readonly done: () => void } | null = null;
  const pty = spawnPty({ file: process.execPath, args: [program], cwd, env: { ...workerEnv(), TERM: 'xterm-256color' }, jail: jailedAt(cwd), size: ROOM, onData: (bytes) => {
    seen += bytes;
    if (echo !== null && bytes.includes(echo.glyph)) echo.done();
  }, onExit: () => undefined });
  if (!pty.ok) throw new Error(pty.error);
  await until(() => seen.length > 0, BOOT_MS);
  await sleep(PACE_SPREAD_MS);
  const out: number[] = [];
  for (let i = 0; i < KEYS; i += 1) {
    const glyph = GLYPHS[i % GLYPHS.length] ?? 'x';
    const t0 = performance.now();
    // Timed on the bytes themselves, not on a poll: the bare number is well under a millisecond.
    const echoed = heard(ECHO_WAIT_MS, (done) => {
      echo = { glyph, done };
    });
    pty.value.write(glyph);
    if (await echoed) out.push(performance.now() - t0);
    echo = null;
    await sleep(paced(i));
  }
  await pty.value.kill();
  return out;
};

/** The room: the daemon half in its own process, and this process's pane on it, driven by `drive`. */
const room = async <T>(load: Load, drive: (pane: Pane) => Promise<T>): Promise<T> => {
  const dir = await tempDir();
  const program = join(dir, 'program.cjs');
  writeFileSync(program, programSource(load));
  const socket = join(dir, 'room.sock');
  const cmd = onRuntime(ROOM_TS, [socket, program, dir]);
  const child: ChildProcess = spawn(cmd.file, [...cmd.args], { env: cmd.env, stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout ?? process.stdin });
  try {
    const ready = await heard(BOOT_MS, (done) => {
      lines.once('line', (line) => {
        if (line.startsWith('ready')) done();
      });
    });
    const c = ready ? await connect(socket) : err('it never said it was ready');
    if (!c.ok) throw new Error(`the room did not open: ${c.error}`);
    const pane = await paneOn(c.value);
    try {
      return await drive(pane);
    } finally {
      c.value.close();
    }
  } finally {
    lines.close();
    // A room still flooding may not get to its own SIGTERM handler for seconds: it is asked, then told. Its
    // program goes with it — the pty's watchdog ends the program once its parent is gone (`workers/pty.ts`).
    child.kill('SIGTERM');
    const gone = await until(() => child.exitCode !== null || child.signalCode !== null, STOP_MS);
    if (!gone) child.kill('SIGKILL');
  }
};

/** This process's pane on the room: the pane's own fetch and inking, the bytes its frames cost, and a wait for the
 *  first paint that shows what `check` looks for. */
type Pane = {
  readonly client: Client;
  readonly view: () => ScreenView | undefined;
  readonly cost: { bytes: number };
  readonly shows: (check: (view: ScreenView | undefined) => boolean, ms: number) => Promise<boolean>;
};

const paneOn = async (client: Client): Promise<Pane> => {
  let extra: Extra = emptyExtra;
  const cost = { bytes: 0 };
  let waiting: { readonly check: (view: ScreenView | undefined) => boolean; readonly done: () => void } | null = null;
  const counting: Pick<Client, 'call'> = {
    call: (method, params) =>
      client.call(method, params).then((r) => {
        if (method === 'task.frame' && r.ok) cost.bytes += JSON.stringify(r.value).length;
        return r;
      }),
  };
  const fetch = screenFetch({ extra: () => extra, setExtra: (f) => { extra = f(extra); } }, {
    client: counting,
    wanted: () => true,
    copy: () => undefined,
    changed: () => {
      const view = extra.screens[TASK];
      if (view !== undefined) vendorRows(view, UI.streamLines);
      // The painter's own schedule: the frame is painted on the next turn of the loop.
      setTimeout(() => {
        if (waiting?.check(extra.screens[TASK]) === true) waiting.done();
      }, 0);
    },
  });
  client.onEvent((e) => {
    if (e.type === 'worker.screen') fetch(TASK);
  });
  fetch(TASK);
  // Driven over the screen the program filled — its rows and all the scrollback a pane keeps — as a person types
  // once the room shows its program. A key typed while that fill still crosses times the fill: the rows held back
  // while it floods come whole once it calms, and the terminals' thread takes a moment to start.
  await until(() => (extra.screens[TASK]?.at?.kept ?? 0) >= WORKER.scrollbackRows, BOOT_MS);
  return {
    client,
    cost,
    view: () => extra.screens[TASK],
    shows: async (check, ms) => {
      const seen = await heard(ms, (done) => {
        waiting = { check, done };
      });
      waiting = null;
      return seen;
    },
  };
};

/** Keys typed into the room one at a time, each timed to the rows its echo is in, with the frames' bytes it cost. */
const typed = (keys: number, after: number) => async (pane: Pane): Promise<Round> => {
  await sleep(PACE_SPREAD_MS + after);
  const echoes: Sample[] = [];
  const keyCalls: number[] = [];
  let lost = 0;
  for (let i = 0; i < keys; i += 1) {
    const glyph = GLYPHS[i % GLYPHS.length] ?? 'x';
    pane.cost.bytes = 0;
    const t0 = performance.now();
    const before = count(pane.view(), glyph);
    const echoed = pane.shows((view) => count(view, glyph) > before, ECHO_WAIT_MS);
    void pane.client.call('task.keys', { taskId: TASK, bytes: glyph }).then(() => keyCalls.push(performance.now() - t0));
    if (await echoed) echoes.push({ ms: performance.now() - t0, bytes: pane.cost.bytes });
    else lost += 1;
    await sleep(paced(i));
  }
  return { echoes, keyCalls, lost };
};

/** The pane's screen rows — the grid, not the scrollback above it — as text. */
const gridText = (view: ScreenView): string => view.rows.slice(-view.size.rows).map((row) => row.map((run) => run.t).join('')).join('\n');

/** Resizes, each timed from the call to the first paint of the program's own drawing at the new size (task row 15). */
const resized = async (pane: Pane): Promise<readonly number[]> => {
  await sleep(PACE_SPREAD_MS);
  const took: number[] = [];
  for (let i = 0; i < RESIZES; i += 1) {
    const size = SIZES[i % SIZES.length] ?? ROOM;
    const t0 = performance.now();
    const drawn = pane.shows((view) => view?.size.cols === size.cols && view.size.rows === size.rows && gridText(view).includes(sizedAs(size)), ECHO_WAIT_MS);
    void pane.client.call('task.resize', { taskId: TASK, ...size });
    if (await drawn) took.push(performance.now() - t0);
    await sleep(paced(i));
  }
  return took;
};

/** The echo's added time over the bare terminal's, idle or under a stream, held to the budget. */
const echoCase = (load: Load) => async (): Promise<Checks & { readonly ok: boolean }> => {
  const dir = await tempDir();
  const program = join(dir, 'native.cjs');
  writeFileSync(program, programSource(load));
  const bare = summarize(await native(program, dir));
  const r = await room(load, typed(KEYS, 0));
  const ms = summarize(r.echoes.map((e) => e.ms));
  const kb = summarize(r.echoes.map((e) => e.bytes));
  const added = { p50: ms.p50 - bare.p50, p95: ms.p95 - bare.p95 };
  write(`  ${load}: key → rows ready p50 ${fmt(ms.p50)} ms, p95 ${fmt(ms.p95)} ms · bare pty p50 ${fmt(bare.p50)}, p95 ${fmt(bare.p95)} · added p50 ${fmt(added.p50)}, p95 ${fmt(added.p95)} · frames per key p50 ${String(Math.round(kb.p50))} B, max ${String(Math.round(kb.max))} B · lost ${String(r.lost)}/${String(KEYS)}`);
  return held([
    [`every key's echo reached the pane (${String(r.echoes.length)}/${String(KEYS)})`, r.lost === 0],
    [`${load}: ${fmt(added.p50)} ms added at the median, within ${String(ROOM_LATENCY.addedP50Ms)}`, added.p50 <= ROOM_LATENCY.addedP50Ms],
    [`${load}: ${fmt(added.p95)} ms added at p95, within ${String(ROOM_LATENCY.addedP95Ms)}`, added.p95 <= ROOM_LATENCY.addedP95Ms],
    ...(load === 'idle' ? [[`an idle key costs ${String(Math.round(kb.p50))} B of frames at the median, within ${String(ROOM_LATENCY.keyBytes)}`, kb.p50 <= ROOM_LATENCY.keyBytes] as const] : []),
  ]);
};

/** Keys under a flood: every call that types one is answered, within `ROOM_LATENCY.floodKeyP95Ms` at p95. The
 *  room's interpreter reads on a thread of its own (task row 3), so a key goes into the program from the daemon's
 *  loop and never waits on the parse: before it, the flood held that loop for 26–68 ms a key on node and 5.9 s on
 *  bun. */
const floodCase = async (): Promise<Checks & { readonly ok: boolean }> => {
  // Every key is typed into the flood, none before it.
  const r = await room('flood', typed(FLOOD_KEYS, FLOOD_AFTER_MS));
  const calls = summarize(r.keyCalls);
  write(`  flood: task.keys p50 ${fmt(calls.p50)} ms, p95 ${fmt(calls.p95)} ms, max ${fmt(calls.max)} ms · echoes seen ${String(r.echoes.length)}/${String(FLOOD_KEYS)}`);
  return held([
    [`under a flood every key's call is answered (${String(calls.n)}/${String(FLOOD_KEYS)})`, calls.n === FLOOD_KEYS],
    [`under a flood a key's call takes ${fmt(calls.p95)} ms at p95, within ${String(ROOM_LATENCY.floodKeyP95Ms)}`, calls.p95 <= ROOM_LATENCY.floodKeyP95Ms],
  ]);
};

/** A resize reaches the pane drawn by the program at its new size on the next frame (task row 15): the size goes out
 *  at once, one `stty` at a time, and no frame is held for the program to finish one it began at the old size. It
 *  took ~0.3 s: a 200 ms settle on the client, then `stty`, then two trailing ticks. */
const resizeCase = async (): Promise<Checks & { readonly ok: boolean }> => {
  const took = await room('resize', resized);
  const ms = summarize(took);
  write(`  resize: call → the program's drawing at its new size on the pane, p50 ${fmt(ms.p50)} ms, p95 ${fmt(ms.p95)} ms, max ${fmt(ms.max)} ms · ${String(took.length)}/${String(RESIZES)} drawn`);
  return held([
    [`every resize reached the pane at its new size, drawn by the program (${String(took.length)}/${String(RESIZES)})`, took.length === RESIZES],
    [`a resize is on the pane, drawn at its new size, in ${fmt(ms.p95)} ms at p95, within ${String(ROOM_LATENCY.resizeP95Ms)}`, ms.p95 <= ROOM_LATENCY.resizeP95Ms],
  ]);
};

const CASES = [
  ['e155-idle', echoCase('idle')],
  ['e155-stream', echoCase('stream')],
  ['e155-flood', floodCase],
  ['e155-resize', resizeCase],
] as const;

await runEval<Checks>({
  id: 'e155',
  casesPath: 'src/evals/sets/e155.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: `gate: a room's key reaches its pane within ${String(ROOM_LATENCY.addedP50Ms)} ms at the median and ${String(ROOM_LATENCY.addedP95Ms)} ms at p95 over a bare terminal, idle and under a stream · ${String(ROOM_LATENCY.keyBytes)} B of frames per key · a key's call within ${String(ROOM_LATENCY.floodKeyP95Ms)} ms at p95 under a flood · a resize drawn at its new size within ${String(ROOM_LATENCY.resizeP95Ms)} ms at p95`,
  run: async () => [await caseGroup('e155', 'room', CASES)],
});
