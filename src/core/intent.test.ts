import { describe, expect, it } from 'vitest';
import { ackOf, compileIntent, briefLine, parseBriefLine, structuredIntent, typedDone, withoutOneTask } from './intent.js';

// F-e14 preservation ledger — E14, R14/pain 14 (96c7f8d99, 2026-08-28). Each row keeps its original corpus id/input
// from sets/e14.jsonl. The words of a line once sorted its clauses into constraints and done-when and picked its
// mode; the mode is the filer's word now, and a one-line ask reaches the brief whole, with nothing invented.
describe('E14 brief fidelity', () => {
  it.each([
    ['e14-01', 'add a README that explains the app, but keep it under 40 lines, and test that npm start still works'],
    ['e14-02', 'fix the flaky test in file4.ts; do not touch the fixtures; make sure ci is green'],
    ['e14-03', 'open the browser at https://staging.acme.example and check the login flow works'],
    ['e14-04', 'review PR #12 for security issues only'],
    ['e14-05', 'check why the github action failed'],
    ['e14-06', 'deploy the edge functions to staging, without touching prod, then verify the health endpoint returns 200'],
    ['e14-07', 'rename area1 to core across the repo - carefully, nothing should break - and test each shape'],
    ['e14-08', 'apply the migration on dev only, never on prod, so that the companion table exists'],
    ['e14-09', 'move ACM-78 to In Review and give me a commit message'],
    ['e14-10', 'write the para again but shorter, no marketing words, until it fits one screen'],
    ['e14-11', 'tell me what database are we using'],
    ['e14-12', 'create a linear issue under the parent issue, keep it neutral and professional'],
  ] as const)('%s files the line whole, as implement, with no done-when it did not say', (_id, input) => {
    expect(compileIntent(input)).toEqual({ task: input, constraints: [], doneWhen: [], mode: 'implement' });
  });
});

describe('intent compiler', () => {
  // The owner's plan, wave 4: keyword modes are replaced by the model's pick. A line that names a review, an
  // investigation, a page or a command is still implement until the filer says otherwise.
  it('reads no mode off the words: a line with no mode is implement, and a named mode always wins', () => {
    const lines = ['review PR #12', 'please investigate why the build fails', 'check the login page in the browser', 'run the app', 'build the site', 'One task. Investigate only, read and report'];
    expect(lines.map((line) => [compileIntent(line).mode, structuredIntent({ task: line, constraints: [], doneWhen: [] }).mode])).toEqual(lines.map(() => ['implement', 'implement']));
    expect([compileIntent('review PR #12', 'review').mode, structuredIntent({ task: 'run the app', constraints: [], doneWhen: [], mode: 'run' }).mode]).toEqual(['review', 'run']);
  });
  it('keeps a one-line ask whole: no comma, dot, dash or semicolon cuts it', () => {
    for (const line of ['add c.txt naming what a.txt says', 'fix the crash in src/index.js. then note it in README.md', 'fix the login - it crashes on submit', 'use plan B. then note it in README.md']) expect(compileIntent(line).task).toBe(line);
  });
  it('renders an ack that shows what will be done, not what was typed', () => {
    const said = 'delegate: fix the flaky test; do not touch the fixtures; make sure ci is green';
    expect(ackOf(compileIntent(said), { said, id: '7' })).toBe('→ implement #7: fix the flaky test; do not touch the fixtures; make sure ci is green');
    const fields = structuredIntent({ task: 'fix the flaky test', constraints: ['do not touch the fixtures'], doneWhen: ['ci is green'] });
    expect(ackOf(fields, { said: 'fix the flaky test', id: '8' })).toBe('→ implement #8 · constraints: do not touch the fixtures · done when: ci is green');
  });
  it('does not read my own sentence back to me, and says no done-when nobody gave', () => {
    const said = 'add a test that clearQueue leaves the already-running job alone';
    expect(ackOf(compileIntent(said), { said, id: '1' })).toBe('→ implement #1');
  });

  it('round-trips the brief, so nothing downstream has to re-derive it from line 0 (A4)', () => {
    const i = compileIntent('add caching to the fetcher\nConstraint: without adding a dependency\nDone when: the suite still passes');
    const back = parseBriefLine(briefLine(i));
    expect(back).toEqual({ task: i.task, constraints: i.constraints, doneWhen: i.doneWhen });
    // The defect it closes: the reviewer used to be handed only this.
    expect(briefLine(i).split('\n')[0]).toBe(i.task);
    expect(back.constraints).toContain('without adding a dependency');
  });
  it('reads no label inside a code fence: the code stays in the task as written', () => {
    const code = ['```yaml', 'constraints:', '  - name: lint', 'done when: never', '```'];
    const i = compileIntent(['fix this config', ...code, 'Done when: the lint job runs'].join('\n'));
    expect(i.task).toBe(['fix this config', ...code].join('\n'));
    expect(i.constraints).toEqual([]);
    expect(i.doneWhen).toEqual(['the lint job runs']);
  });
  it('does not read a clause out of the task line itself (R20 review)', () => {
    const i = compileIntent('Constraint: never touch the vendored files');
    expect(parseBriefLine(briefLine(i))).toEqual({ task: i.task, constraints: i.constraints, doneWhen: i.doneWhen });
    expect(parseBriefLine(briefLine(i)).constraints).toEqual([]);
  });
  // Briefs filed before the change may carry the done-when Briefy wrote for nobody: never read as the owner's.
  it('reads an older brief’s default done-when as none typed, and keeps any other', () => {
    expect(typedDone(['the change is committed on the task branch', 'existing tests still pass'])).toEqual([]);
    expect(typedDone(['the change is committed on the task branch'])).toEqual(['the change is committed on the task branch']);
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

  // A brief with no clause of its own ends straight after its task, and the race mark still is not the task's.
  it('ignores race tails, after clauses or straight after the task', () => {
    for (const intent of [compileIntent('fix the parser'), compileIntent('fix the parser\nDone when: the parser test passes')]) {
      for (const attempt of [1, 2]) {
        const brief = `${briefLine(intent)}\nRace r1 · attempt ${String(attempt)} of 2 · codex`;
        expect(parseBriefLine(brief)).toEqual({ task: 'fix the parser', constraints: [], doneWhen: intent.doneWhen });
      }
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
 *  (tasks 2026-09-17 row 4). A brief of several lines is read by its labels; a structured one is never re-split. */
describe('a brief of several lines, and a structured one (row 4)', () => {
  const MARKDOWN = ['Goal: create a minimal Vite app in this repo, with a README', 'Done when:', '- `npm run build` passes, with no warnings', '- `vite preview` serves the page, and loading it shows the heading', 'Constraints: keep dependencies to the minimum needed (vite only)', '- do not add a UI framework'].join('\n');

  it.each([
    ['One task, fix X', 'fix X'],
    ['One task, investigate only the already-landed fix described as "one PR per planned work (g276)": (1) inspect the guard, (2) report the cause.', 'investigate only the already-landed fix described as "one PR per planned work (g276)": (1) inspect the guard, (2) report the cause.'],
  ])('honors the explicit single-task prefix in %s', (line, title) => {
    expect(withoutOneTask(line)).toBe(title);
  });

  it.each(['Done means:', '## Done means', 'Done when:', 'Acceptance criteria:'])('retains numbered acceptance checks under %s without counting tasks', (heading) => {
    const line = `Fix the filing parser\n${heading}\n1. A task is filed once\n2. Every acceptance check reaches its worker\n## Constraints\n- Keep the multiple-task guard`;
    expect(compileIntent(line)).toEqual({
      task: 'Fix the filing parser',
      doneWhen: ['A task is filed once', 'Every acceptance check reaches its worker'],
      constraints: ['Keep the multiple-task guard'],
      mode: 'implement',
    });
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

  it('keeps a structured brief exactly as given: the task whole, the fields as fields, nothing added', () => {
    const i = structuredIntent({ task: 'Goal: add a footer, a header, and a nav', doneWhen: ['- the footer shows the year'], constraints: ['no new dependencies', ''] });
    expect(i).toEqual({ task: 'add a footer, a header, and a nav', doneWhen: ['the footer shows the year'], constraints: ['no new dependencies'], mode: 'implement' });
    expect(structuredIntent({ task: 'why does the build fail', doneWhen: [], constraints: [] })).toEqual({ task: 'why does the build fail', doneWhen: [], constraints: [], mode: 'implement' });
  });

  it('still reads a markdown brief a model put in the task field, and adds the fields after it', () => {
    const i = structuredIntent({ task: MARKDOWN, doneWhen: ['the README says how to run it'], constraints: [], mode: 'implement' });
    expect(i.doneWhen).toEqual(['`npm run build` passes, with no warnings', '`vite preview` serves the page, and loading it shows the heading', 'the README says how to run it']);
    expect(i.constraints).toEqual(['keep dependencies to the minimum needed (vite only)', 'do not add a UI framework']);
  });

  it('reads an unlabelled second line as task, whole: no word makes it a constraint', () => {
    const i = compileIntent('add a login page\nonly with the existing auth client, never a new one');
    expect([i.task, i.constraints]).toEqual(['add a login page\nonly with the existing auth client, never a new one', []]);
  });

  it('passes the task on as written: line breaks, indents, bullets, step numbers and code', () => {
    const task = ['Fix the parser:', '', '1. read `src/a.ts`', '   - keep the guard', '2. then make this pass:', '', '```ts', 'if (x) {', '  return y;', '}', '```'].join('\n');
    const i = compileIntent(`${task}\n\nDone when:\n- the test passes`);
    expect([i.task, i.doneWhen]).toEqual([task, ['the test passes']]);
    expect(parseBriefLine(briefLine(i)).task).toBe(task);
    expect(structuredIntent({ task, constraints: [], doneWhen: [] }).task).toBe(task);
  });
});

// Row 41, found live: a goal's plan said "returns a - b" and the task it filed said "returns a; b". The clause split
// read every spaced dash as a pause, so the brief rewrote the person's code — a wrong spec handed to a worker. A
// one-line ask is never cut now, so code, abbreviations, brackets and prose separators all reach the brief as typed.
describe('a one-line ask reaches the brief as typed (row 41)', () => {
  const CORPUS = [
    'add a subtract(a, b) function to src/math.ts that returns a - b',
    'set the retry delay to n - 1 seconds',
    'return x — y when both are set',
    'use len(items) - 1 as the last index',
    'log the elapsed time as Date.now() - startedAt',
    'make `diff(a, b)` return `a - b; never null`',
    'rename the button to "Save - draft; publish later"',
    "print 'done - exiting' on success",
    'run git push --force-with-lease on the release-2 branch',
    'show lines 10 - 20 of src/app.ts',
    'move the 2026-09-30 entries to 2026-10-01',
    'clamp the offset to -5 - 5',
    'add input checks (e.g. reject empty names)',
    'log the error, i.e. the message and the stack',
    'support png, jpg, gif etc. in the uploader',
    'run the backup at 3 a.m. and email the report at 9 p.m. to the team',
    'fix issue No. 42 in the tracker',
    'add a note (see the docs. it says why) to the README',
    'wrap the call in try/catch [log it; rethrow]',
    'add retries (a backoff that doubles (1s; 2s; 4s) - capped)',
    'refactor the parser — never change its public API — and test each shape',
    'add input checks (e.g. reject empty names; trim them); do not touch the schema. then test each shape',
  ];

  it('brings every line of the corpus to the brief as typed', () => {
    const as = (task: string): string => briefLine({ task, constraints: [], doneWhen: [], mode: 'implement' });
    expect(CORPUS.map((line) => briefLine(compileIntent(line)))).toEqual(CORPUS.map(as));
  });
});
