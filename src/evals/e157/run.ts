// E157 — a room (rooms P1b, task row 4; the reference's "phases, revised"): your own CLI on its real terminal, in a
// worktree of its own, that you leave and come back to. What the row promises, held by the gate on the stand-in CLI
// behind the first CLI's own room flags — no login, no model (R22): `^Q` leaves the program running and `^A a` comes
// back with the whole screen as it stands, within one frame, where the old attach started the program cold each
// time; a program that dies comes back on its own session, and says when it could not; and `/done` holds the work to
// the repo's own checks and ends on the ready card, taken into your branch on its word.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOM_LATENCY } from '../../core/budgets.js';
import { CLOSED_ROW } from '../../core/words.js';
import { until } from '../../workers/fixture.js';
import { BACK, TAKE } from '../../harness/room-done.js';
import { opened, roomsOn, typed, WAIT_MS, type Held } from '../../harness/rooms-fixture.js';
import { caseGroup, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';

const RETURNS = 30;
const DECIMALS = 1;
const P95 = 0.95;

const p95 = (ms: readonly number[]): number => [...ms].sort((a, b) => a - b)[Math.min(ms.length - 1, Math.floor(ms.length * P95))] ?? 0;
const textOf = (rows: readonly (readonly { readonly t: string }[])[]): string => rows.map((row) => row.map((r) => r.t).join('')).join('\n');

/** `^A a` on a room left running: the call, then the whole screen the client draws from. */
const comeBack = async (h: Held, id: string): Promise<{ readonly ms: number; readonly text: string }> => {
  const t0 = performance.now();
  h.rooms.attach(id);
  const screen = h.rooms.screen(id);
  const frame = screen.ok ? await screen.value.frame(null) : null;
  return { ms: performance.now() - t0, text: frame?.ok === true ? textOf(frame.value.rows.map(([, row]) => row)) : '' };
};

type Case = Checks & { readonly ok: boolean };

/** One case on a harness of its own, its card answered with `answer`, closed however the case ends. */
const onRooms = async (answer: string, run: (h: Held) => Promise<Case>): Promise<Case> => {
  const h = await roomsOn(answer);
  try {
    return await run(h);
  } finally {
    await h.close();
  }
};

/** One turn in the room, waited on until its CLI says it did it. */
const addHello = async (h: Held, id: string): Promise<void> => {
  typed(h, id, 'add hello\r');
  await until(() => h.rooms.said(id)?.claimed === 'did: add hello', WAIT_MS);
};

const backCase = (): Promise<Case> =>
  onRooms(BACK, async (h) => {
    const t0 = performance.now();
    const id = await opened(h);
    const cold = performance.now() - t0;
    await addHello(h, id);
    const back = [];
    for (let i = 0; i < RETURNS; i += 1) back.push(await comeBack(h, id));
    const screen = h.rooms.screen(id);
    const worst = p95(back.map((b) => b.ms));
    write(`  a room's cold start ${cold.toFixed(0)} ms · ^A a back to it p95 ${worst.toFixed(DECIMALS)} ms over ${String(RETURNS)} (line ${String(ROOM_LATENCY.returnP95Ms)})`);
    return held([
      ['the room keeps running while nobody has its keys', screen.ok && screen.value.live()],
      [`^A a comes back with the whole screen within one frame: p95 ${worst.toFixed(DECIMALS)} ms, line ${String(ROOM_LATENCY.returnP95Ms)}`, worst <= ROOM_LATENCY.returnP95Ms],
      ['the screen it comes back to holds what happened while away', back.every((b) => b.text.includes('add hello'))],
    ]);
  });

const resumeCase = (): Promise<Case> =>
  onRooms(BACK, async (h) => {
    const id = await opened(h);
    // One turn first: a CLI writes its session at its first prompt, and a room resumes only a session there is
    // (`rooms.ts written`, 2026-10-01) — dead before any prompt, it starts again fresh, with nothing to come back on.
    await addHello(h, id);
    typed(h, id, 'crash\r');
    const resumed = await until(() => h.row(id).lastAction.includes('resumed'), WAIT_MS);
    typed(h, id, 'crash\r');
    // Dead again before it was asked anything: the room is closed, and says why (2026-10-01).
    const failed = await until(() => h.row(id).lastAction.startsWith(`${CLOSED_ROW} · failed to resume`), WAIT_MS);
    h.rooms.attach(id);
    const retried = await until(() => h.row(id).lastAction.includes('resumed'), WAIT_MS);
    return held([
      ['a room whose program died comes back on its own session', resumed],
      ['one that dies again before a prompt is closed, says it could not, and waits', failed],
      ['^A a tries again, and it comes back', retried],
    ]);
  });

const doneCase = (): Promise<Case> =>
  onRooms(TAKE, async (h) => {
    const id = await opened(h);
    const at = h.row(id).worktree ?? '';
    writeFileSync(join(at, 'other.txt'), 'not the file\n');
    const red = await h.rooms.done(id);
    writeFileSync(join(at, 'hello.txt'), 'hi\n');
    const green = await h.rooms.done(id);
    const closed = await until(() => !h.rooms.has(id), WAIT_MS);
    const landed = execFileSync('git', ['-C', h.repo, 'show', 'HEAD:hello.txt'], { encoding: 'utf8' });
    return held([
      ['a check that fails is named, and nothing is taken', !red.ok && red.error.includes('✗ hello')],
      ['the checks pass and the card says what was claimed beside what was verified', green.ok && (h.cards[0]?.text.includes('✓ hello') ?? false)],
      ['taken on the card’s word: in your branch, and the room closed', closed && landed === 'hi\n'],
    ]);
  });

const CASES = [
  ['e157-back', backCase],
  ['e157-resume', resumeCase],
  ['e157-done', doneCase],
] as const;

await runEval<Checks>({
  id: 'e157',
  casesPath: 'src/evals/sets/e157.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: `gate: a room left running is come back to within ${String(ROOM_LATENCY.returnP95Ms)} ms p95 with its whole screen · a program that dies comes back on its session · /done holds the work to the repo's checks and ends on the ready card`,
  run: async () => [await caseGroup('e157', 'rooms', CASES)],
});
