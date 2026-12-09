import { describe, expect, it } from 'vitest';
import { ackOf, compileIntent, DEFAULT_DONE, kindAssumed, modeOf, briefLine, briefInvestigatesOnly, parseBriefLine, piecesOf, saysOneTask, structuredIntent, withoutOneTask } from './intent.js';
import { assumedLine, openingsOf } from '../harness/openings.js';

// F-e69 file ledger: run.ts + sets/e69.jsonl, M16 16.3.
// The five exact helper ids below keep THIN/FULL, DEFAULT_DONE.implement and each original predicate.
// e69-wiring (R20: helper-only coverage missed a disconnected front) moves to E41's own run/set:
// every dial assumes, plan included (the owner, 2026-11-30: no card for starting asked-for work).
// These unit cases replace only the deterministic helper loop; the actual front journey survives in E41.
describe('E69 — openings in a compiled intent (M16 16.3)', () => {
  const openThin = (): ReturnType<typeof openingsOf> => openingsOf(compileIntent('add a health endpoint'), { defaults: DEFAULT_DONE.implement });
  it('e69-thin-opens — a thin line leaves something open', () => {
    expect(openThin().length).toBeGreaterThan(0);
  });
  it('e69-else-assumes — the row says what was assumed', () => {
    const open = openThin();
    const line = assumedLine(open);
    expect(line.startsWith('assumed ')).toBe(true);
    for (const opening of open) expect(line).toContain(opening.assumption);
  });
  it('e69-full-quiet — a complete line leaves nothing open', () => {
    expect(openingsOf(compileIntent('add a health endpoint in src/server.ts; done when GET /health returns 200'), { defaults: DEFAULT_DONE.implement })).toEqual([]);
  });
  it('e69-no-card — an unscanned repo is never asked about', () => {
    for (const opening of openThin()) expect(opening.question).not.toContain('repo');
  });
});

// F-e14 preservation ledger — E14, R14/pain 14 (96c7f8d99, 2026-08-28).
// Each row keeps its original corpus id/input from sets/e14.jsonl; its destination is
// core/intent.test.ts > "E14 brief fidelity > $id keeps constraints, done-when and mode".
// The exact fields below strengthen every original case-insensitive substring predicate.
// Removal reason: the standalone run exercises only compileIntent, the same seam called here.
// No corpus row, negative or threshold is discarded; existing mode/regression cases below stay.
describe('E14 brief fidelity', () => {
  const defaults = {
    implement: ['the change is committed on the task branch', 'existing tests still pass'],
    investigate: ['a report answers the question with file paths as evidence'],
    review: ['findings listed by severity with file:line, nothing else'],
    browse: ['the page state after the action is reported, with what was clicked or typed'],
  };
  it.each(([
    ['e14-01', 'add a README that explains the app, but keep it under 40 lines, and test that npm start still works', ['keep it under 40 lines'], ['test that npm start still works'], 'implement'],
    ['e14-02', 'fix the flaky test in file4.ts; do not touch the fixtures; make sure ci is green', ['do not touch the fixtures'], ['make sure ci is green'], 'implement'],
    ['e14-03', 'open the browser at https://staging.acme.example and check the login flow works', [], null, 'browse'],
    ['e14-04', 'review PR #12 for security issues only', [], null, 'review'],
    ['e14-05', 'check why the github action failed', [], null, 'investigate'],
    ['e14-06', 'deploy the edge functions to staging, without touching prod, then verify the health endpoint returns 200', ['without touching prod'], ['verify the health endpoint returns 200'], 'implement'],
    ['e14-07', 'rename area1 to core across the repo - carefully, nothing should break - and test each shape', ['carefully, nothing should break'], ['test each shape'], 'implement'],
    ['e14-08', 'apply the migration on dev only, never on prod, so that the companion table exists', ['never on prod'], ['so that the companion table exists'], 'implement'],
    ['e14-09', 'move ACM-78 to In Review and give me a commit message', [], null, 'implement'],
    ['e14-10', 'write the para again but shorter, no marketing words, until it fits one screen', ['shorter', 'no marketing words'], ['until it fits one screen'], 'implement'],
    ['e14-11', 'tell me what database are we using', [], null, 'investigate'],
    ['e14-12', 'create a linear issue under the parent issue, keep it neutral and professional', ['keep it neutral and professional'], null, 'implement'],
  ] as const).map(([id, input, constraints, doneWhen, mode]) => ({ id, input, constraints, doneWhen, mode })))('$id keeps constraints, done-when and mode', ({ input, constraints, doneWhen, mode }) => {
    expect(compileIntent(input)).toMatchObject({ constraints, doneWhen: doneWhen ?? defaults[mode], mode });
  });
});

describe('intent compiler', () => {
  it('splits a paragraph into task, constraints and done-when', () => {
    const i = compileIntent('add a README that explains the app, but keep it under 40 lines, and test that npm start still works');
    expect(i.task).toBe('add a README that explains the app');
    expect(i.constraints).toEqual(['keep it under 40 lines']);
    expect(i.doneWhen).toEqual(['test that npm start still works']);
    expect(i.mode).toBe('implement');
  });
  it('defaults done-when by mode and picks modes deterministically', () => {
    expect(compileIntent('rename area1 to core').doneWhen[0]).toContain('committed');
    expect(modeOf('open the browser at https://staging.example.com and check the login')).toBe('browse');
    expect(modeOf('review PR #12')).toBe('review');
    expect(modeOf('check why the github action failed')).toBe('investigate');
    expect(modeOf('deploy the edge functions to staging')).toBe('implement');
  });
  it('keeps a later audit mention from turning a build goal into review', () => {
    expect(modeOf("File this as a goal (goal: true): build g53's six batches, so the gate enforces the strict test rule. The audit #824 designed them.")).toBe('implement');
    expect(modeOf('audit PR #12, build a fix')).toBe('review');
    expect(modeOf('review PR #12, update the changelog')).toBe('review');
  });
  // "Fix the two tests … since PR #8" and "Repair the four tests … in PR #8" ran as reviews and ended done with nothing
  // fixed. A rule that lets the opening verb win makes writers of lines that only read, so the kind stays and is said.
  it('says what kind it assumed for a line that opens with a change and is filed to read or to run', () => {
    const review = 'a review that changes no code, since the line names a pull request or an audit';
    for (const line of ['Fix the two tests switched off on main since PR #8', 'One task. Repair the four tests the audit found', 'please update the changelog for the pull request']) {
      expect([line, modeOf(line), kindAssumed(line, modeOf(line))]).toEqual([line, 'review', review]);
    }
    for (const line of ['review PR #12, update the changelog', 'Write a review of PR #12', 'audit PR #12, build a fix', 'Fix nothing in PR #8 and say what it changes', 'check PR #8']) {
      expect([line, modeOf(line), kindAssumed(line, modeOf(line))]).toEqual([line, 'review', null]);
    }
    const upon = 'Build on the existing switch so that it holds a second lamp';
    expect([modeOf(upon), kindAssumed(upon, 'run')]).toEqual(['run', 'a run that commits nothing, since the line opens with build']);
    expect([kindAssumed('build the site', 'run'), kindAssumed('Fix the two tests', 'implement')]).toEqual([null, null]);
    const filed = compileIntent('Fix the flaky test from PR #8, keep the names');
    expect(openingsOf(filed, { defaults: DEFAULT_DONE[filed.mode], kind: review })).toEqual([{ question: 'change code, or only read and report?', assumption: review }]);
    expect(openingsOf(filed, { defaults: DEFAULT_DONE[filed.mode], kind: null })).toEqual([]);
    // A refused goal's fallback lets a leading build verb win, and repair is one.
    expect(modeOf('Repair the four tests switched off in PR #8', { goalFallback: true })).toBe('implement');
  });
  it('classifies writing a PR review as review for typed and structured tasks', () => {
    const words = 'Write a review of PR #12';
    expect(modeOf(words)).toBe('review');
    expect(compileIntent(words).mode).toBe('review');
    expect(structuredIntent({ task: words, constraints: [], doneWhen: [] }).mode).toBe('review');
  });
  it('keeps dotted words whole: a file name is not three clauses', () => {
    expect(compileIntent('add c.txt naming what a.txt says').task).toBe('add c.txt naming what a.txt says');
    expect(compileIntent('fix the crash in src/index.js. then note it in README.md').task).toBe('fix the crash in src/index.js; note it in README.md');
    expect(compileIntent('pin node 24.18.0 in package.json').task).toBe('pin node 24.18.0 in package.json');
  });
  it('renders an ack that shows what will be done, not what was typed', () => {
    const said = 'delegate: fix the flaky test; do not touch the fixtures; make sure ci is green';
    const ack = ackOf(compileIntent(said), { said, id: '7' });
    expect(ack).toBe('→ implement #7: fix the flaky test\nconstraints: do not touch the fixtures\ndone when: make sure ci is green');
  });
  it('does not read my own sentence back to me when the compiler kept it', () => {
    const said = 'add a test that clearQueue leaves the already-running job alone';
    const ack = ackOf(compileIntent(said), { said, id: '1' });
    expect(ack).toBe('→ implement #1 · done when: the change is committed on the task branch · existing tests still pass');
    expect(ack.split('\n')).toHaveLength(1);
  });

  it('round-trips the brief, so nothing downstream has to re-derive it from line 0 (A4)', () => {
    const i = compileIntent('add caching to the fetcher; without adding a dependency; make sure the suite still passes');
    const back = parseBriefLine(briefLine(i));
    expect(back).toEqual({ task: i.task, constraints: i.constraints, doneWhen: i.doneWhen });
    // The defect it closes: the reviewer used to be handed only this.
    expect(briefLine(i).split('\n')[0]).toBe(i.task);
    expect(back.constraints).toContain('without adding a dependency');
  });

  it('does not read a clause out of the task line itself (R20 review)', () => {
    const i = compileIntent('Constraint: never touch the vendored files');
    expect(parseBriefLine(briefLine(i))).toEqual({ task: i.task, constraints: i.constraints, doneWhen: i.doneWhen });
    expect(parseBriefLine(briefLine(i)).constraints).toEqual([]);
  });
});

// The owner's #40, 2026-09-03: the front wrote the brief, its last clause named the page the developer would
// open, and the classifier read that clause instead of the ask — so the task that existed to write files was
// filed `browse`, where writing files was refused. A verb that claims the line wins; a page mention decides
// only what no verb claimed.
describe('the mode follows the ask, not a phrase further down the brief', () => {
  const brief40 = 'Goal: scaffold a minimal Next.js hello-world app in this repo so the developer can open it in a browser at http://localhost:3000.\n\nContext: the current branch is essentially empty.';

  it('reads the verb that leads the ask, through a label and a later clause', () => {
    expect(modeOf(brief40)).toBe('implement');
    expect(modeOf('In this repo, scaffold a Next.js app and serve it at localhost:3000')).toBe('implement');
    expect(modeOf('add a title line to notes.txt')).toBe('implement');
    expect(modeOf('fix the crash, then open the page at http://localhost:3000')).toBe('implement');
  });

  it('leaves the page to the lines that are actually about a page', () => {
    expect(modeOf('open the cart page at http://localhost:3000 and click Pay')).toBe('browse');
    expect(modeOf('check the login page in the browser')).toBe('browse');
    // "make sure" is a criterion, not a build (it is how every done-when is written).
    expect(modeOf('make sure the page loads at localhost:3000')).toBe('browse');
  });

  // 2026-11-08: these two were answered `implement` behind their marker, and `investigate` once filed without it.
  const ONLY = 'One task. Investigate only, read and report: architecture review, part ';
  it.each([
    `${ONLY}2 of 6 — Briefy's harness from finished work to main: landing, pull requests, CI and failures.\n\nYour part: the other land*/lands-* files, merge*.ts, the old queue (merge-queue.ts, scripts/gate.sh).\n- 104 "Fix PR #N" tasks in 14 days.\n- Implement 1,030 tasks used 170.0M tokens.\n\nRules: change no files, commit nothing.\n\nReport shape:\n3. Problems: how to prove it is fixed (rank, title, fix size).\n4. Delete or merge: second ways to do one job.`,
    `${ONLY}6 of 6 — let Briefy's workers write artifacts a user can see.\n\nYour part: research and design; build nothing.`,
    'One task, investigate only, no edits',
    'One task: please investigate only. Do not change code',
    'One task. Investigate only, fix nothing',
  ])('keeps a line that says it only investigates read-only behind its marker: %s', (line) => {
    expect(modeOf(line)).toBe('investigate');
    expect(compileIntent(`delegate: ${line}`).mode).toBe('investigate');
    expect(briefInvestigatesOnly(briefLine(compileIntent(line)))).toBe(true);
  });

  // Every one is a writer before that reading, and stays one: the words are its subject, or it goes on to ask for a change.
  it.each([
    'Investigate only the parser, fix the crash there',
    'Investigate only tasks are filed as implement, fix modeOf in src/core/intent.ts',
    'Investigate only src/a.ts.\nFix it in src/a.ts',
    'One task. Investigate only lines are misread; fix askOf',
    'One task. Investigate only the parser, fix the crash there',
    'One task. Investigate only src/a.ts.\nFix it in src/a.ts',
    'One task. Investigate only. Then fix it',
    'One task. Investigate only, read the code and then fix it',
    'One task. Investigate only, and you should repair modeOf',
    'One task. Investigate only, read and report.\n\n- Change the parser in src/a.ts',
    'One task. Investigate only, read and report.\nDone when: the fix is committed',
    'One task. Find and fix the leak, then investigate only its callers',
    'One task. Investigate the leak and fix it',
    'One task. Build the parser',
  ])('leaves main’s answer to a line that asks for a change: %s', (line) => {
    expect(modeOf(line)).toBe('implement');
  });

  it('moves a writer alone: a review, a page and an unmarked line answer as they did, and no field or refused goal is moved', () => {
    expect(modeOf('One task. Investigate only what PR #12 changes')).toBe('review');
    expect(modeOf('One task. Investigate only, read https://example.com/a')).toBe('browse');
    expect(modeOf('Investigate only. Then fix it')).toBe('investigate');
    expect(modeOf('One task. Investigate only, read and report', { goalFallback: true })).toBe('implement');
    expect(structuredIntent({ task: 'One task. Investigate only, read and report', constraints: [], doneWhen: ['the fix is committed'] }).mode).toBe('implement');
  });

  it('keeps the verbs that mean execute-and-report on the run side (§13 complaint 10)', () => {
    expect(modeOf('build the site')).toBe('run');
    expect(modeOf('test it')).toBe('run');
    // #39, the same session: filed browse, where `npm run dev` is a mutating command and was refused.
    expect(modeOf('run the next js app in the browser that you have created')).toBe('run');
    expect(modeOf('build me an app that tracks expenses')).toBe('implement');
    // Found by driving it (R27): the build shapes RUN excludes are builds, and a page named at the end of one
    // used to take the line back — which is the same defect as #40, one clause further along.
    expect(modeOf('build me a hello world next.js app and open it in the browser at http://localhost:3000')).toBe('implement');
    expect(modeOf('rebuild a fixture set for the parser')).toBe('implement');
  });
});

// R20 review: a fix task's ask is multi-line — the blockers it was filed for are listed under it — and the
// parser took line 0, so a review of a fix task was handed the heading with the blockers gone.
describe('a brief round-trips whatever shape its task is', () => {
  it('keeps a multi-line task whole', () => {
    const intent = { task: 'Fix what the review found. Blockers:\n- src/a.ts:3 no error path\n- src/b.ts:9 leaks', constraints: ['change only what these require\n  preserve  quoted spacing'], doneWhen: ['committed\n  with both blockers fixed'], mode: 'implement' as const };
    const back = parseBriefLine(briefLine(intent));
    expect(back.task).toBe(intent.task);
    expect(back.constraints).toEqual(intent.constraints);
    expect(back.doneWhen).toEqual(intent.doneWhen);
  });

  it('ignores race tails after clauses without changing default acceptance', () => {
    const intent = compileIntent('fix the parser');
    for (const attempt of [1, 2]) {
      const brief = `${briefLine(intent)}\nRace r1 · attempt ${String(attempt)} of 2 · codex`;
      expect(parseBriefLine(brief)).toEqual({ task: intent.task, constraints: [], doneWhen: DEFAULT_DONE.implement });
    }
    expect(parseBriefLine('fix the parser\nConstraint: keep the guard\nowner context').constraints).toEqual(['keep the guard']);
  });

  it('round-trips reserved headings and literal continuation markers inside clauses', () => {
    const passage = 'quoted words\nDone when: keep  spacing\nConstraint: preserve this heading\nSpec:\n| literal marker\n\nlast line  ';
    const intent = { task: 'fix the parser', constraints: [passage], doneWhen: [passage], mode: 'implement' as const };
    expect(parseBriefLine(briefLine(intent))).toEqual({ task: intent.task, constraints: [passage], doneWhen: [passage] });
  });

  it('still reads a task that itself begins with a clause word as one task', () => {
    const intent = { task: 'Constraint: this is the whole ask', constraints: [], doneWhen: ['done'], mode: 'implement' as const };
    expect(parseBriefLine(briefLine(intent)).task).toBe('Constraint: this is the whole ask');
  });
});

/** The front's delegate wrote a markdown brief and the one-line compiler split it on every comma and kept the
 *  bullets — `Done when: Done when:`, `Constraint: keep dependencies to the minimum needed)` — on the owner's #77
 *  (tasks 2026-09-17 row 4). A brief of several lines is read by its lines; a structured one is never re-split. */
describe('a brief of several lines, and a structured one (row 4)', () => {
  const MARKDOWN = ['Goal: create a minimal Vite app in this repo, with a README', 'Done when:', '- `npm run build` passes, with no warnings', '- `vite preview` serves the page, and loading it shows the heading', 'Constraints: keep dependencies to the minimum needed (vite only)', '- do not add a UI framework'].join('\n');

  it.each([
    ['One task, fix X', 'fix X'],
    ['One task, investigate only the already-landed fix described as "one PR per planned work (g276)": (1) inspect the guard, (2) report the cause.', 'investigate only the already-landed fix described as "one PR per planned work (g276)": (1) inspect the guard, (2) report the cause.'],
  ])('honors the explicit single-task prefix in %s', (line, title) => {
    expect(saysOneTask(line)).toBe(true);
    expect(piecesOf(line)).toBe(1);
    expect(piecesOf(line, { numberedOnly: true })).toBe(0);
    expect(withoutOneTask(line)).toBe(title);
  });

  it('counts numbered work by explicit section rather than inferred clause wording', () => {
    const work = '1. add the cache\n2. verify the client\n3. wire X without Y\nkeep them as separate PRs';
    expect(piecesOf(work)).toBe(3);
    expect(piecesOf(work, { numberedOnly: true })).toBe(3);
    expect(piecesOf(`Fix the parser\nDone when:\n${work}`, { numberedOnly: true })).toBe(0);
    expect(piecesOf(`Fix the parser\nConstraints:\n${work}`)).toBe(1);
    expect(piecesOf('Tasks:\n1. add the cache\n2. verify the client\n3. wire X without Y', { numberedOnly: true })).toBe(3);
  });

  it.each(['Done means:', '## Done means', 'Done when:', 'Acceptance criteria:'])('retains numbered acceptance checks under %s without counting tasks', (heading) => {
    const line = `Fix the filing parser\n${heading}\n1. A task is filed once\n2. Every acceptance check reaches its worker\n## Constraints\n- Keep the multiple-task guard`;
    expect(compileIntent(line)).toEqual({
      task: 'Fix the filing parser',
      doneWhen: ['A task is filed once', 'Every acceptance check reaches its worker'],
      constraints: ['Keep the multiple-task guard'],
      mode: 'implement',
    });
    expect(piecesOf(line)).toBe(1);
  });

  it('reads a markdown brief by its lines: labels say what a line is, bullets are dressing, commas are kept', () => {
    const i = compileIntent(MARKDOWN);
    expect(i.task).toBe('create a minimal Vite app in this repo, with a README');
    expect(i.doneWhen).toEqual(['`npm run build` passes, with no warnings', '`vite preview` serves the page, and loading it shows the heading']);
    expect(i.constraints).toEqual(['keep dependencies to the minimum needed (vite only)', 'do not add a UI framework']);
    expect(i.mode).toBe('implement');
    // …and the brief line it becomes reads back as the same three fields.
    expect(parseBriefLine(briefLine(i))).toEqual({ task: i.task, constraints: i.constraints, doneWhen: i.doneWhen });
  });

  it('keeps a structured brief exactly as given: the task whole, the fields as fields', () => {
    const i = structuredIntent({ task: 'Goal: add a footer, a header, and a nav', doneWhen: ['- the footer shows the year'], constraints: ['no new dependencies', ''] });
    expect(i).toEqual({ task: 'add a footer, a header, and a nav', doneWhen: ['the footer shows the year'], constraints: ['no new dependencies'], mode: 'implement' });
    expect(structuredIntent({ task: 'why does the build fail', doneWhen: [], constraints: [] }).doneWhen).toEqual(['a report answers the question with file paths as evidence']);
  });

  it('still reads a markdown brief a model put in the task field, and adds the fields after it', () => {
    const i = structuredIntent({ task: MARKDOWN, doneWhen: ['the README says how to run it'], constraints: [], mode: 'implement' });
    expect(i.doneWhen).toEqual(['`npm run build` passes, with no warnings', '`vite preview` serves the page, and loading it shows the heading', 'the README says how to run it']);
    expect(i.constraints).toEqual(['keep dependencies to the minimum needed (vite only)', 'do not add a UI framework']);
  });

  it('reads an unlabelled second line as one clause, whole', () => {
    const i = compileIntent('add a login page\nonly with the existing auth client, never a new one');
    expect(i.task).toBe('add a login page');
    expect(i.constraints).toEqual(['only with the existing auth client, never a new one']);
  });
});

// Row 41, found live: a goal's plan said "returns a - b" and the task it filed said "returns a; b". The clause split
// read every spaced dash as a pause, so the brief rewrote the person's code — a wrong spec handed to a worker. And
// "add input checks (e.g. reject empty names)" was filed as "(e.g; reject empty names)": an abbreviation's stop was a
// sentence's end, and a bracket's inside was cut like any other.
describe('a separator never splits code, an abbreviation or a bracket (row 41)', () => {
  /** Real-shaped lines that reach the brief exactly as typed: code, names with dashes, flags, ranges, dates and
   *  negative numbers — and a separator inside a code span or a quotation, which is the person's text too. */
  const CORPUS = [
    'add a subtract(a, b) function to src/math.ts that returns a - b',
    'set the retry delay to n - 1 seconds',
    'return x — y when both are set',
    'use len(items) - 1 as the last index',
    'log the elapsed time as Date.now() - startedAt',
    'print the gap as end - start',
    'make net() return cart.total - cart.discount in cents',
    'make `diff(a, b)` return `a - b; never null`',
    'rename the button to "Save - draft; publish later"',
    "print 'done - exiting' on success",
    'fix the crash in src/date-utils.ts on the feature/login-fix branch',
    'run git push --force-with-lease on the release-2 branch',
    'tail -n 3 of the server log',
    'show lines 10 - 20 of src/app.ts',
    'keep pages 1-2 and drop the rest',
    'move the 2026-09-30 entries to 2026-10-01',
    'list the commits from Sept 1 - Sept 14',
    'set the floor to -1 and the ceiling to 1',
    'clamp the offset to -5 - 5',
    'add input checks (e.g. reject empty names)',
    'add input checks, e.g. reject empty names',
    'log the error, i.e. the message and the stack',
    'support png, jpg, gif etc. in the uploader',
    'compare fetch vs. axios in the client',
    'cap the retries at approx. 5 per minute',
    'list every endpoint incl. the admin ones',
    'run the backup at 3 a.m. and email the report at 9 p.m. to the team',
    'fix issue No. 42 in the tracker',
    'add a setting (on by default; off in tests)',
    'add a note (see the docs. it says why) to the README',
    'cache the rows (in memory, but never the tokens)',
    'add a flag (off by default - on in ci)',
    'wrap the call in try/catch [log it; rethrow]',
    'return {ok: true; id} from the handler',
    'add retries (a backoff that doubles (1s; 2s; 4s) - capped)',
  ];

  it('brings every line of the corpus to the brief as typed', () => {
    const as = (task: string): string => briefLine({ task, constraints: [], doneWhen: DEFAULT_DONE.implement, mode: 'implement' });
    expect(CORPUS.map((line) => briefLine(compileIntent(line, 'implement')))).toEqual(CORPUS.map(as));
  });

  it('still splits a prose dash, hyphen or em dash', () => {
    expect(compileIntent('fix the login - it crashes on submit').task).toBe('fix the login; it crashes on submit');
    expect(compileIntent('fix the login — it crashes on submit').task).toBe('fix the login; it crashes on submit');
    const i = compileIntent('refactor the parser — never change its public API — and test each shape');
    expect([i.task, i.constraints, i.doneWhen]).toEqual(['refactor the parser', ['never change its public API'], ['test each shape']]);
  });

  it('still cuts after an abbreviation’s sentence ends, and outside a bracket', () => {
    const i = compileIntent('add input checks (e.g. reject empty names; trim them); do not touch the schema. then test each shape');
    expect([i.task, i.constraints, i.doneWhen]).toEqual(['add input checks (e.g. reject empty names; trim them)', ['do not touch the schema'], ['test each shape']]);
    expect(compileIntent('use plan B. then note it in README.md').task).toBe('use plan B; note it in README.md');
  });

  it('cuts beside a code span and keeps the span whole', () => {
    const i = compileIntent('make `diff(a, b)` return `a - b; never null`; do not touch the fixtures');
    expect([i.task, i.constraints]).toEqual(['make `diff(a, b)` return `a - b; never null`', ['do not touch the fixtures']]);
  });
});

// A line that asks for a commit asks for work (row 41, 2026-10-01): "run ./hello.sh and write its output to out.txt,
// then commit out.txt" opened with `run`, was filed as a run task — which commits nothing — and stopped twice on a
// card saying the task contradicts itself. "run the app" still only runs.
describe('a line that runs something and commits', () => {
  it('is work to commit; a line that only runs is still a run', () => {
    for (const line of ['run ./hello.sh and write its output to out.txt, then commit out.txt', 'run prettier and commit the result', 'test it and commit the fix']) expect(modeOf(line), line).toBe('implement');
    for (const line of ['run the app', 'run the tests', 'build the site', 'test it', 'start the dev server']) expect(modeOf(line), line).toBe('run');
  });
});
