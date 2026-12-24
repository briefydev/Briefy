// A PR body as a senior engineer writes one (the owner, 2026-09-26: "looking like giant"): the summary, a few changes,
// how it was tested, one small line at the foot — never the brief the worker was handed. The foot names the sealed
// log by the start of its fingerprint (2026-09-25), and says nothing of a log that is not sealed yet.
import { describe, expect, it } from 'vitest';
import { seedStore } from '../memory/fixture.js';
import type { Finding } from '../core/hunks.js';
import { plainSummary, prTitle, proofBody } from './pr-body.js';
import { leftUnfixed, setDown } from './severity.js';
import { verifyWorktree } from './verify.js';
import { verifiedRows } from './verified-check.js';
import { emptyReport } from '../workers/report.js';
import { commitFiles, fixtureRepo, headSha } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';

const BRIEF = 'Build Orders page with status tabs\nDone when: the change is committed on the task branch\nSpec:\nAccept: WHEN the page loads, THE SYSTEM SHALL show every order\nEvidence: report every Accept line';
const body = (store: ReturnType<typeof seedStore>, summary = 'Added the Orders page.'): string => proofBody(store, { id: '4', brief: BRIEF, summary });

const withReport = (changes: number): ReturnType<typeof seedStore> => {
  const store = seedStore([]);
  store.ensureTask('4', BRIEF, 'implement');
  const files = Array.from({ length: changes }, (_, i) => ({ path: `src/f${String(i)}.ts`, kind: 'added', note: `part ${String(i)}` }));
  store.updateTask('4', { report: JSON.stringify({ kind: 'report', summary: 'x', confidence: 1, changes: files, decisions: [], findings: [], lessons: [], open_questions: [], done_when: [] }) });
  return store;
};

describe('a PR body a reviewer reads', () => {
  it('is the summary, the changes and the testing — never the brief’s contract lines', () => {
    const said = body(withReport(2));
    expect(said.startsWith('Added the Orders page.')).toBe(true);
    expect(said).toContain('**Changes**\n- `src/f0.ts` — part 0\n- `src/f1.ts` — part 1');
    expect(said).toContain('**Testing**\n- checks: ');
    for (const gone of ['What was asked', 'Accept:', 'Evidence:', 'Done when', 'Full report']) expect(said).not.toContain(gone);
    // No model, cost or log mark on a page other people read (2026-12-13).
    expect(said.split('\n').at(-1)).toBe('<sub>Opened by Briefy</sub>');
  });

  it('says the repo’s own checks, never the verifier’s contract with its worker', () => {
    const store = withReport(0);
    const checks = ['brief', 'committed', 'summary', 'checks', 'suite held', 'constraints', 'test', 'lint'].map((name) => ({ name, ok: true, evidence: '', rule: '' }));
    store.appendEvent({ type: 'task.verified', taskId: '4', passed: true, checks, seq: 1, at: 1 });
    expect(body(store)).toContain('- checks: test ✓ · lint ✓\n');
    expect(body(store)).not.toContain('**Changes**');
  });

  // The row that says no check of the project's proved the work is Briefy's own, and never one of the checks that did.
  it('never lists Briefy’s own word that nothing proves the work as a check, and still lists a project’s check of that name', () => {
    const line = (...checks: readonly { readonly name: string; readonly declared?: true; readonly warning?: true }[]): string | undefined => {
      const store = withReport(0);
      store.appendEvent({ type: 'task.verified', taskId: '4', passed: true, checks: ['committed', 'summary', 'checks'].map((name): { readonly name: string } => ({ name })).concat(checks).map((c) => ({ ...c, ok: true, evidence: '', rule: '' })), seq: 1, at: 1 });
      return body(store).split('\n').find((l) => l.startsWith('- checks: '));
    };
    const unproven = { name: 'proven', warning: true } as const, test = { name: 'test', declared: true } as const;
    expect([line(unproven), line(test, unproven), line(test), line({ name: 'proven', declared: true })]).toEqual(['- checks: none declared — this repo names no checks', '- checks: test ✓', '- checks: test ✓', '- checks: proven ✓']);
    // An older verdict names the row `proven`; a check the project declares under either name is still its own.
    expect([line({ ...unproven, name: 'project check' }), line({ name: 'project check', declared: true })]).toEqual(['- checks: none declared — this repo names no checks', '- checks: project check ✓']);
  });

  // The verdict is the verifier's own, in a repo whose one check covers only its docs.
  it('says a declared check that covers none of the change did not run, never that it passed or that none is declared', async () => {
    const dir = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [{ name: 'docs', run: 'true', covers: ['docs/**'] }] }) }, 'base'), base = headSha(dir);
    await commitFiles(dir, { 'sum.js': 'export const sum = (a, b) => a + b;\n' }, 'add sum');
    const v = await verifyWorktree({ jail: unjailed(), cwd: dir, base, mode: 'implement', report: emptyReport({ summary: 'add sum', changes: [{ path: 'sum.js', kind: 'added', note: '' }] }), sentBack: () => true });
    const line = (rows: ReturnType<typeof verifiedRows>): string | undefined => {
      const store = withReport(0);
      store.appendEvent({ type: 'task.verified', taskId: '4', passed: true, ungated: v.ungated === true, ...rows, seq: 1, at: 1 });
      return body(store).split('\n').find((l) => l.startsWith('- checks: '));
    };
    const rows = verifiedRows(v), test = { name: 'test', ok: true, evidence: '', rule: '', declared: true as const };
    expect([line(rows), line({ checks: [...rows.checks, test] }), line({ checks: [{ name: 'checks', ok: false, evidence: '.briefy.json does not read', rule: '' }] })])
      .toEqual(['- checks: none ran on this change — not run: docs', '- checks: docs not run · test ✓', '- checks: none recorded']);
  });

  // What a check printed is its own words: only the verdict's fields say whether it ran.
  it('marks a check by the verdict’s fields whatever its output begins with, and names the checks the change itself adds', () => {
    const line = (checks: readonly { readonly name: string; readonly ok: boolean; readonly evidence: string; readonly declared?: true; readonly notChecked?: true }[], own?: readonly { readonly name: string; readonly ok: boolean; readonly evidence: string }[]): string | undefined => {
      const store = withReport(0), rows = (of: typeof checks) => of.map((c) => ({ ...c, rule: '' }));
      store.appendEvent({ type: 'task.verified', taskId: '4', passed: true, checks: rows(checks), ...(own === undefined ? {} : { own: rows(own) }), seq: 1, at: 1 });
      return body(store).split('\n').find((l) => l.startsWith('- checks: '));
    };
    const ran = [{ name: 'test', ok: true, evidence: 'not run: 3 optional suites\n12 passed', declared: true }, { name: 'lint', ok: false, evidence: 'did not run 2 rules; 1 error', declared: true }] as const;
    const contract = { name: 'checks', ok: true, evidence: 'ungated' };
    expect([line(ran), line([...ran, { name: 'types', ok: false, evidence: 'no answer', declared: true, notChecked: true }]), line([contract], [{ name: 'render', ok: true, evidence: '' }]), line([contract])])
      .toEqual(['- checks: test ✓ · lint ✗', '- checks: test ✓ · lint ✗ · types not run', '- checks: none declared before this change — added by it: render ✓', '- checks: none declared — this repo names no checks']);
  });

  // GitHub reads `fix #5` in a body as "close issue 5 of this repo at the merge": Briefy's task numbers are not its issues.
  it('names a fix round by Briefy’s task number in words GitHub reads as no issue, and closes none', () => {
    const store = withReport(0);
    store.ensureTask('5', 'Fix what the review found', 'implement');
    store.updateTask('5', { reviewOf: '4', summary: 'tightened the guard' });
    expect(body(store)).toContain('- review: its must-fix were fixed and re-checked clean\n  - fix (Briefy task 5) — tightened the guard\n');
    store.updateTask('4', { reviewFindings: JSON.stringify([{ severity: 'must-fix', path: 'src/a.ts', line: 3, claim: 'the guard is open', suggestion: '' }]) });
    const said = body(store);
    expect(said).toContain('  - fix (Briefy task 5): queued — tightened the guard\n');
    expect(said).not.toMatch(/#\d/u);
  });

  // The one fix round can end with a must-fix's check still red: it is kept as a note, so it no longer reads as blocking.
  // Its words stay in the folded notes; the line everyone reads carries the count alone.
  it('counts a must-fix not shown fixed, and never says none blocking over one', () => {
    const must = { severity: 'must-fix', path: 'src/secret.ts', line: 3, claim: 'the guard is open' }, nit = { ...must, severity: 'nit', claim: 'name the constant' };
    const left = leftUnfixed(must, 'its one fix round is spent and its check is still red'), fixed = setDown(must, 'its check passes after the one fix round');
    const line = (...found: readonly Finding[]): string | undefined => {
      const store = withReport(0);
      store.updateTask('4', { reviewFindings: JSON.stringify(found) });
      const [seen = '', notes = ''] = body(store).split('<details>');
      expect([seen.includes(must.claim), seen.includes(must.path), notes.includes(found[0]?.claim ?? '')]).toEqual([false, false, true]);
      return seen.split('\n').find((l) => l.startsWith('- review: '));
    };
    expect([line(left), line(left, nit, left), line({ ...left, superseded: 'not now' })]).toEqual(['- review: 1 must-fix not shown fixed', '- review: 2 must-fix not shown fixed, 1 nit', '- review: 1 nit, none blocking']);
    const unread = withReport(0);
    unread.updateTask('4', { reviewFindings: JSON.stringify([left]), review: { state: 'failed', blocking: 0, other: 1, confidence: null, upTo: '' } });
    expect(body(unread)).toContain('- review: not reviewed — the last review did not read the change · 1 must-fix not shown fixed\n');
    expect([line(nit), line(fixed), line(must, nit)]).toEqual(['- review: 1 nit, none blocking', '- review: 1 nit, none blocking', '- review: 1 must-fix, 1 nit']);
  });

  it('lists five changes and counts the rest', () => {
    const said = body(withReport(8));
    expect(said).toContain('- `src/f4.ts` — part 4\n- and 3 more files');
    expect(said).not.toContain('src/f5.ts');
  });

  // The owner's pick, 2026-12-12: the summary's words stand as written; only a Briefy id GitHub would mislink is titled.
  it('uses stored work titles for Briefy ids, and keeps every other word and machine reference as written', () => {
    const store = withReport(0);
    store.updateTask('4', { name: 'Orders page' });
    const goal = store.addGoal('Ship orders. More detail.');
    if (!goal.ok) throw goal.error;
    const said = proofBody(store, { id: '4', brief: 'GitHub issue #7', summary: `Finished goal ${goal.value} with task #4; the goal branch passed. Checks for goals pass; g999 is unavailable.\nRun \`/pr ${goal.value}\` or /pr ${goal.value}; see [goal ${goal.value}](https://example.com/${goal.value}).\n<!-- briefy:goal ${goal.value} -->\nChanged \`src/harness/goal-check.ts\` and goal-check.ts, goal.ts and src/goal/check.ts in PR #7.\nRefs #4 and #12; see #4 and #12 (#4) (#12). Fixes #4; Resolves #12; pull request #4; issue #12.\nFinished the goal. Checks for goals. Use goal-based and goals-based planning.` });
    expect(said.startsWith('Finished Ship orders with Orders page; the goal branch passed. Checks for goals pass; g999 is unavailable.')).toBe(true);
    // Only the filing's own field closes an issue (`issues.test.ts`): issues a brief names, in any words, close none.
    const quoted = proofBody(store, { id: '4', brief: 'Fix login\n\nSame as GitHub issue #3, which was closed.\nGitHub issue #3\n\nGitHub issue #9', summary: 'Fixed it.' });
    expect(quoted).not.toContain('Closes #');
    expect(said).toContain(`Run \`/pr ${goal.value}\` or /pr ${goal.value}; see [Ship orders](https://example.com/${goal.value}).`);
    expect(said).toContain(`<!-- briefy:goal ${goal.value} -->\nChanged \`src/harness/goal-check.ts\` and goal-check.ts, goal.ts and src/goal/check.ts in PR #7.`);
    expect.soft(said).toContain('Refs #4 and #12; see #4 and #12 (#4) (#12). Fixes #4; Resolves #12; pull request #4; issue #12.');
    expect.soft(said).toContain('Finished the goal. Checks for goals. Use goal-based and goals-based planning.');
    expect(proofBody(store, { id: goal.value, brief: '', summary: '' })).toBe('Ship orders\n\n<sub>Opened by Briefy</sub>');
  });

  // 2026-11-26: the chat's 72-cell label (`ui/work-title.ts`) reached this page, which would say the work cut short.
  it('says the work by every word of its ask, never by the chat’s one-row label', () => {
    const ask = 'Replace the per-PR before/after-video questions with one per-repo "film PRs" setting (on|off, default on), open the PR before filming, and attach any video afterwards';
    const store = seedStore([]);
    store.ensureTask('4', `${ask}. More.`, 'implement');
    const goal = store.addGoal(`${ask}. More.`);
    if (!goal.ok) throw goal.error;
    expect(proofBody(store, { id: '4', brief: '', summary: '' }).split('\n')[0]).toBe(ask);
    expect(proofBody(store, { id: '4', brief: '', summary: `Finished goal ${goal.value} with task #4.` }).split('\n')[0]).toBe(`Finished ${ask} with ${ask}.`);
  });

  it('titles the four real PRs by their changes instead of repeating the ask', () => {
    const cases = [
      {
        brief: 'One task, from main: give the E162 race bench a lean switch so the G1',
        summary: 'Add BENCH_LOOP=lean to E162 declarations, metrics and sample summaries',
        subject: 'Add lean loop selection to the race bench',
        title: 'Add lean loop selection to the race bench',
      },
      {
        brief: 'Build on main',
        summary: 'Preserve sentence grammar around title references',
        subject: 'Remove reference wording from pull request titles',
        title: 'Preserve sentence grammar around title references',
      },
      {
        brief: 'Fix two causes on current main 451788e',
        summary: '',
        subject: 'Fix both causes of missed review feedback',
        title: 'Fix both causes of missed review feedback',
      },
      {
        brief: "One task, root fix: make PR fix briefs carry each red check'",
        summary: "Include each failed job's log in PR fix briefs",
        subject: 'Keep failed check logs in fix briefs',
        title: "Include each failed job's log in PR fix briefs",
      },
    ];
    for (const row of cases) {
      expect.soft(prTitle(row.brief, row.summary, row.subject), row.brief).toBe(row.title);
    }
  });

  it('titles it with the line’s own words, never cuts inside a word, and marks the cut (proof run 12)', () => {
    expect(prTitle('Scaffold Vite+React+TypeScript+Tailwind project with app shell (collapsible sidebar, top bar)\nDone when: x')).toBe('Scaffold Vite+React+TypeScript+Tailwind project with app…');
    expect(prTitle('Build the Orders page with status tabs and a data table, using the shared mock data')).toBe('Build the Orders page with status tabs and a data table…');
    expect(prTitle('Skip the migration step in CI, unless the schema files changed since the last release')).toBe('Skip the migration step in CI, unless the schema files…');
    expect(prTitle('Add dark mode')).toBe('Add dark mode');
    expect(prTitle('Fix: the login redirect loops')).toBe('Fix: the login redirect loops');
    const long = prTitle(`Make ${'every shared action '.repeat(20)}available`);
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long).toBe('Make every shared action every shared action every shared…');
  });

  // Goal g241 (2026-10-30): a goal carried over opens "Starting from branch carry/g224 (…), finish this goal: …", and its
  // title took the branch — a PR title says what changed in words, as a commit subject does (AGENTS.md "Commits").
  it('titles a line that opens on a branch and an id by what it asks, in words', () => {
    const title = prTitle("Starting from branch carry/g224 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Make every common action one key or one click, with no typed command. The owner asked.");
    expect(title).toBe('Make every common action one key or one click, with no…');
    expect(prTitle('Root fix: a goal\'s "Review gN against its Done when" check runs on the cheapest model')).not.toMatch(/\bgN\b/u);
  });

  it('keeps meaningful opening words and removes references before a colon or comma', () => {
    expect(prTitle('Fix g276 publication: its goal-check.ts and goal-gap.ts ownership and awaited-delivery checks')).toBe('Fix publication: its goal-check.ts and goal-gap.ts…');
    expect(prTitle("Extend g255's batched PR landing path: which already has the task's atomic batch renewal")).toBe('Extend batched PR landing path: which already has the…');
    expect(prTitle('Fix #276: preserve goal publication')).toBe('Preserve goal publication');
    expect(prTitle('Fix: Review gN')).toBe('Fix: Review');
    expect(prTitle('Fix task 12 publication')).toBe('Fix publication');
    expect(prTitle('Fix defaced labels')).toBe('Fix defaced labels');
  });

  it.each([
    ['Move task 5 to done', 'Move to done'],
    ["Extend branch feat/batched-landing to publish goals, which already has the task's atomic batch renewal", "Extend to publish goals, which already has the task's…"],
  ])('preserves the action before "to" when removing references from "%s"', (line, title) => {
    expect(prTitle(line)).toBe(title);
  });

  it.each([
    ['Merge PR #5 into main', 'Merge into main'],
    ['Merge PR #5', 'Merge'],
    ['Cherry-pick commit abcdef1 into main', 'Cherry-pick into main'],
    ['Cherry-pick commit abcdef1', 'Cherry-pick'],
    ['Add support for PR 12 comments', 'Add support for comments'],
    ['Show warnings in PR #12 comments', 'Show warnings in comments'],
    ['Fix the bug in commit abcdef1 that crashes', 'Fix the bug that crashes'],
    ['Fix the bug from PR #12 which crashes', 'Fix the bug which crashes'],
    ['Bring the fix by merging commit abcdef1 into main', 'Bring the fix into main'],
    ['Bring the fix by cherry-picking commit abcdef1 into main', 'Bring the fix into main'],
  ])('keeps sentence relations and actions around the reference in "%s"', (line, title) => {
    expect(prTitle(line)).toBe(title);
  });

  it('titles the missing review fix without its PR, destination branch or commit references', () => {
    expect(prTitle('Bring the review fix that PR #63 is missing onto its branch fix/root-cause-port by merging commit 5516feed …')).toBe('Bring the review fix that is missing');
  });

  it('titles the blocking review investigation without its review or task references', () => {
    expect(prTitle('Find the exact reason review #4059 of task #3875 recorded a blocking finding')).toBe('Find the exact reason a review recorded a blocking finding');
  });

  it('prefers a usable summary, then the branch subject, and uses the ask only without either', () => {
    const summary = 'Keep sibling review fixes on their pull request\nOther details';
    expect(prTitle('Task #3875 PR #63 branch fix/root-cause-port\nDone when: x', summary)).toBe('Keep sibling review fixes on their pull request');
    expect(prTitle('Fix #3875', 'Preserve review feedback on the current HEAD.')).toBe('Preserve review feedback');
    expect(prTitle('Add dark mode', summary, 'Add a color setting')).toBe('Keep sibling review fixes on their pull request');
    expect(prTitle('Add dark mode', 'Added theme settings. Also fixed saved choices.', 'Save theme choices')).toBe('Save theme choices');
    expect(prTitle('Add dark mode', '### Summary', 'Save theme choices')).toBe('Save theme choices');
    expect(prTitle('Add dark mode', 'the', 'Save theme choices')).toBe('Save theme choices');
    expect(prTitle('Add dark mode', '', '#4059')).toBe('Add dark mode');
    const detailed = 'Keep every review result visible after publishing changes together with a matching summary';
    expect(prTitle('Build on main', detailed, 'Keep review results visible')).toBe('Keep review results visible');
    expect(prTitle('Build on main', detailed)).toBe('Keep every review result visible after publishing changes…');
    expect(prTitle('Build on main', '', detailed)).toBe('Keep every review result visible after publishing changes…');
    expect(prTitle('Build on main', 'x'.repeat(61))).toBe(`X${'x'.repeat(58)}…`);
    // A subject Briefy cut itself says so in the title made of it.
    expect(prTitle('Build on main', '', 'Skip the migration step in CI unless the…')).toBe('Skip the migration step in CI unless…');
    const exact = 'Keep every review result visible after publishing the change';
    expect(prTitle('Build on main', exact, 'Use the summary')).toBe(exact);
    expect(prTitle('Bring the missing fix from task #12 onto branch fix/root-cause-port by merging commit 5516feed', 'the')).toBe('Bring the missing fix');
    expect(prTitle('Task #3875 PR #63', '#4059')).toBe('Update work');
    expect(prTitle('')).toBe('Update work');
  });

  it('removes doubled words and dangling articles after deleting references', () => {
    expect(prTitle('Fix the #12 the missing caption and its')).toBe('Fix the missing caption');
    expect(prTitle('Keep every review result visible after publishing changes together with a matching summary')).toBe('Keep every review result visible after publishing changes…');
    expect(prTitle('Keep every review result visible after publishing changes by merging work')).toBe('Keep every review result visible after publishing changes…');
    expect(prTitle('Apply the missing fix onto that branch feature/review-port by merging commit 5516feed')).toBe('Apply the missing fix');
  });

  it.each([
    ['Start from fix/x, fix all eight findings', 'Fix all eight findings'],
    ['Starting from branch fix/y: do Z', 'Do Z'],
    ['Starting from branch feature/review-port: fix the missing caption', 'Fix the missing caption'],
    ['Task #12: Add X', 'Add X'],
    ['Start from fix/x, Fix g276 publication: its goal-check.ts ownership', 'Fix publication: its goal-check.ts ownership'],
  ])('removes opening framing from "%s"', (line, title) => {
    expect(prTitle(line)).toBe(title);
  });

  it('drops what a worker says of its own process', () => {
    expect(plainSummary('Scaffolded the app shell on the existing detached HEAD: sidebar and top bar. Added 7 tests. Committed as a single commit.')).toBe('Scaffolded the app shell: sidebar and top bar. Added 7 tests.');
    expect(plainSummary('Built the Settings page. Committed on the current HEAD.')).toBe('Built the Settings page.');
    // A word inside a sentence is the sentence's: only a sentence about committing goes.
    expect(plainSummary('Fixed drafts that vanished once committed.')).toBe('Fixed drafts that vanished once committed.');
    // A held goal's row carries Briefy's hold after its summary; `/pr gN` opens its pull request without it.
    const held = 'Added the Orders page. · not taken — its review is not clean · not taken — /merge g1 lands it';
    expect([plainSummary(held), plainSummary('not taken — a merge was refused'), plainSummary('Orders were not taken — fixed.')]).toEqual(['Added the Orders page.', '', 'Orders were not taken — fixed.']);
    expect([body(seedStore([]), held).includes('not taken'), prTitle(BRIEF, 'Added the Orders page · not taken — /merge g1 lands it', '')]).toEqual([false, 'Added the Orders page']);
  });
});
