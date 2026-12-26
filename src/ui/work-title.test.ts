// The owner, 2026-10-29: "users should see what is happening or what the agent is working on instead of goals or g121
// etc". The week's board read Briefy's own prompts as titles and the chat said `goal g187`, `#2921`.
import { describe, expect, it } from 'vitest';
import { c } from './paint/model.js';
import { boardTitle, rowTitle, shownId, titledCells, titledHead, titledText, titleOf, type Titles } from './work-title.js';
import { seedStore } from '../memory/fixture.js';
import { forRepo } from '../memory/store-repo.js';
import type { Origin, Store, TaskRow } from '../memory/store.js';
import { err, ok } from '../core/result.js';

const task = (brief: string, o: { readonly name?: string; readonly reviewOf?: string; readonly goal?: string; readonly mode?: string; readonly door?: string; readonly ref?: string; readonly title?: string } = {}) => ({ brief, name: o.name ?? '', reviewOf: o.reviewOf ?? null, goal: o.goal ?? '', mode: o.mode ?? (o.reviewOf === undefined || o.door !== undefined ? 'implement' : 'review'), ...(o.door === undefined ? {} : { origin: { kind: o.door, ref: o.ref ?? '', facts: { title: o.title } } }) });
// A fix's opening words, as its filers write them: no title is read off them.
const LAND_WORDS = 'Bring your branch into this work', FIX_WORDS = 'Resolve the merge into the goal branch';
const AT: Titles = {
  goals: { g187: 'Fix the root cause of ghost workers that read "working" for ever. Quote the owner.' },
  tasks: {
    '2651': task('One task. Film workers end through the event the tree retires workers on (root-cause:dd023afa). More.', { goal: 'g187' }),
    '2652': task('You are reviewing a change, not fixing it. You are shown the task…', { reviewOf: '2651' }),
    '2653': task('Fix what the review of task #2651 found. Blockers:\n- one', { reviewOf: '2651', door: 'review', ref: '2651' }),
    '2654': task(`${LAND_WORDS} (goal g187): \`git merge main\` into its branch.`, { goal: 'g187', door: 'land' }),
    '2655': task(`${FIX_WORDS}: a.ts conflicts.`, { goal: 'g187', door: 'merge-fix' }),
    '2656': task('Review goal g187 against its Done when', { goal: 'g187', mode: 'review', door: 'answer', ref: 'g187' }),
    '2657': task('Read the code and plan goal g187', { goal: 'g187', door: 'answer', ref: 'g187' }),
    '2658': task('add dark mode', { name: 'dark-mode' }),
    '2659': task('You check the findings of a code review…', { reviewOf: '2653' }),
    '2660': task("Close what goal g187's check found open: the README", { goal: 'g187', door: 'goal-gap', ref: 'g187' }),
  },
};

describe('what a piece of work is called', () => {
  // 2026-11-26: a 170-character first sentence was the title, said whole — three rows of the chat — on every line about it.
  it('cuts a long ask to a one-row label, in the chat and in Briefy’s work on it; a name you gave is kept whole', () => {
    const ask = 'Replace the per-PR before/after-video questions with one per-repo "film PRs" setting (on|off, default on), open the PR before filming, and attach any video afterwards';
    const name = 'A name of my own that is a good deal longer than any label Briefy would have cut it down to';
    const long: Titles = { tasks: { '1': task(`${ask}. More.`), '2': task('You are reviewing a change…', { reviewOf: '1' }), '3': task('add it', { name }) }, goals: { g1: ask } };
    const label = 'Replace the per-PR before/after-video questions with one per-repo "film…';
    expect([titleOf('1', long), titleOf('g1', long), titleOf('2', long), titleOf('3', long)]).toEqual([label, label, `Review · ${label}`, name]);
    expect(titledCells([c('accent', '#1'), c('t2', ' was stopped by you')], (id) => titleOf(id, long)).cells.map((cell) => cell.text).join('')).toBe(`${label} was stopped by you`);
  });
  // Cut where a phrase ended, a title read as the whole ask and could say its opposite: every cut is marked once,
  // at the end, an aside's too, and the words run as far as the room does.
  it.each([
    ['Make tag filtering in `list --tag` ignore case, as the README says, so a link tagged `Reading` is found by `list --tag reading`. The tag comparison is exact.', 'Make tag filtering in `list --tag` ignore case, as the README says, so…'],
    ['Skeleton: route a `search <words...>` command and an `export` command in the CLI and its usage line to two new stub modules', 'Skeleton: route a `search <words...>` command and an `export` command…'],
    ['Add a `--json` flag to the `list` command that prints the links as JSON instead of the usual text lines, and add a test for it.', 'Add a `--json` flag to the `list` command that prints the links as JSON…'],
    ['Supercalifragilisticexpialidocious-and-then-some-more-words-joined-by-dashes-with-no-break-at-all here', 'Supercalifragilisticexpialidocious-and-then-some-more-words-joined-by-d…'],
    ['Add a --json flag to the list command so that `list --json` prints the links as JSON instead of the usual text lines, and works with `--tag`.', 'Add a --json flag to the list command so that `list --json` prints the…'],
    ['Skip the database migration step in CI unless the schema files changed since the last release', 'Skip the database migration step in CI unless the schema files changed…'],
    ['Print every stored link, newest first, when the reader types `list --json --newest first`', 'Print every stored link, newest first, when the reader types…'],
    // Its asides go first, so both commands are said.
    ['add a search command (find links by text in the title or url) and an export command (write all links as JSON or CSV)', 'add a search command and an export command…'],
    ['Add a `search` command that finds links whose title or URL contains all the given words, ignoring case.', 'Add a `search` command that finds links whose title or URL contains all…'],
    // A bracket inside code is code, not an aside, and stays as it was written.
    ['Guard `if (row === undefined)` in board.ts before reading row.id so the board never crashes on an empty list', 'Guard `if (row === undefined)` in board.ts before reading row.id so the…'],
  ])('cuts a long ask at a word, never inside code, and marks the cut: %s', (brief, title) => {
    expect(titleOf('1', { goals: {}, tasks: { '1': task(brief) } })).toBe(title);
  });
  it('says what it asks — no `One task.`, no tag of Briefy’s — and a goal by its ask; a name you gave it wins', () => {
    expect([titleOf('2651', AT), titleOf('g187', AT), titleOf('2658', AT)]).toEqual(['Film workers end through the event the tree retires workers on', 'Fix the root cause of ghost workers that read "working" for ever', 'dark-mode']);
    const references = { ...AT, tasks: { ...AT.tasks, '2667': task('Review g187 against its Done when'), '2668': task('Inspect findings', { name: 'Follow up on task #2658' }) } };
    // An id in what was asked stays as it was asked (the owner's pick, 2026-12-12): never "planned work".
    expect(['2667', '2668'].map((id) => titleOf(id, references))).toEqual(['Review g187 against its Done when', 'Follow up on task #2658']);
    expect(rowTitle('2668', references)).toBe('Follow up on task #2658 · Inspect findings');
  });

  // A goal's title keeps its ask's words as written — an id or a branch in it too — as a task's title does: nothing
  // rewrites them into other words. Only the cut to a label applies.
  it('titles a goal by its ask as written, ids and branches too', () => {
    const carried = { ...AT, goals: { g227: "Starting from branch carry/g224 (this goal's work so far, carried from the private history on 2026-10-30), finish this goal: Make every common action one key or one click. The owner asked." } };
    expect(titleOf('g227', carried)).toBe('Starting from branch carry/g224, finish this goal: Make every common…');
    expect(titleOf('g12', { ...AT, goals: { g12: 'Review g12 against its Done when' } })).toBe('Review g12 against its Done when');
  });

  it('calls Briefy’s own work by what it does to whose, never by the prompt it was given', () => {
    const film = 'Film workers end through the event the tree retires workers on';
    const ghost = 'Fix the root cause of ghost workers that read "working" for ever';
    expect(['2652', '2653', '2654', '2655', '2656', '2657', '2659', '2660'].map((id) => titleOf(id, AT))).toEqual([
      `Review · ${film}`, `Fix review notes · ${film}`, `Update from main · ${ghost}`, `Resolve merge · ${ghost}`,
      `Check it is done · ${ghost}`, `Plan · ${ghost}`, `Review · ${film}`, `Close what is left · ${ghost}`,
    ]);
  });

  it('titles a line by its own words where it only opens as a fix does: what a row is, is the door it was filed through', () => {
    const typed: Titles = { ...AT, tasks: { ...AT.tasks,
      '2680': task(`${LAND_WORDS} (goal g187): \`git merge main\` into its branch.`, { goal: 'g187', door: 'typed' }),
      '2681': task(`${FIX_WORDS}: a.ts conflicts.`, { goal: 'g187' }),
      '2682': task('Fix PR #125 so it can merge. GitHub found on commit 3c8c3545', { door: 'delegated' }),
      '2683': task('Fix what the review of task #2651 found. Blockers:\n- one', { door: 'typed' }),
      '2684': task('Read the code and plan goal g187', { goal: 'g187' }),
    } };
    expect(['2680', '2681', '2682', '2683', '2684'].map((id) => titleOf(id, typed))).toEqual([`${LAND_WORDS}: \`git merge main\` into its branch…`, `${FIX_WORDS}: a.ts conflicts`, 'Fix PR #125 so it can merge', 'Fix what the review of task #2651 found', 'Read the code and plan goal g187']);
  });

  // Briefy's own review rows carry a name it wrote (`harness/review-name.ts`, g214): an id in it, so it is titled here.
  // 2026-11-26: a fix carries the same link a review does, and read link-first the owner's board called 107 finished
  // fixes `Review · …`.
  it('calls a fix a fix though it is linked as a review is, and a fix of a pull request by the work its link names', () => {
    const linked: Titles = { ...AT, tasks: { ...AT.tasks,
      '2670': task('Fix what the review of task #2651 found. Blockers:\n- one', { reviewOf: '2652', door: 'review', ref: '2651' }),
      '2671': task('Fix what still stands after fix #2670 of task #2651: its re-check proved these', { reviewOf: '2670', door: 'review', ref: '2651' }),
      '2672': task('Fix PR #125 so it can merge. GitHub found on commit 3c8c3545:\n- CI check `near` failed', { reviewOf: '2651', door: 'pr-fix' }),
      '2673': task('Fix PR #9 (a title) on its own branch, as a teammate asked: "please"', { reviewOf: 'pr:9', door: 'pr-review' }),
    } };
    const film = 'Film workers end through the event the tree retires workers on';
    expect(['2670', '2671', '2672', '2673', '2652'].map((id) => titleOf(id, linked))).toEqual([`Fix review notes · ${film}`, `Fix review notes · ${film}`, `Fix PR · ${film}`, 'Fix PR', `Review · ${film}`]);
  });

  it('titles a review row by what it reviews though Briefy named it by an id, and keeps a name you gave it', () => {
    const named = { ...AT, tasks: { ...AT.tasks, '2661': task('You are reviewing a change…', { reviewOf: '2651', name: 'Review #2651 · Film workers end' }), '2662': task('x', { reviewOf: '2651', name: 'Re-check #2653 for #2651' }), '2663': task('x', { name: 'Review the README' }) } };
    expect(['2661', '2662', '2663'].map((id) => titleOf(id, named))).toEqual(['Review · Film workers end through the event the tree retires workers on', 'Review · Film workers end through the event the tree retires workers on', 'Review the README']);
  });

  // A row (the board's, the stop box's) said a named review's prompt after its name (g214 merged with g193's rowTitle).
  it('draws a named review row, a PR one too, by its name alone, and your name before what you asked', () => {
    const prompt = 'You are reviewing a change, not fixing it.';
    const rows = { ...AT, tasks: { ...AT.tasks, '2664': task(prompt, { name: 'Review PR #7 · Fix the login' }), '2665': task(prompt, { name: 'Prove PR #7' }), '2666': task(prompt, { reviewOf: '2658', name: 'Mine' }) } };
    expect(['2664', '2665', '2666', '2658'].map((id) => rowTitle(id, rows))).toEqual(['Review PR #7 · Fix the login', 'Prove PR #7', 'Mine', 'dark-mode · add dark mode']);
  });

  it('tells a goal’s rows apart: your name, then the plan’s title, and the task’s number where it has neither', () => {
    const open = 'In this Rust workspace, following the rules in AGENTS.md, port the next module of the compiler';
    const rows: Titles = { goals: { g1: 'port the compiler' }, tasks: {
      '13': task(`${open}: the lexer.`, { goal: 'g1', door: 'goal', ref: 'g1', title: 'Port the lexer' }),
      '14': task(`${open}: the parser.`, { goal: 'g1', door: 'goal', ref: 'g1', title: 'Port the parser', name: 'parser' }),
      '15': task(`${open}: the resolver.`, { goal: 'g1', door: 'goal', ref: 'g1' }),
      '16': task(`${open}: the emitter.`, { goal: 'g1' }),
      '17': task('You are reviewing a change', { goal: 'g1', reviewOf: '13' }),
      '18': task('You are reviewing a change', { goal: 'g1', reviewOf: '15' }),
      '19': task(`${open}: the linker.`),
    } };
    const cut = titleOf('19', rows);
    expect(['13', '15', '16', '17', '18', '19'].map((id) => boardTitle(id, rows))).toEqual(['Port the lexer', `15 ${cut}`, `16 ${cut}`, 'Review · Port the lexer', `18 Review · ${cut}`, cut]);
    expect(boardTitle('14', rows).startsWith('parser · ')).toBe(true);
    // In words a title stands for its id, so no number is said there.
    expect(titleOf('15', rows)).toBe(cut);
  });

  // The owner, 2026-10-29: "we are no more using term goal … briefy is still using it" — an older goal's planning is never
  // replayed, so its ask was never heard and the chat read `goal g165 failed`.
  it('titles an older goal whose ask was never heard by its first own task, never by Briefy’s work on it', () => {
    const old: Titles = { goals: undefined, tasks: { '3001': task('Read the code and plan goal g165', { goal: 'g165', door: 'answer', ref: 'g165' }), '3003': task('Say the queue’s red in words. More.', { goal: 'g165' }), '3002': task('One task. Keep the board row live (root-cause:ab12cd34).', { goal: 'g165' }) } };
    expect([titleOf('g165', old), titledText('✕ goal g165 failed', (id) => titleOf(id, old)).text]).toEqual(['Keep the board row live', '✕ Keep the board row live failed']);
  });

  // The owner's pick, 2026-12-12: work Briefy holds no title for is said by its id, as written — never "planned work".
  it('keeps the id of unknown work as it was said, and its press on that id', () => {
    const titled = (id: string): string => titleOf(id, AT);
    expect([titleOf('9999', AT), titleOf('g9', AT), shownId('#9999', titled), shownId('g187', titled), shownId('merged', titled)]).toEqual(['', '', '#9999', 'Fix the root cause of ghost workers that read "working" for ever', 'merged']);
    expect(titledText('goal g99 failed; task #9999 waits', titled)).toEqual({ text: 'goal g99 failed; task #9999 waits', first: { id: 'g99', from: 0, to: 8 } });
    expect(titledText('', titled)).toEqual({ text: '', first: null });
  });

  // Walk 3, 2026-11-28: the chat wrote "Review #17's summary" and the room drew "Review Review · Convert…'s summary".
  it('says the word a title opens with once, where the words before the id already end on it', () => {
    const review = (id: string): string => (id === '17' ? 'Review · Convert to TypeScript' : '');
    expect(titledText('Review #17 summary', review).text).toBe('Review · Convert to TypeScript summary');
    expect(titledText('the review #17 summary', review).text).toBe('the Review · Convert to TypeScript summary');
    expect(titledText('Preview #17', review).text).toBe('Preview Review · Convert to TypeScript');
  });

  // Walk 7, 2026-11-29: one answer drew a goal's long title five times, and `#24's diff` as "Fix the lost-update race in
  // src/store.js…'s diff". A title is said once; a later mention keeps the id the answer wrote, and an owner's `'s` too.
  // The first mention is never drawn again for a later one: it took `(#24)` after it, and moved rows a streamed answer
  // had already drawn (`screens/streamed.test.ts`).
  it('says a title once per text and keeps the id a possessive or a later mention says', () => {
    const titled = (id: string): string => ({ '24': 'Fix the lost-update race…', g1: 'add three commands' })[id] ?? '';
    expect(titledText("#24 merged. g1 conflicts. #24 changed store.js, which g1 also saves through; read #24's diff.", titled).text).toBe(
      "Fix the lost-update race… merged. add three commands conflicts. #24 changed store.js, which g1 also saves through; read #24's diff.",
    );
    expect(titledText("Review #17's summary", titled).text).toBe("Review #17's summary");
    expect(titledText('#24 merged', titled).first).toEqual({ id: '24', from: 0, to: 'Fix the lost-update race…'.length });
  });

  // The review of the fifth walk's fixes, 2026-11-29: `/status` says `#7 <its title>` for a phone, which draws no titles,
  // and the chat drew the title twice. An id its title follows is said once, its press on those words.
  it('says a title once where the words right after its id already open with it', () => {
    const auth = (id: string): string => (id === '7' ? 'add auth' : '');
    expect(titledText('1 running · #7 add auth', auth)).toEqual({ text: '1 running · add auth', first: { id: '7', from: 12, to: 20 } });
    expect(titledText('#7 add authentication to the API', (id) => (id === '7' ? 'add authentication…' : '')).text).toBe('add authentication to the API');
    expect(titledText('#7 adds a test', auth).text).toBe('add auth adds a test');
  });

  it('draws each id a row says as its title — the `goal` before it too — and keeps the press on the first one', () => {
    const titled = (id: string): string => titleOf(id, AT);
    const said = titledCells([c('t1', '→ goal '), c('accent', 'g187'), c('t1', ': waits on #2651 and #9999')], titled);
    const text = said.cells.map((cell) => cell.text).join('');
    expect(text).toBe('→ Fix the root cause of ghost workers that read "working" for ever: waits on Film workers end through the event the tree retires workers on and #9999');
    expect(said.first).toEqual({ id: 'g187', from: 2, to: 2 + 'Fix the root cause of ghost workers that read "working" for ever'.length });
    expect(titledCells([c('t1', 'see #9999')], titled).first).toEqual({ id: '9999', from: 4, to: 9 });
  });

  // The live room, 2026-11-26, the day a title became a 72-cell label: a running card said the label and then the whole
  // ask again — `Add an exported count(items) function to cart.js that returns the… Add an exported count(items) …`.
  it('says a running task’s ask once where its title is that ask cut to a label', () => {
    const brief = 'Add an exported count(items) function to cart.js that returns the total quantity of the cart, and add one test for it.';
    const aside = 'Add a search command (find links by text in the title or url) and an export command (write all links as JSON or CSV)';
    const titled = (id: string): string => titleOf(id, { goals: {}, tasks: { '7': task(brief), '8': task(aside) } });
    const said = (subject: string, id = '#7'): string => titledHead(id, subject, { titled, ink: 't4' }).subject.map((x) => x.text).join('');
    expect(titled('7')).toBe('Add an exported count(items) function to cart.js that returns the total…');
    expect(said(brief)).toBe(brief);
    // A finished task's row says something else: its label stays before it, and ends where it was cut (the sixth walk,
    // 2026-11-29: unmarked, "…links whose title add search command: …" read as one sentence).
    expect(said('count added with one test')).toBe('Add an exported count(items) function to cart.js that returns the total…: count added with one test');
    expect(said('')).toBe('Add an exported count(items) function to cart.js that returns the total…');
    // The fifth walk, 2026-11-29: a label drops an ask's asides first, and the ask is still said once.
    expect([titled('8'), said(aside, '#8')]).toEqual(['Add a search command and an export command…', aside]);
  });
  it('titles prose while preserving executable references, code and link destinations', () => {
    const titled = (id: string): string => titleOf(id, AT);
    const said = titledText('goal g187: /merge g187; /resume #2658; /pr --draft g187. See [task #2658](https://example.test/g187#2658), `goal g187`, PR #2658 and g187.ts.\n```\n/merge g187\n```\n#2658 waits.', titled);
    expect(said.text).toBe('Fix the root cause of ghost workers that read "working" for ever: /merge g187; /resume #2658; /pr --draft g187. See [dark-mode](https://example.test/g187#2658), `goal g187`, PR #2658 and g187.ts.\n```\n/merge g187\n```\n#2658 waits.');
    expect(said.first?.id).toBe('g187');
    const cells = titledCells([c('t1', 'Run /merge '), c('accent', 'g187'), c('t1', '; task '), c('accent', '#2658')], titled);
    expect(cells.cells.map((cell) => cell.text).join('')).toBe('Run /merge g187; dark-mode');
    expect(titledCells([{ ...c('accent', 'g187'), link: 'https://example.test/g187' }], titled).cells).toEqual([{ ...c('accent', 'g187'), link: 'https://example.test/g187' }]);
  });

  it('resolves daemon rows by the same named, older and helper rules, and surfaces failed reads', () => {
    const store = seedStore([]);
    try {
      const work = store.addGoal('Ship retries. More detail.');
      if (!work.ok) throw work.error;
      store.ensureTask('1', 'Old retry work. More detail.', 'implement');
      store.updateTask('1', { goalId: 'g99', name: 'Tighten retry handling' });
      store.ensureTask('2', 'You are reviewing a change.', 'review');
      store.updateTask('2', { reviewOf: '1' });
      expect(['1', work.value, 'g99', '2', 'g404'].map((id) => titleOf(id, store))).toEqual(['Tighten retry handling', 'Ship retries', 'Tighten retry handling', 'Review · Tighten retry handling', '']);
      expect(() => titleOf('1', { ...store, task: () => err(new Error('task unavailable')) })).toThrow('task unavailable');
      expect(() => titleOf(work.value, { ...store, goal: () => err(new Error('work unavailable')) })).toThrow('work unavailable');
      expect(() => titleOf('g99', { ...store, tasks: () => err(new Error('tasks unavailable')) })).toThrow('tasks unavailable');
    } finally {
      store.close();
    }
  });

  // 2026-11-24: one title copied every row of the board, and a listed row reads each field it does not keep back from the
  // store, the whole row every time: a title held the daemon's loop on the owner's 4,808 tasks.
  it('titles stored work as the whole board titles it, from the rows that title is made of and no other', () => {
    const store = seedStore([]);
    try {
      // Longer than a listing keeps of a line (200 characters): its title is the same label read either way.
      const long = `Make the retry window ${'wider and '.repeat(30)}calmer`;
      const asked = 'Make the retry window wider and wider and wider and wider and wider and…';
      const goal = store.addGoal('Ship retries. More detail.');
      if (!goal.ok) throw goal.error;
      const file = (id: string, brief: string, patch: Parameters<Store['updateTask']>[1] = {}, origin?: Origin): void => {
        expect([store.ensureTask(id, brief, 'implement', origin).ok, store.updateTask(id, patch).ok]).toEqual([true, true]);
      };
      file('1', `${long}. More.\nConstraint: none`);
      file('2', 'One task. Film workers end (root-cause:dd023afa). More.\nDone when: it ends');
      file('3', 'Fix what the review of task #1 found. Blockers:\n- one', {}, { kind: 'review', ref: '1' });
      file('4', 'Tighten it.\nMore.', { name: 'Tighten retry handling', goalId: 'g99' });
      file('5', 'Read the code and plan goal g99', { goalId: 'g99' });
      file('6', 'Say the queue in words. More.\nDetail', { goalId: 'g98' });
      file('7', `${LAND_WORDS} (goal ${goal.value}): \`git merge main\`.\nMore.`, { goalId: goal.value }, { kind: 'land', ref: goal.value });
      // A short job, the heaviest row a board holds: its request is kept with it, whole.
      const review = store.addTask('You are reviewing a change, not fixing it.\nThe diff', 'review', { originalRequest: 'review it', operation: 'review', targetId: '3', fixId: null, goalId: null, repo: null, evidence: 'the diff '.repeat(500), inputState: {} });
      if (!review.ok) throw review.error;
      const [tasks, goals] = [store.tasks(), store.goals()];
      if (!tasks.ok || !goals.ok) throw new Error('the board was not read');
      const whole: Titles = { tasks: Object.fromEntries(tasks.value.map((t) => [t.id, { brief: t.brief, name: t.name, reviewOf: t.reviewOf, goal: t.goalId ?? '', mode: t.mode, ...(t.origin === undefined ? {} : { origin: t.origin }) }])), goals: Object.fromEntries(goals.value.map((g) => [g.id, g.line])) };
      const reads: string[] = [];
      const fields: string[] = [];
      const listed = (row: TaskRow): TaskRow => new Proxy(row, { get: (kept, field): unknown => { fields.push(`${kept.id} ${String(field)}`); return Reflect.get(kept, field); } });
      const counted: Store = {
        ...store,
        task: (id) => { reads.push(id); return store.task(id); },
        goal: (id) => { reads.push(id); return store.goal(id); },
        tasks: () => { reads.push('the board'); return ok(tasks.value.map(listed)); },
        goals: () => { reads.push('every goal'); return store.goals(); },
      };
      for (const [id, title, made] of [
        ['1', asked, ['1']],
        ['2', 'Film workers end', ['2']],
        ['3', `Fix review notes · ${asked}`, ['3', '1']],
        ['4', 'Tighten retry handling', ['4']],
        ['7', 'Update from main · Ship retries', ['7', goal.value]],
        [review.value, `Review · ${asked}`, [review.value, '3', '1']],
        [goal.value, 'Ship retries', [goal.value]],
        ['404', '', ['404']],
        ['g404', '', ['g404', 'the board']],
      ] as const) expect([titleOf(id, counted), titleOf(id, whole), reads.splice(0)], id).toEqual([title, title, made]);
      // A goal with no ask of its own is found among the rows by the goal each names; only its own tasks are read further.
      fields.length = 0;
      expect([titleOf('g98', counted), titleOf('g98', whole), reads]).toEqual(['Say the queue in words', 'Say the queue in words', ['g98', 'the board']]);
      expect(fields.filter((f) => !f.startsWith('6 ') && !f.endsWith(' goalId'))).toEqual([]);
      expect(fields.filter((f) => f === '6 brief')).toHaveLength(1);
      // Another repo's view holds none of it, by a key as by a listing.
      expect(['1', review.value, goal.value, 'g98'].map((id) => titleOf(id, forRepo(store, '/elsewhere')))).toEqual(['', '', '', '']);
    } finally {
      store.close();
    }
  });

  // The owner's pick, 2026-12-12: a reply is drawn as written; each of its rows is pressed on the first id it says.
  it('finds a drawn row’s press on the first id it says, as written, and changes none of its words', () => {
    const pressed = (text: string): string | undefined => titledCells([c('t1', text)], () => 'Research and design', { rendered: true }).first?.id;
    expect(['See #1; then g9.', 'then g9; again #1.', 'unrelated research'].map(pressed)).toEqual(['1', 'g9', undefined]);
    expect(titledCells([c('t1', 'See #1')], () => 'Research and design', { rendered: true }).cells).toEqual([c('t1', 'See #1')]);
  });
});
