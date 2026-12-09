// E145 — **a tick is never against its own evidence** (2026-09-22 drive, row 13).
//
// The drive: task #1 ticked `✓ Omission — say so in one line of docs…` with evidence saying no docs exist, and
// `✓ … carries a type, never \`any\`` in a plain-JS repo, evidenced by an unrelated test. A report had two words
// for an acceptance line — met or not — and "this does not apply here" is neither, so the worker picked the tick.
//
// So a line now has a third answer, `applies: false`, and the brief says so. This drives a **real worker** on a
// real daemon that reports #1's own lines, then reads them back the two ways a developer does: `/report N` as the
// front prints it and the modal the client draws. Neither may put a tick on a line that does not apply.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportOf } from '../../harness/results.js';
import { handlersFor } from '../../harness/handlers.js';
import type { Booted } from '../../harness/booted.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { commitAll, fixtureRepo } from '../../workers/fixture.js';
import { openedView } from '../../ui/opened-wire.js';
import { reportScreen } from '../../ui/screens/report.js';
import { GLYPHS } from '../../ui/screens/parts.js';
import { caseGroup, clientOn, droveOn, legAdapter, OK_COLUMN, ranOne, runEval, type Checks, type Saw } from '../kit.js';

const LINE = 'add remove(id) to the note store';
const CODE = 'src/store.js';
const DOCS = 'say so in one line of the docs';
const TYPES = 'carry a type, never `any`';
const PROVEN = 'npm test passes';
/** #1's own two lines, answered the way its evidence says they stand — and one it really proved. */
const DONE_WHEN = [
  { criterion: `Omission — ${DOCS}`, met: false, evidence: 'no per-method docs exist for add/get/list either', applies: false },
  { criterion: `Omission — ${TYPES}`, met: false, evidence: 'plain ESM JS, no static types to carry', applies: false },
  { criterion: PROVEN, met: true, evidence: 'Command: `npm test`. Output tail: ℹ pass 15 ℹ fail 0' },
];

const worker = (briefs: string[]): WorkerAdapter =>
  legAdapter(async function* leg(o, on): AsyncGenerator<WorkerEvent> {
    briefs.push(on.input);
    writeFileSync(join(o.cwd, CODE), 'export const remove = (m, id) => m.delete(id);\n');
    commitAll(o.cwd, LINE);
    yield await Promise.resolve<WorkerEvent>({ type: 'output', output: { kind: 'report', summary: 'added remove(id)', changes: [{ path: CODE, kind: 'modified', note: '' }], decisions: [], open_questions: [], lessons: [], confidence: 0.9, done_when: DONE_WHEN, findings: [] } });
  });

type Drove = { readonly b: Booted; readonly id: string; readonly briefs: readonly string[] };

const drove = async (): Promise<Drove> => {
  const briefs: string[] = [];
  const repo = await fixtureRepo({ [CODE]: 'export const add = (m, n) => m.set(n.id, n);\n' }, 'a note store');
  const { b, id } = await ranOne(worker(briefs), repo, LINE);
  return { b, id, briefs };
};

/** The row a line is drawn on, found by its words. */
const rowWith = (text: string, words: string): string => text.split('\n').find((l) => l.includes(words)) ?? '';

// ── 1. the /report the front prints ─────────────────────────────────────────────────────────────────────────

const theReportSaysIt = (d: Drove): Saw => {
  const said = reportOf(d.b.store, d.id);
  const text = said.ok ? said.value : `refused: ${said.error}`;
  return {
    saw: text,
    checks: [
      ['the report is read at all', said.ok],
      ['the docs line is a dash, not a tick', rowWith(text, DOCS).trimStart().startsWith('–')],
      ['…and so is the types line', rowWith(text, TYPES).trimStart().startsWith('–')],
      ['…each with the why the worker gave', text.includes('no per-method docs exist') && text.includes('no static types to carry')],
      ['the line it proved keeps its tick', rowWith(text, PROVEN).trimStart().startsWith('✓')],
    ],
  };
};

// ── 2. the modal the client draws ───────────────────────────────────────────────────────────────────────────

const theModalSaysIt = async (d: Drove): Promise<Saw> => {
  const view = await openedView(clientOn(handlersFor(d.b).handlers), { kind: 'report', arg: d.id, at: 0 }, () => ({ now: 0 }));
  const screen = view?.kind === 'report' ? reportScreen(view.report).rows.map((r) => r.cells.map((c) => c.text).join('')).join('\n') : '';
  return {
    saw: screen,
    checks: [
      ['the modal is built at all', view?.kind === 'report'],
      ['the docs line is drawn with the dash', rowWith(screen, DOCS).includes(GLYPHS.moot) && !rowWith(screen, DOCS).includes(GLYPHS.check)],
      ['…and so is the types line', rowWith(screen, TYPES).includes(GLYPHS.moot) && !rowWith(screen, TYPES).includes(GLYPHS.check)],
      ['the line it proved keeps its tick', rowWith(screen, PROVEN).includes(GLYPHS.check)],
    ],
  };
};

// ── 3. the worker was told the third answer exists ──────────────────────────────────────────────────────────

const theBriefSaysIt = (d: Drove): Saw => ({
  saw: d.briefs.at(-1) ?? '(no brief)',
  checks: [['the brief names `applies: false` as the answer for a line that does not apply', d.briefs.some((b) => b.includes('applies: false'))]],
});

await runEval<Checks>({
  id: 'e145',
  casesPath: 'src/evals/sets/e145.jsonl',
  defaultLimit: 3,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: 'gate: an acceptance line that does not apply is a dash with its why on /report and in the modal, never a tick — and the brief says so',
  run: async () => [
    await caseGroup('e145', 'honest-ticks', [
      ['e145-01 /report draws a dash', () => droveOn('/report N', drove, theReportSaysIt)],
      ['e145-02 the modal draws a dash', () => droveOn('the report modal', drove, theModalSaysIt)],
      ['e145-03 the brief names the third answer', () => droveOn('the brief', drove, theBriefSaysIt)],
    ]),
  ],
});
