// E158 — a room's turn ledger (rooms P2, task row 6; the reference's "Turn ledger"): every prompt and every end of a
// turn keep the room's whole checkout under a hidden ref, so a turn can be undone, read as its own diff, or tried again
// in another CLI. Held by the gate with no login and no model (R22): on a checkout of 2,000 files a prompt waits for
// its checkout to be kept within its line — the tree alone; the commit and the ref follow — and each turn's own diff
// is exactly its edit; in a room on the stand-in CLI, `/undo` takes the newest turn back and keeps what was there, and
// `/again` opens a room on another CLI that starts where the turn began and runs the prompt as its own first turn.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { caseGroup, held, OK_COLUMN, runEval, summarize, write, type Checks } from '../kit.js';
import { ROOM_LATENCY } from '../../core/budgets.js';
import { BACK } from '../../harness/room-done.js';
import { turnLedger, turnRef } from '../../harness/room-ledger.js';
import { turnControls } from '../../harness/room-turns.js';
import { CLI, opened, roomsOn, typed, WAIT_MS, type Held } from '../../harness/rooms-fixture.js';
import { commitAll, gitSync, NO_RULES, tempRepo, until } from '../../workers/fixture.js';
import { createWorktree } from '../../workers/worktree.js';

const FILES = 2000;
const TURNS = 20;
const DECIMALS = 1;
/** Less than either CLI takes to draw its first prompt in a new checkout (2–3 s, 2026-09-27). */
const CLI_START_MS = 1500;
/** The turn the room case undoes and tries again. */
const SECOND = 2;

type Case = Checks & { readonly ok: boolean };

/** A repo of `FILES` files and a checkout cut from it the way a room's is. */
const bigCheckout = async (): Promise<{ readonly repo: string; readonly path: string; readonly branch: string }> => {
  const repo = await tempRepo();
  for (let i = 0; i < FILES; i += 1) writeFileSync(join(repo, `f${String(i)}.txt`), `${String(i)}\n`);
  commitAll(repo, 'many files');
  const cut = await createWorktree(repo, 'feat/ledger', NO_RULES, { fresh: true, detach: true });
  if (!cut.ok) throw cut.error;
  return { repo, path: cut.value.path, branch: cut.value.branch };
};

const keptCase = async (): Promise<Case> => {
  const w = await bigCheckout();
  const ledger = turnLedger(w);
  // A CLI takes seconds to start in its new checkout; at its first rest the room's own index catches up (`ended`).
  await sleep(CLI_START_MS);
  await ledger.ended();
  const waits: number[] = [];
  for (let n = 1; n <= TURNS; n += 1) {
    const t0 = performance.now();
    await ledger.asked(`turn ${String(n)}`);
    waits.push(performance.now() - t0);
    writeFileSync(join(w.path, `edit${String(n)}.txt`), `edit ${String(n)}\n`);
    await ledger.ended();
  }
  const own = [1, TURNS].map((n) => gitSync(w.repo, ['diff', '--name-only', turnRef(w.branch, n, 'before'), turnRef(w.branch, n, 'after')]));
  const worst = summarize(waits).p95;
  write(`  a prompt waits for its checkout to be kept: p95 ${worst.toFixed(DECIMALS)} ms over ${String(TURNS)} turns on ${String(FILES)} files (line ${String(ROOM_LATENCY.keptP95Ms)})`);
  return held([
    [`a prompt waits for its checkout within its line: p95 ${worst.toFixed(DECIMALS)} ms, line ${String(ROOM_LATENCY.keptP95Ms)}`, worst <= ROOM_LATENCY.keptP95Ms],
    ['each turn is kept, before and after', (await ledger.turns()).filter((t) => t.after !== null).length === TURNS],
    ['a turn’s own diff is its edit alone', own[0] === 'edit1.txt' && own[1] === `edit${String(TURNS)}.txt`],
  ]);
};

/** A line typed into a room as one turn, waited on until its CLI says it ended. */
const oneTurn = async (h: Held, id: string, line: string): Promise<boolean> => {
  typed(h, id, `${line}\r`);
  return until(() => h.rooms.said(id)?.claimed === `did: ${line}` && h.row(id).lastAction.startsWith('idle'), WAIT_MS);
};

/** The room's newest turn undone: what it wrote is gone, the turn before it stays, and what was there is kept. */
const undoneIn = async (h: Held, id: string, c: ReturnType<typeof turnControls>): Promise<readonly [boolean, boolean]> => {
  const at = h.row(id).worktree ?? '';
  const undone = await c.undo(id, '');
  const kept = gitSync(h.repo, ['show', `${turnRef(h.row(id).branch ?? '', SECOND, 'undone')}:b.txt`]);
  return [undone.ok && !existsSync(join(at, 'b.txt')) && existsSync(join(at, 'a.txt')), kept === 'two'];
};

/** The second turn tried again on the stand-in: its prompt run as the new room's first, on the first turn's work. */
const againIn = async (h: Held, id: string, c: ReturnType<typeof turnControls>): Promise<boolean> => {
  const again = await c.again(CLI, id, String(SECOND));
  const other = again.ok ? (/^agent #(\d+)/u.exec(again.value)?.[1] ?? '') : '';
  if (other === '' || !(await until(() => h.rooms.said(other)?.claimed === 'did: write b.txt two', WAIT_MS))) return false;
  return readFileSync(join(h.row(other).worktree ?? '', 'a.txt'), 'utf8') === 'one\n';
};

const roomCase = async (): Promise<Case> => {
  const h = await roomsOn(BACK);
  try {
    // Numbered past the suite's own rooms: a room's worker id is its task's.
    h.store.ensureTask('70', 'a task filed before the room', 'implement');
    const id = await opened(h);
    const c = turnControls(h.rooms, 'no pool');
    const ran = (await oneTurn(h, id, 'write a.txt one')) && (await oneTurn(h, id, 'write b.txt two'));
    const [undone, kept] = await undoneIn(h, id, c);
    return held([
      ['two turns ran in the room', ran],
      ['/undo took the newest turn back and left the one before', undone],
      ['what was there is kept', kept],
      ['/again ran the turn’s prompt as another CLI’s first, where the turn began', await againIn(h, id, c)],
    ]);
  } finally {
    await h.close();
  }
};

const CASES = [
  ['e158-kept', keptCase],
  ['e158-room', roomCase],
] as const;

await runEval<Checks>({
  id: 'e158',
  casesPath: 'src/evals/sets/e158.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: `gate: a prompt waits ≤ ${String(ROOM_LATENCY.keptP95Ms)} ms p95 for its checkout on ${String(FILES)} files · each turn's diff is its edit · /undo takes a turn back and keeps what was there · /again starts where the turn began`,
  run: async () => [await caseGroup('e158', 'turns', CASES)],
});
