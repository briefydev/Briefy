// User flow: the developer reads a worker's closing report as prose, never cut into tool-call rows.
// E143 — **a worker's prose is prose** (2026-09-22 drive, row 8).
//
// The drive: the tester's single closing report drew as ~15 rows of `▸ ✓ 0 calls · 0 ms — <fragment>`, cut
// inside code and inside markdown — `— (id) => store.remove(id)`, matching `finish`)…` and `— ** I deliberately
// do **not** pin what remove…`. The one screen that says what a worker decided was unreadable.
//
// Three seams made it, and each is a sentence about the same mistake — guessing where the worker stopped.
//   · `core/sentences.ts` said the buffer whenever the buffer happened to **end** in `.!?:`, which is a bet on
//     where the vendor's delta stopped, not on where the sentence did.
//   · `live-worker.ts` made a note of each chunk and cut it to a 48-column subject, so the words were a fragment
//     of a fragment.
//   · `turn-fold.ts turnsOf` ends a turn on **every** note, so N chunks are N turns, each with nothing in it.
//
// So this drives a **real worker turn** on a real daemon: an adapter that streams the drive's own report in the
// vendor's own chunks — one ending at `**Note:`, one ending inside a line of code — through the real runner and
// onto the real bus. Then it reads what came back three ways, as the client does: the bus, the timeline a client
// reduces from it, and the pane those rows are drawn on.
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import type { Booted } from '../../harness/booted.js';
import type { Stamped } from '../../core/events.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitAll, fixtureRepo } from '../../workers/fixture.js';
import { emptyWatched, reduceWatched, type Seen, type Watched } from '../../ui/screens/live-worker.js';
import { turnLines, turnsOf } from '../../ui/screens/turn-fold.js';
import { streamPane } from '../../ui/screens/stream-pane.js';
import { paneInputOf } from '../frame-fixture.js';
import { caseGroup, droveOn, legAdapter, OK_COLUMN, ranOne, runEval, type Checks, type Saw } from '../kit.js';

const LINE = 'drop the pin on remove(id)';
const WIDE = 120;
const CONFIDENCE = 0.9;
/** The two things this worker says: an opening line and a closing report. */
const TOLD = 2;

/** What the worker says **before** it does anything — prose with no call under it, which is a turn of its own. */
const OPENING = 'Reading the tests first.\n';

/** **What the worker wrote** — five lines, the drive's own closing report. Nothing said is allowed to differ
 *  from this by one character. */
const REPORT = [
  'I removed the pin on `remove`.',
  'The helper is one expression (`(id) => store.remove(id)`, matching `finish`).',
  '**Note:** I deliberately do **not** pin what `remove` takes.',
  'Tests: 15 passed, 0 failed, 0 cancelled.',
  'Committed on `briefy/task-1` as `648ad10`.',
].join('\n');

/** Everything that left the worker's mouth this turn, in order. */
const WROTE = OPENING + REPORT;

/** …and **how the vendor sent it**: four deltas, cut where a stream cuts and not where a sentence ends. The
 *  second stops inside a fenced expression and the third stops at `**Note:` — the two the drive read back as
 *  fragments — and the fourth stops at a bare `Tests:`, which is the same bet one more time. */
const DELTAS: readonly string[] = [
  'I removed the pin on `remove`.\nThe helper is one expression (`',
  '(id) => store.remove(id)`, matching `finish`).\n**Note:',
  '** I deliberately do **not** pin what `remove` takes.\nTests:',
  ' 15 passed, 0 failed, 0 cancelled.\nCommitted on `briefy/task-1` as `648ad10`.',
];

/** The two fragments the drive read on the screen, which must not be on any row again. */
const CUT_IN_CODE = '(id) => store.remove(id)`, matching `finish`).';
const CUT_IN_MARKUP = '** I deliberately';
/** The fold a turn of nothing draws, which the report became fifteen of. */
const EMPTY_FOLD = '0 calls';

const CODE = 'src/store.js';
const PINNED = 'export const pin = (id) => id;\n';
const BUILT = 'export const remove = (m, id) => m.delete(id);\n';

/** One turn, the shape a worker really has: it says what it is about to do, does it, and reports. Both kinds of
 *  prose are here on purpose — the opening line is a turn with **no call in it**, which is the one the fold drew
 *  as `▸ ✓ 0 calls · 0 ms`, and the report closes a turn that did real work. */
const worker = (): WorkerAdapter =>
  legAdapter(async function* leg(o): AsyncGenerator<WorkerEvent> {
    yield await Promise.resolve<WorkerEvent>({ type: 'text', text: OPENING });
    yield { type: 'tool', id: 'e1', name: 'Edit', input: { file_path: CODE, old_string: 'pin(id)', new_string: 'remove(id)' }, parent: null };
    yield { type: 'result', id: 'e1', tail: 'ok', ok: true, lines: ['ok'] };
    // It really edits: a task whose change the verifier cannot find buys a **second** leg, and two legs are two
    // reports — which would make this gate about something other than one worker's prose.
    writeFileSync(join(o.cwd, CODE), BUILT);
    commitAll(o.cwd, 'drop the pin on remove(id)');
    for (const text of DELTAS) yield { type: 'text', text };
    yield { type: 'output', output: { kind: 'report', summary: 'dropped the pin', changes: [{ path: CODE, kind: 'modified', note: '' }], decisions: [], open_questions: [], lessons: [], confidence: CONFIDENCE, done_when: [], findings: [] } };
  });

type Drove = { readonly b: Booted; readonly id: string; readonly said: readonly string[]; readonly watched: Watched; readonly events: readonly Stamped[] };

/** The task run to its end, what the bus carried of its prose, and the timeline a client reduces from it. */
const drove = async (): Promise<Drove> => {
  const repo = await fixtureRepo({ [CODE]: PINNED }, 'a note store');
  const { b, seen, id } = await ranOne(worker(), repo, LINE);
  return { b, id, said: seen.flatMap((e) => (e.type === 'worker.text' ? [e.text] : [])), watched: seen.reduce(reduceWatched, emptyWatched), events: seen };
};

const notesOf = (d: Drove): readonly Seen[] => (d.watched.calls[d.id] ?? []).filter((s) => s.verb === '');

// The task has ended, so its pane is its answer over its work folded to one line (the owner, 2026-10-22); every fold is
// opened here (`ctrl+o`), as the prose under that line is what this reads.
const paneRows = (d: Drove): readonly string[] => {
  const at = d.events[0]?.at ?? 0;
  const pane = streamPane({ ...paneInputOf({ events: d.events, taskId: d.id, at, windowTokens: 200_000, to: WIDE }), details: true });
  return pane.rows.map((cells) => cells.map((cell) => cell.text).join('').trimEnd());
};

// ── 1. the bus: nothing is cut where the worker left no cut ─────────────────────────────────────────────────

/** A chunk may end only where the worker put a boundary — whitespace after a stop, or a line break. The last
 *  chunk of a turn is the exception: the turn ended, which is a boundary of its own. */
const cutWell = (said: readonly string[]): boolean => said.slice(0, -1).every((chunk) => /\s$/u.test(chunk));

const theBusSaysIt = (d: Drove): Saw => ({
  saw: [`deltas the vendor sent: ${String(DELTAS.length)}`, `chunks the runner said:  ${String(d.said.length)}`, ...d.said.map((s, i) => `  ${String(i)}: ${JSON.stringify(s)}`)].join('\n'),
  checks: [
    ['the worker said something at all', d.said.length > 0],
    ['what it said, end to end, is exactly what it wrote — no space added, none dropped', d.said.join('') === WROTE],
    ['every chunk but the last ends on a boundary the worker wrote', cutWell(d.said)],
    ['…so the line of code is whole on one chunk, not opened by the next', d.said.some((s) => s.includes(CUT_IN_CODE)) && !d.said.some((s) => s.startsWith(CUT_IN_CODE))],
    ['…and `**Note:**` is not two chunks either', !d.said.some((s) => s.trimEnd().endsWith('**Note:')) && !d.said.some((s) => s.startsWith(CUT_IN_MARKUP))],
  ],
});

// ── 2. the client: consecutive prose is one note, and one turn ──────────────────────────────────────────────

const theTimelineSaysIt = (d: Drove): Saw => {
  const seen = d.watched.calls[d.id] ?? [];
  const notes = notesOf(d);
  const turns = turnsOf(seen);
  const lines = turnLines(seen);
  return {
    saw: [`timeline: ${seen.map((s) => (s.verb === '' ? 'note' : s.verb)).join(' · ')}`, `notes:    ${String(notes.length)}`, `turns:    ${String(turns.length)} — ${lines.map((l) => l.summary).join(' | ')}`].join('\n'),
    checks: [
      ['one note per thing the worker said — not one per chunk the vendor sent', notes.length === TOLD],
      ['…the closing report being one of them, holding every line of it', (notes.at(-1)?.subject ?? '').trimEnd() === REPORT],
      ['…and nothing of it clipped away', !(notes.at(-1)?.subject ?? '').includes('…')],
      ['the opening line is a turn of its own and the work is the other, as a reader would count them', turns.length === TOLD],
      ['…and that opening turn has no call in it, which is what the fold used to draw as nothing', lines.filter((l) => l.calls === 0).length === 1],
    ],
  };
};

// ── 3. the pane: the rows a developer actually reads ────────────────────────────────────────────────────────

const thePaneSaysIt = (d: Drove): Saw => {
  const rows = paneRows(d);
  // The pane draws the report's marks as what they mark — a code span, bold — never as characters (the owner,
  // 2026-10-22: "the bare `.cursor/rules` file" showed its backticks); every word of every line still reaches it.
  const lines = REPORT.split('\n').map((line) => line.replace(/\*\*|`/gu, ''));
  const call = rows.findIndex((r) => r.includes('Edited store.js'));
  const answer = rows.findIndex((r) => r.trimStart() === lines[0]);
  return {
    saw: rows.map((r) => `  ${r}`).join('\n'),
    checks: [
      ['every line of the report reaches the pane, whole', lines.every((line) => rows.some((r) => r === `⏺ ${line}` || r.trimStart() === line))],
      ['it is the answer, under its head, its lines under each other', answer > 0 && (rows[answer - 1] ?? '').startsWith('✔ Done') && lines.every((line, k) => (rows[answer + k] ?? '').trimStart() === line)],
      ['the opening line — a turn the worker only talked in — is drawn as text', rows.some((r) => r === `⏺ ${OPENING.trimEnd()}`)],
      ['no row on the pane is a fold of nothing', !rows.some((r) => r.includes(EMPTY_FOLD))],
      ['the line of code is not a row of its own, opened mid-expression', !rows.some((r) => r.trimStart().startsWith(CUT_IN_CODE))],
      ['…and neither is the markdown', !rows.some((r) => r.includes(`— ${CUT_IN_MARKUP}`))],
      ['the call the report closed is still on the pane, in the work under the answer', call > answer && answer >= 0],
    ],
  };
};

await runEval<Checks>({
  id: 'e143',
  casesPath: 'src/evals/sets/e143.jsonl',
  defaultLimit: 3,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: 'gate: a worker’s prose reaches the bus as what it wrote, the timeline as one note, and the pane as its own lines — never as a fold of `0 calls · 0 ms` around a fragment',
  run: async () => [
    await caseGroup('e143', 'prose-folds', [
      ['e143-01 the bus says what the worker wrote', () => droveOn('the chunks on the bus', drove, theBusSaysIt)],
      ['e143-02 the timeline holds one note and one turn', () => droveOn('the timeline a client reduces', drove, theTimelineSaysIt)],
      ['e143-03 the pane draws it as prose', () => droveOn('the pane’s rows', drove, thePaneSaysIt)],
    ]),
  ],
});
