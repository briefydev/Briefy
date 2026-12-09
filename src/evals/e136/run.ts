// E136 — **a stored review is readable, and reading it costs nothing** (2026-09-22 drive, row 2).
//
// The drive: task #6's review stored three `must-fix` with path, line and claim. `/report 6` drew 13 green ✓ and
// no findings section at all. `/review 6` filed a **new paid review** — task #9, $0.80 — instead of reading the
// one already in the store, and then pointed at the `/report` that shows nothing. `^G` answered "nothing changed
// on that branch". The count reached the developer; the content never did.
//
// Three surfaces, three readings of one list, so the eval asks all three of a **real boot on a real repo**: the
// typed line through the front, the modal through the client wire against the daemon's own handlers, and the
// review pane's `^G` on a branch whose diff is empty. The fourth case is the one that has to keep costing money:
// `/review N again` still files a review, because reading must not take the door away.
import { ok } from '../../core/result.js';
import { handlersFor, type Handler } from '../../harness/handlers.js';
import { turnText } from '../../harness/fixture.js';
import type { Booted } from '../../harness/booted.js';
import { branchedRepo, BRANCHED, gitSync, headSha } from '../../workers/fixture.js';
import { reportScreen } from '../../ui/screens/report.js';
import { createReviewer } from '../../ui/review-actions.js';
import { openedView } from '../../ui/opened-wire.js';
import { bootScripted, caseGroup, clientOn, droveOn, OK_COLUMN, quietWorker, runEval, untilQuiet, type Checks, type Saw } from '../kit.js';

const FILE = 'src/util.js';
const AT = 12;
const SETTLE_MS = 100;
const CLAIM = 'remove(id) drops the whole store when the id is missing';
const NOTE = { path: 'docs/notes.md', line: 4, severity: 'nit', claim: 'this paragraph repeats the one above it' };
const FOUND = [{ path: FILE, line: AT, severity: 'must-fix', claim: CLAIM }, NOTE];
/** The line every surface has to carry, in the one grammar a finding is written in (`findings.ts foundLines`). */
const LINE = `must-fix ${FILE}:${String(AT)} — ${CLAIM}`;
const FLAT = 'briefy/task-flat';

type Drove = { readonly b: Booted; readonly handlers: Map<string, Handler>; readonly reviewed: string; readonly flat: string; readonly rows: number };
type Held = Checks & { readonly ok: boolean };

/** How many rows the board carries — the whole proof that reading spent nothing. */
const rowCount = (b: Booted): number => {
  const rows = b.store.tasks();
  return rows.ok ? rows.value.length : -1;
};

const filed = (b: Booted, brief: string, patch: Readonly<Record<string, unknown>>): string => {
  const added = b.store.addTask(brief, 'implement');
  if (!added.ok) throw added.error;
  b.store.updateTask(added.value, patch);
  return added.value;
};

/** A real boot on a real repo, with two finished tasks: one whose review is on record and whose branch still
 *  diffs, and one on a branch that diffs against nothing — the drive's `^G`. */
const drive = async (): Promise<Drove> => {
  const { repo, base } = await branchedRepo(BRANCHED);
  gitSync(repo, ['branch', FLAT, headSha(repo)]);
  const b = await bootScripted(quietWorker(), repo);
  const findings = JSON.stringify(FOUND);
  const report = JSON.stringify({ summary: 'done: added it', changes: [{ path: FILE, kind: 'modified', note: '' }], decisions: [], lessons: [], done_when: [{ criterion: 'it removes', met: true, evidence: 'the test passes' }], findings: [] });
  const reviewed = filed(b, 'add remove(id)', { state: 'done', branch: BRANCHED.branch, base, worktree: repo, reviewFindings: findings, summary: 'done: added it', report });
  const flat = filed(b, 'tidy the readme', { state: 'done', branch: FLAT, base: headSha(repo), worktree: repo, reviewFindings: findings, summary: 'done: tidied' });
  return { b, handlers: handlersFor(b).handlers, reviewed, flat, rows: rowCount(b) };
};

/** One case, whole: a boot of its own, what it saw written out under the case name, and the boot stopped. */
const drove = (label: string, run: (d: Drove) => Promise<Saw>): Promise<Held> => droveOn(label, drive, run);

// ── 1. the typed line reads the record ──────────────────────────────────────────────────────────────────────

const readsTheRecord = (): Promise<Held> =>
  drove('/review N', async (d) => {
    const answer = turnText(await d.b.front.run(`/review ${d.reviewed}`));
    return {
      saw: answer,
      checks: [
        ['the claim itself reaches the developer, not just a count', answer.includes(LINE)],
        ['with what stands in the way said in the word every screen says it in', answer.includes('1 must-fix')],
        ['and the note that does not stand in the way is there too', answer.includes(`nit ${NOTE.path}:${String(NOTE.line)}`)],
        ['no second review is filed — reading is free', rowCount(d.b) === d.rows],
        ['and it says how to buy another, so the door is still there', answer.includes(`/review ${d.reviewed} again`)],
      ],
    };
  });

// ── 2. `again` still spends ─────────────────────────────────────────────────────────────────────────────────

const againStillSpends = (): Promise<Held> =>
  drove('/review N again', async (d) => {
    const answer = turnText(await d.b.front.run(`/review ${d.reviewed} again`));
    // The review it just filed is a real worker on a real pool: let it finish before the store closes under it.
    await untilQuiet(d.b.bus, SETTLE_MS);
    const rows = d.b.store.tasks();
    const review = (rows.ok ? rows.value : []).find((r) => r.reviewOf === d.reviewed);
    return {
      saw: answer,
      checks: [
        ['a fresh review is filed when it is asked for by name', rowCount(d.b) === d.rows + 1],
        ['…against the task it reviews', review?.reviewOf === d.reviewed],
        ['…and the answer names the row it is on', answer.includes(`reviews #${d.reviewed}`)],
      ],
    };
  });

// ── 3. the /report modal draws what the review found ────────────────────────────────────────────────────────

/** Every glyph the report screen would paint, as one string: what a person actually sees. */
const painted = (rows: ReturnType<typeof reportScreen>['rows']): string => rows.map((r) => r.cells.map((c) => c.text).join('')).join('\n');

const reportDrawsThem = (): Promise<Held> =>
  drove('/report N', async (d) => {
    const view = await openedView(clientOn(d.handlers), { kind: 'report', arg: d.reviewed, at: 0 }, () => ({ now: 0 }));
    const screen = view?.kind === 'report' ? painted(reportScreen(view.report).rows) : '';
    return {
      saw: screen,
      checks: [
        ['the modal is built at all', view?.kind === 'report'],
        ['the must-fix is on the screen, with its place', screen.includes('must-fix') && screen.includes(`${FILE}:${String(AT)}`)],
        ['…and its claim, which is the part the drive never saw', screen.includes('remove(id) drops the whole store')],
        ['the acceptance ticks the worker wrote are still there beside it', screen.includes('it removes')],
      ],
    };
  });

// ── 4. `^G` on a branch that diffs against nothing ──────────────────────────────────────────────────────────

const pressedOnAFlatBranch = (): Promise<Held> =>
  drove('^G on a flat branch', async (d) => {
    const lines: string[] = [];
    const reviewer = createReviewer({ client: clientOn(d.handlers), say: (t) => lines.push(t), io: { handOver: () => Promise.resolve(ok(0)) }, env: {}, get: () => null, set: () => undefined, focus: () => undefined });
    await reviewer.open(d.flat);
    const spoke = lines.join('\n');
    return {
      saw: spoke,
      checks: [
        ['it still says there are no hunks to walk', spoke.includes('nothing changed on that branch')],
        ['…and then says what the review found, instead of ending there', spoke.includes(LINE)],
      ],
    };
  });

await runEval<Checks>({
  id: 'e136',
  casesPath: 'src/evals/sets/e136.jsonl',
  defaultLimit: 4,
  columns: [OK_COLUMN, { key: 'passed', label: 'accept lines held', align: 'right' }],
  footer: 'gate: /review N reads the review on record and files nothing · /review N again still buys one · /report N draws the findings · ^G says them where there is no hunk to walk',
  run: async () => [
    await caseGroup('e136', 'stored-findings', [
      ['e136-01 /review reads the record', readsTheRecord],
      ['e136-02 /review … again still spends', againStillSpends],
      ['e136-03 /report draws the findings', reportDrawsThem],
      ['e136-04 ^G says them where nothing diffs', pressedOnAFlatBranch],
    ]),
  ],
});
