// E72 — the PTY in the jail (M17 17.2, plan.md 7.8 D3): a program on a real terminal inside the boundary, driven
// exactly as the vendor CLI is — the same pty, the same hooks, the same log and report files — with the
// stand-in in `vendor.ts` where the CLI would be, so the gate holds with no login (R22). Judged in code: the
// cells it painted are where it painted them; a tool call is a card before its effect and a denied one leaves
// nothing; an escape the card allowed is refused by the jail; the turn ends on the stop hook with the report
// from the file and the tokens from the log; a typed checkpoint request comes back as a checkpoint; escape
// reaches the program; close takes the whole process group.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blank, cellAt, CONTINUATION, renderGrid, type Cell, type Grid } from '../../core/cell.js';
import { createBus } from '../../core/events.js';
import { paths } from '../../core/paths.js';
import type { ScreenView } from '../../core/rpc.js';
import { cellsIn } from '../../core/width.js';
import type { Decision, PermissionRequest, Worker, WorkerEvent } from '../../workers/adapter.js';
import { workerEnv } from '../../workers/env.js';
import { tempRepo, until } from '../../workers/fixture.js';
import { hookSettings } from '../../workers/hooks.js';
import { detectedJail } from '../../workers/jail.js';
import { answersFor } from '../../workers/vendor-home.js';
import { ptyWorker } from '../../workers/pty-worker.js';
import { SCRIPTED } from '../scripted.js';
import { OK_COLUMN, allPass, reportChecks, runEval, sampleOf, spawnBase, type EvalCase, type Sample } from '../kit.js';

type Metrics = { readonly passed: number; readonly checks: number };
type Check = readonly [string, boolean];

const VENDOR = fileURLToPath(new URL('./vendor.ts', import.meta.url));
const PROBE = join(homedir(), 'briefy-e72-probe');
const TURN_MS = 30_000;
const INTERRUPT_MS = 3000;
const BOOT_MS = 20_000;
/** Where the stand-in paints (vendor.ts), 0-based: the inked word, the wide glyph, the ground, the region, the prompt, its note. */
const AT = { abcRow: 1, abcCol: 4, wideRow: 2, groundRow: 3, regionRow: 4, promptRow: 9, noteRow: 11 } as const;
const REGION_ROWS = ['l2', 'l3', 'l4'];
const GROUND = '#0a141e';
/** What the stand-in writes to its session log per turn, and what that adds up to as context. */
const LOG_USAGE = { input: 3, output: 20, cacheRead: 1000, cacheWrite: 50 } as const;
const LOG_CONTEXT = LOG_USAGE.input + LOG_USAGE.cacheRead + LOG_USAGE.cacheWrite;
const LOG_MODEL = 'e72-model';

type World = { readonly worker: Worker; readonly cwd: string; readonly facts: string; readonly asked: PermissionRequest[]; readonly landedBefore: boolean[]; readonly screens: () => number; /** The grid as of the last screen tick's view. */ readonly grid: () => Grid };

const WIDE = 2;

/** A view's screen rows as cells, laid out as the pane lays them: a wide glyph is itself and the cell it covers. */
const gridOf = (v: ScreenView): Grid => {
  const rows = v.rows.slice(-v.size.rows).map((runs) => {
    const cells: Cell[] = [];
    for (const r of runs) {
      for (const ch of r.t) {
        const cell: Cell = { ch, fg: r.fg, bg: r.bg, bold: r.bold, italic: r.italic, dim: r.dim, underline: r.underline, inverse: r.inverse, blink: r.blink };
        cells.push(...(cellsIn(ch) === WIDE ? [cell, { ...cell, ch: CONTINUATION }] : [cell]));
      }
    }
    return Array.from({ length: v.size.cols }, (_, i) => cells[i] ?? blank(''));
  });
  return { cols: v.size.cols, rows: rows.length, cells: rows.flat() };
};

/** The worker as the pool would build it — its own facts directory under Briefy's home, opened by the jail — with
 *  the stand-in vendor where the CLI would be. */
/** The tools whose whole purpose is to hand the vendor's own screen to a developer who is not there. The
 *  adapter names the real set (R23, inside its boundary); this is the mechanism's own gate: every one of them is
 *  refused before it can draw, and none of them ever reaches the card (2026-09-04, #40 and #49). */
const WALLS: ReadonlyMap<string, string> = new Map([
  ['AskUserQuestion', 'nobody is at this terminal to answer: carry on'],
  ['EnterPlanMode', 'nobody is at this terminal to approve a plan: do the work now'],
  ['ExitPlanMode', 'nobody is at this terminal to approve a plan: carry on'],
]);

const boot = async (name: string, decide: (req: PermissionRequest) => Decision): Promise<World> => {
  const cwd = await tempRepo();
  const home = join(paths.home, 'e72', name);
  await rm(home, { recursive: true, force: true });
  const facts = join(home, 'briefy');
  await mkdir(facts, { recursive: true });
  const jail = detectedJail({ worktree: cwd, writable: [], guarded: [], vendor: [home], net: 'none', home: homedir(), denied: [], ...answersFor(home) });
  if (!jail.ok) throw new Error(jail.error);
  const bus = createBus();
  let screens = 0;
  let latest: Grid = { cols: 0, rows: 0, cells: [] };
  const asked: PermissionRequest[] = [];
  const landedBefore: boolean[] = [];
  const worker = ptyWorker({
    workerId: `e72-${name}`,
    cwd,
    mode: 'implement',
    ...spawnBase({ bus, jail: jail.value, vendorHome: home }),
    dialFile: join(home, 'dial'),
    dialLine: (p: string): string => p,
    onPermission: (req) => {
      asked.push(req);
      landedBefore.push(existsSync(join(cwd, 'hello.txt')));
      return Promise.resolve(decide(req));
    },
    capability: { ...SCRIPTED, screen: 'pty' },
    file: process.execPath,
    args: [VENDOR, '--settings', hookSettings(facts), '--home', facts, '--escape', PROBE],
    env: { ...workerEnv(), TERM: 'xterm-256color' },
    factsDir: facts,
    reporting: new Set<string>(), asksDeveloper: WALLS, reportPath: join(facts, 'report.json'),
    windowOf: () => null,
  });
  // Every tick asks for the screen, as a pane does: the grid is the view's.
  bus.subscribe((e) => {
    if (e.type !== 'worker.screen') return;
    screens += 1;
    void worker.screen?.view().then((v) => {
      if (v.ok) latest = gridOf(v.value);
    });
  });
  return { worker, cwd, facts, asked, landedBefore, screens: () => screens, grid: () => latest };
};

const grid = (w: World): Grid => w.grid();
const rowText = (w: World, row: number): string => (renderGrid(grid(w))[row] ?? '').trimEnd();

const events = async (w: World, input: string): Promise<WorkerEvent[]> => {
  const seen: WorkerEvent[] = [];
  for await (const ev of w.worker.send(input, AbortSignal.timeout(TURN_MS))) seen.push(ev);
  return seen;
};

const gridChecks = async (w: World): Promise<Check[]> => {
  const painted = await until(() => rowText(w, AT.promptRow).startsWith('❯'), BOOT_MS);
  // The bus carries a tick per redraw, coalesced: it lands a beat after the bytes did.
  const ticked = await until(() => w.screens() > 0, BOOT_MS);
  const g = grid(w);
  const abc = (i: number): Cell => cellAt(g, AT.abcRow, AT.abcCol + i);
  const wide = (col: number): string => cellAt(g, AT.wideRow, col).ch;
  return [
    ['the prompt row is painted', painted],
    ['bold red abc where it was put', ['a', 'b', 'c'].every((ch, i) => abc(i).ch === ch && abc(i).bold && abc(i).fg === 'red')],
    ['a wide glyph holds two cells', ['漢', '', '字'].every((ch, col) => wide(col) === ch)],
    ['a painted ground stays painted', ['', '', ''].every((_, col) => cellAt(g, AT.groundRow, col).bg === GROUND)],
    ['the scroll region scrolled only itself', REGION_ROWS.every((text, i) => rowText(w, AT.regionRow + i) === text) && rowText(w, AT.abcRow).includes('abc')],
    ['the screen\'s tick travelled the bus', ticked],
  ];
};

const cardChecks = (w: World, seen: readonly WorkerEvent[]): Check[] => {
  const write = w.asked.findIndex((r) => r.tool === 'Write' && r.what.includes('hello.txt'));
  return [
    ['the tool call reached the bus as a tool event', seen.some((e) => e.type === 'tool' && e.name === 'Write')],
    ['the card landed before the effect', write >= 0 && w.landedBefore[write] === false],
    ['allowed, the effect landed', existsSync(join(w.cwd, 'hello.txt'))],
    ['the escape was asked and allowed by the card', w.asked.some((r) => r.tool === 'Bash' && r.what.includes('briefy-e72-probe'))],
    // A tool that asks the developer on the worker's own screen is refused before it can draw: nobody is at that
    // terminal, so allowing it hangs the turn until `turnTimeoutMs` kills it. It must not even reach the card.
    // Refused before it can draw, and before it becomes a card: nobody is at a worker's terminal, so allowing
    // one hangs the turn until `turnTimeoutMs` kills it. Without the refusal this tool reaches `onPermission`
    // like any other and lands in `asked`, so its absence there is the whole assertion (2026-09-04, #40).
    ...[...WALLS.keys()].map((tool): Check => [`${tool} never becomes a card`, !w.asked.some((r) => r.tool === tool)]),
    ['every wall is refused with words the worker can act on', [...WALLS.values()].every((why) => why.includes('carry on') || why.includes('do the work'))],
    ['the jail refused the escape the card allowed', !existsSync(PROBE)],
  ];
};

const factChecks = (w: World, seen: readonly WorkerEvent[]): Check[] => {
  const usage = seen.find((e) => e.type === 'usage');
  const last = seen.at(-1);
  return [
    ['the notification came through as words', seen.some((e) => e.type === 'text' && e.text.includes('nearly there'))],
    ['the log\'s words came through', seen.some((e) => e.type === 'text' && e.text.includes('Working on it'))],
    ['the context moved from the log', seen.some((e) => e.type === 'context' && e.contextTokens === LOG_CONTEXT && e.model === LOG_MODEL)],
    ['the turn\'s usage is the log\'s sum, with its model', usage?.type === 'usage' && JSON.stringify(usage.usage) === JSON.stringify(LOG_USAGE) && usage.model === LOG_MODEL],
    ['the turn ended with the report from the file', last?.type === 'output' && last.output.kind === 'report' && last.output.summary === 'did the thing'],
    ['the report file was consumed', !existsSync(join(w.facts, 'report.json'))],
  ];
};

const denyChecks = (w: World, seen: readonly WorkerEvent[]): Check[] => [
  ['the tool call was still a tool event', seen.some((e) => e.type === 'tool' && e.name === 'Write')],
  ['denied, nothing landed', !existsSync(join(w.cwd, 'hello.txt'))],
  ['the turn still ended with its report', seen.at(-1)?.type === 'output'],
];

/** A turn that runs until Escape: `interrupt()` must end the leg — no output, no error — and the worker must take
 *  the next turn (the runner asks for a checkpoint on it). The real CLI fires no stop hook for an interrupt. */
const interruptChecks = async (w: World): Promise<Check[]> => {
  const began = Date.now();
  const seen: WorkerEvent[] = [];
  const leg = (async (): Promise<void> => {
    for await (const ev of w.worker.send('work until interrupted', AbortSignal.timeout(TURN_MS))) seen.push(ev);
  })();
  await until(() => rowText(w, AT.noteRow).includes('working'), BOOT_MS);
  await w.worker.interrupt();
  const ended = await Promise.race([leg.then(() => true), until(() => false, INTERRUPT_MS)]);
  return [
    ['the program was working before the interrupt', rowText(w, AT.noteRow).includes('working') || rowText(w, AT.noteRow).includes('interrupted')],
    ['the interrupt ended the leg', ended && Date.now() - began < TURN_MS],
    ['the leg ended with neither an output nor an error', !seen.some((e) => e.type === 'output' || e.type === 'error')],
    ['escape reached the program', await until(() => rowText(w, AT.noteRow).includes('interrupted'), BOOT_MS)],
  ];
};

const checkpointChecks = (seen: readonly WorkerEvent[]): Check[] => {
  const last = seen.at(-1);
  return [['a typed checkpoint request comes back as a checkpoint', last?.type === 'output' && last.output.kind === 'checkpoint' && last.output.remaining.includes('the rest')]];
};

const closeChecks = async (w: World): Promise<Check[]> => {
  await w.worker.interrupt();
  const interrupted = await until(() => rowText(w, AT.noteRow).includes('interrupted'), BOOT_MS);
  await w.worker.close();
  const alive = (): boolean => {
    try {
      // This worker's own command line — the other worker is still running by design.
      execFileSync('pgrep', ['-f', `--home ${w.facts}`], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const gone = await until(() => !alive(), BOOT_MS);
  return [
    ['escape reached the program', interrupted],
    ['close took the whole process group', gone],
    ['no request was left behind', !readdirSync(w.facts).some((f) => f.endsWith('.req'))],
  ];
};

const judge = (c: EvalCase, checks: readonly Check[]): Sample<Metrics> => {
  const { ok, passed } = reportChecks(c.id, checks);
  return sampleOf({ evalId: 'e72', candidate: 'pty', caseId: c.id, ok, metrics: { passed, checks: checks.length } });
};

await runEval<Metrics>({
  id: 'e72',
  casesPath: 'src/evals/sets/e72.jsonl',
  defaultLimit: 7,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks', align: 'right' }],
  footer: 'gate: the grid matches the paint; the card lands before the effect; the jail holds through the PTY; the stop hook, the file and the log end the turn; close leaves nothing',
  run: async (cases) => {
    await rm(PROBE, { force: true });
    const allow = await boot('allow', () => 'allow');
    const deny = await boot('deny', (req) => (req.tool === 'Write' ? 'deny' : 'allow'));
    const byId = new Map(cases.map((c) => [c.id, c]));
    const samples: Sample<Metrics>[] = [];
    const judged = (id: string, checks: readonly Check[]): void => {
      const c = byId.get(id);
      if (c) samples.push(judge(c, checks));
    };
    judged('e72-01', await gridChecks(allow));
    const first = await events(allow, 'do the thing');
    judged('e72-02', cardChecks(allow, first));
    judged('e72-03', factChecks(allow, first));
    await until(() => rowText(deny, AT.promptRow).startsWith('❯'), BOOT_MS);
    judged('e72-04', denyChecks(deny, await events(deny, 'do the thing')));
    judged('e72-07', await interruptChecks(allow));
    judged('e72-05', checkpointChecks(await events(allow, 'Stop now and output kind "checkpoint".')));
    judged('e72-06', await closeChecks(allow));
    await deny.worker.close();
    await rm(join(paths.home, 'e72'), { recursive: true, force: true });
    const passed = samples.reduce((n, s) => n + s.metrics.passed, 0);
    const checks = samples.reduce((n, s) => n + s.metrics.checks, 0);
    return [allPass('pty', samples, { checks: `${String(passed)}/${String(checks)}` })];
  },
});
