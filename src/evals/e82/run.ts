// E82 — the flow rule (pass 4 §2, and §3's last item): **every command the `/` menu lists answers with a
// surface, and the conversation does not grow.**
//
// This is the gate the whole pass exists for. 43 of the 46 commands answered with text into the transcript, and
// in the cockpit the transcript is the supervisor's own pane — so a command's answer was a paragraph in the
// middle of a conversation. Three steps moved each of them to a pane, a modal, a toast or a card; nothing but a
// gate keeps them there. A command added later with no row in the table slides straight back into the
// conversation, and nobody notices until they run it.
//
// **Driven, not declared.** Each command is typed into the real client loop on a real terminal, and where the
// client sends the line on to the daemon the daemon's own answer is put back on the bus — so what is measured
// is the frame a person would be looking at. Reading `SURFACE` and calling that a pass would only prove the
// table agrees with itself.
import { MENU_COMMANDS, requiredArgs, type Command } from '../../core/commands.js';
import { surfaceOf } from '../../ui/surfaces.js';
import { daemonAnswers, mount, settle, typeLine, type Mounted } from '../../engine/drive-fixture.js';
import { boardRow } from '../board-fixture.js';
import { allPass, checksRatio, OK_COLUMN, runEval, sampleOf, sequential, write, type EvalCase, type Sample } from '../kit.js';

type Metrics = { readonly checks: number; readonly passed: number };

/** A finished worker to name, so a command that needs a task has one and the cockpit has a crew to draw. */
const TASK = 3;
const ID = String(TASK + 1);
const BOARD = [boardRow(TASK, 'done')];

/** What the daemon answers a fetch with, so a surface that asks for something has something to draw. */
const ANSWERS: Readonly<Record<string, unknown>> = {
  'task.hunks': { checkout: '/w', hunks: [{ index: 0, file: 'src/a.ts', added: 1, removed: 0, at: 1, lines: ['+const a = 1;'] }], findings: [] },
  'checks.get': { path: '.briefy.json', source: 'declared', note: 'declared', declared: [{ name: 'test', run: 'npm test' }], detected: [], policy: 'balanced' },
  'grants.list': [],
  'memory.list': [],
};

/** The answer the daemon gives a command turn — one line, as every kept command's handler does. */
const ANSWER = 'the daemon said so';

/** Whether the conversation took the turn. **The echo is the tell**: `❯ <the line you typed>` is drawn by the
 *  transcript and by nothing else — the composer's own `❯` carries the draft or the placeholder — and the reply
 *  never lands without it, because the reducer pushes both halves or neither. Counting the *answer* instead
 *  would count the corner, which is where a toast puts it and is the whole point. */
const echoed = (m: Mounted, line: string): boolean => m.frame().some((row) => row.includes(`❯ ${line}`));

/** One command, typed and answered. `grew` is the whole claim; `said` is whether the answer reached the screen
 *  at all, which is the other half — a command that says nothing anywhere is worse than one that says it in the
 *  wrong place. */
const stand = (): Mounted => mount({ board: BOARD, answer: (method) => ANSWERS[method] ?? null });

const driven = async (line: string): Promise<{ readonly grew: boolean; readonly said: boolean }> => {
  const m = stand();
  await settle();
  typeLine(m, line);
  await settle();
  // Only where the client actually passed the line on: a command it answers itself never reaches a handler.
  // Without the daemon's own answer back on the bus nothing ever reaches the conversation, and a gate about
  // where answers land would pass on an empty screen.
  const asked = m.fake.calls.includes('turn.run');
  if (asked) daemonAnswers(m, { kind: 'command', input: line, text: ANSWER });
  await settle();
  const grew = echoed(m, line);
  const said = !asked || m.frame().join('\n').includes(ANSWER);
  m.app.quit();
  return { grew, said };
};

/** The line each command is driven as: the name, with the task id where the registry says it needs an argument.
 *  A command the menu leaves open is one the client never runs, so a bare name would drive nothing. */
const lineFor = (c: Command): string => (requiredArgs(c).length === 0 ? c.name : `${c.name} ${ID}`);

const judge = async ({ id }: EvalCase): Promise<Sample<Metrics>> => {
  const checks: [string, boolean][] = [];
  for (const c of MENU_COMMANDS) {
    const line = lineFor(c);
    const surface = surfaceOf(line);
    const { grew, said } = await driven(line);
    // A row the table calls `text` is the honest exception and may grow it: that is what the relay reads, and
    // §2 keeps it deliberately for the reads no surface holds yet (`/status`, `/trace`, `/review`, and `/repo`
    // with nothing after it). Everything else has somewhere better, and this is the claim the pass is about.
    checks.push([`${line} → ${surface}${grew ? ' · ANSWERED INTO THE CONVERSATION' : ''}`, surface === 'text' || !grew]);
    // …and the answer must be **somewhere**: in the conversation for a `text` row, in the corner for a toast.
    // Quieting a command and drawing nothing is worse than the paragraph, and it is the failure this pass could
    // most easily ship — it is what a dead action is. A pane, a modal and a card carry their own answer and are
    // drawn from state, which E44 and E52 gate; what this gate owns is where the **answer** goes.
    checks.push([`${line} was answered`, surface === 'pane' || surface === 'modal' || surface === 'card' || said]);
  }
  for (const [line, ok] of checks) if (!ok) write(`  BAD ${line}`);
  const passed = checks.filter(([, ok]) => ok).length;
  return sampleOf({ evalId: 'e82', candidate: 'flow', caseId: id, ok: passed === checks.length, metrics: { checks: checks.length, passed } });
};

await runEval<Metrics>({
  id: 'e82',
  casesPath: 'src/evals/sets/e82.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'passed', label: 'commands answering with a surface', align: 'right' }],
  footer: 'gate: every command the menu lists answers with a pane, a modal, a toast or a card — and the conversation does not grow',
  run: async (cases) => {
    // One at a time: each case mounts a real client on a real terminal, and two of those racing would be two
    // clients drawing at once (`kit.ts sequential`).
    const samples = await sequential(cases, judge);
    return [allPass('flow', samples, { passed: checksRatio(samples) })];
  },
});
