import { describe, expect, it } from 'vitest';
import { briefOf, estimateLine, isGoal, parsePlan, planCard, planShape, singlePlan, workerRulesOut } from './goal.js';
import { parseBriefLine } from './intent.js';

// S200, 2026-10-17: #634's brief named S41 in a paraphrase, and the worker, who never reads the goal, could not find it.
// S145: "if load is over 12, wait before a test run" became an Accept line a review then blocked on.
describe('the brief of a planned task', () => {
  const S41 = 'S41: src/ui/pane.ts:88 cuts the quote "the review found the pane short" off at 40 chars.';
  const S42 = 'S42: the owner decided on 2026-10-16 that settled lives on its own fold row';
  const RULE = 'If load is over 12, wait before a test run.\n  Check load again before the next command.';
  const brief = briefOf({ line: 'fix the pane quote cut-off', mode: 'implement', carries: [S41, `${S42}\n  and nowhere else`], rules: [RULE] });

  it('gives each carried finding its own line of done, in order and word for word', () => {
    const done = parseBriefLine(brief).doneWhen;
    expect(done.filter((d) => d.startsWith('exactly as the goal says: '))).toEqual([`exactly as the goal says: ${S41}`, `exactly as the goal says: ${S42}\n  and nowhere else`]);
    expect(brief).toContain(`${S42}\n|   and nowhere else`);
    // Nothing beside them: no done-when is invented for a planned task.
    expect(done).toHaveLength(2);
  });

  it('gives each worker rule as a constraint on how the worker works, never a line of done', () => {
    const { constraints, doneWhen } = parseBriefLine(brief);
    expect(constraints).toEqual([`how you work, never what you build: ${RULE}`]);
    expect(doneWhen.some((d) => d.includes('load is over 12'))).toBe(false);
  });

  it('is shown to the spec less its worker rules, and only those', () => {
    const shown = workerRulesOut(briefOf({ line: 'fix the pane quote cut-off\nConstraint: never touch the theme', mode: 'implement', carries: [S41], rules: [RULE] }));
    expect(shown).not.toContain('load is over 12');
    expect(shown).not.toContain('Check load again');
    expect(shown).toContain('Constraint: never touch the theme');
    expect(shown).toContain(S41);
  });

  it('keeps reserved headings inside carried passages and worker rules', () => {
    const passage = 'Owner words\nDone when: preserve the heading\nSpec:\nConstraint: quoted, not a new clause\n| literal marker\n\nlast line  ';
    const carried = `exactly as the goal says: ${passage}`;
    const rule = `how you work, never what you build: ${passage}`;
    const framed = briefOf({ line: 'fix framing', mode: 'implement', carries: [passage], rules: [passage] });
    expect(parseBriefLine(framed).constraints).toEqual([rule]);
    expect(parseBriefLine(framed).doneWhen).toContain(carried);
    const shown = parseBriefLine(workerRulesOut(framed));
    expect(shown.constraints).toEqual([]);
    expect(shown.doneWhen).toContain(carried);
  });

  it('is the line alone where nothing is carried: no done-when is added', () => {
    expect(briefOf({ line: 'add auth', mode: 'implement' })).toBe('add auth');
  });
});

const three = '{"tasks":[{"line":"add the auth middleware","mode":"implement","depends_on":[]},{"line":"add the login route","mode":"implement","depends_on":[]},{"line":"review both","mode":"review","depends_on":[0,1]}]}';

describe('plan shape', () => {
  it('takes the object out of prose and fences, and defaults what the model left out', () => {
    const plan = parsePlan(`Here is the plan:\n\`\`\`json\n{"tasks":[{"line":"add auth"}]}\n\`\`\`\nthat is all`);
    expect(plan?.tasks).toEqual([{ line: 'add auth', mode: 'implement', depends_on: [] }]);
    expect(parsePlan('no json here')).toBeNull();
    expect(parsePlan('{"tasks":[]}')).toBeNull();
    expect(parsePlan('{"tasks":[]}', { allowEmpty: true })).toEqual({ tasks: [] });
    expect(parsePlan('{"tasks":[{"line":""}]}', { allowEmpty: true })).toBeNull();
  });
  it('drops dependencies that point at nothing, at themselves, or into a cycle', () => {
    const plan = parsePlan('{"tasks":[{"line":"a","depends_on":[1]},{"line":"b","depends_on":[0]},{"line":"c","depends_on":[9,2]}]}');
    expect(plan?.tasks.map((t) => t.depends_on)).toEqual([[], [], []]);
    const kept = parsePlan(three);
    expect(kept?.tasks.map((t) => t.depends_on)).toEqual([[], [], [0, 1]]);
    expect(kept?.tasks[2]?.mode).toBe('review');
  });
  it('shows the card as what will run, in order, and leaves the answers to the rows', () => {
    const card = planCard('add auth to the api', parsePlan(three) ?? singlePlan('add auth', 'implement'));
    expect(card.split('\n')[0]).toBe('plan for "add auth to the api" — 3 tasks, 2 can start now');
    expect(card).toContain('3. review · review both · after 1, 2');
    // The answers are the card's own rows (`harness/plan-card.ts`), never prose inside the question: written
    // both ways, the text said "3. Type your feedback" while the row said "drop it" (the owner, 2026-09-16).
    expect(card).not.toMatch(/proceed|Yes, |feedback/u);
  });
  // The first-time walk, 2026-11-28: "2 tasks, 1 can start now" under a plan that said neither waits on the other — a
  // file both change made the second wait, and nothing said so.
  it('says which task a shared file made wait, and on which file', () => {
    const tasks = [{ depends_on: [] }, { depends_on: [0], shares: 'src/cli.js', shares_on: [0] }];
    expect(planShape(tasks)).toBe('2 tasks, 1 can start now — 2 waits for 1: both change cli.js');
    expect(planShape([{ depends_on: [] }, { depends_on: [0] }])).toBe('2 tasks, 1 can start now');
    expect(estimateLine({ ms: 90_000, costUsd: 0, tokens: 20_000, from: 2 }, 200_000)).toBe('~2 min · ~10% of your window — from 2 finished tasks in this repo');
  });
});

// Task row 62, 2026-10-04: goal g10's parallel parts both created `TodoItem.tsx`, and three edited `App.tsx` — ~19.5
// of its ~45 minutes went to the conflicts. The plan now names the files each task creates or edits.
describe('the files a task names', () => {
  it('are kept on the task; a plan that names none parses byte for byte as it always did', () => {
    const plan = parsePlan('{"tasks":[{"line":"a","files":["src/App.tsx","package.json"]},{"line":"b"}]}');
    expect(plan?.tasks.map((t) => t.files)).toEqual([['src/App.tsx', 'package.json'], undefined]);
    expect(JSON.stringify(parsePlan(three))).toBe(three);
  });
  it('never cost the plan when they are not a list of paths', () => {
    const plan = parsePlan('{"tasks":[{"line":"a","files":"src/App.tsx"},{"line":"b","files":null},{"line":"c","files":["x",3]}]}');
    expect(plan?.tasks.map((t) => t.line)).toEqual(['a', 'b', 'c']);
    expect(JSON.stringify(plan)).toBe('{"tasks":[{"line":"a","mode":"implement","depends_on":[]},{"line":"b","mode":"implement","depends_on":[]},{"line":"c","mode":"implement","depends_on":[]}]}');
  });
  it('are named on the card where a shared one made a task wait', () => {
    const plan = parsePlan('{"tasks":[{"line":"skeleton"},{"line":"list","depends_on":[0]},{"line":"edit","depends_on":[0,1],"shares":"src/components/TodoItem.tsx"}]}');
    const card = planCard('a todo app', plan ?? singlePlan('a todo app', 'implement'));
    expect(card).toContain('2. implement · list · after 1\n');
    expect(card).toContain('3. implement · edit · after 1, 2 · shares TodoItem.tsx');
  });
});

describe('what counts as a goal', () => {
  it('recognises listed work even when every item reads as a check or constraint', () => {
    expect(isGoal('1. verify the client\n2. wire X without Y\n3. keep the cache')).toBe(true);
    expect(isGoal('Fix the parser\nDone when:\n1. verify the client\n2. wire X without Y\n3. keep the cache')).toBe(false);
    const work = 'Ship the release:\n- verify the client\n- keep the cache';
    expect(isGoal(work)).toBe(true);
    expect(isGoal(`One task. ${work}`)).toBe(false);
    expect(isGoal('Fix the parser\nDone when:\n- verify the client\n- keep the cache')).toBe(false);
    expect(isGoal('Fix the parser\nConstraints:\n- verify the client\n- keep the cache')).toBe(false);
  });

  // A one-line ask is no longer cut into clauses by its words, so a sequence is read off the whole line and a `;`
  // alone makes no second piece of work.
  it('is deterministic: a list, a sequence, or work on lines of its own', () => {
    expect(isGoal('add auth to the api')).toBe(false);
    expect(isGoal('fix the flaky test')).toBe(false);
    expect(isGoal('Fix the parser, then verify it')).toBe(true);
    expect(isGoal('add the auth middleware, then add the login route')).toBe(true);
    expect(isGoal('ship the release:\n- bump the version\n- write the notes')).toBe(true);
    expect(isGoal('add a cache; make the client use it')).toBe(false);
    expect(isGoal('Fix filing\n## Done means\n1. File once\n2. First persist, then start the worker')).toBe(false);
    expect(isGoal('Fix filing\nDone when:\n- File once\n- Retain all checks')).toBe(false);
    // Row 41: a minus is one piece of work, not two — it used to be read as a pause and planned as a goal.
    expect(isGoal('add a subtract(a, b) function to src/math.ts that returns a - b')).toBe(false);
    // …and so is a `; ` the compiler kept whole — code, a bracket, an abbreviation — which a search of the task found.
    for (const line of ['run `a; b` in the shell', 'add a setting (on by default; off in tests)', 'add input checks (e.g. reject empty names)', 'fix issue No. 42 in the tracker']) {
      expect([line, isGoal(line)]).toEqual([line, false]);
    }
    // 2026-10-27: a brief that says it is one task is one, however many sentences of evidence and steps follow (g168–g182).
    const ONE = 'Root fix: the sizer counts cited paths as files.\nMake the sizer count only repo files.\nRewrite the estimate docs for it.';
    expect([isGoal(ONE), isGoal(`delegate: One task. ${ONE}`)]).toEqual([true, false]);
  });
});
