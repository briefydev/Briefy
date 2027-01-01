// The status row says what is happening, in words, not `thinking` always: thinking before anything, the model's own
// words for what it is doing, the tool that is out in its own sentence, answering while the words stream — one row that
// lives through the turn and settles into its `✳ … done` in the same place.
import { describe, expect, it } from 'vitest';
import { asStamped } from '../core/events.js';
import type { CommandAction } from '../providers/command-actions.js';
import { transcriptLines } from './conversation.js';
import { tailLines } from './screen-fixture.js';
import { AS_YOU } from '../tools/as-you.js';
import { OWN_BROWSER } from '../tools/own-browser.js';
import { callDoing, frontLook, lookedAt, workerCallPhrases, type WorkerCall } from './doing-words.js';

/** A call's phrases as its row reads them. */
const workerCallWords = (call: WorkerCall, state: Parameters<typeof workerCallPhrases>[1]): string => workerCallPhrases(call, state).map((ph) => `${ph.doing} ${ph.on}`).join(' · ');
import { statusRowOf } from './front-row.js';
import { LOOK as LOOKS, stamper } from './screen-fixture.js';
import { initial, reduce, type Screen } from './state.js';

const LOOK = LOOKS.look;
const ev = stamper();
const status = (s: Screen, width = 80): string => (tailLines({ screen: s, width, now: 3000, turnStartedAt: 0, queue: [], welcome: [], look: LOOK })[1] ?? []).map((span) => span.text).join('').trimEnd();
const started = (): Screen => reduce(initial('x'), ev({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'is anything failing?' }));

describe('the status row before a turn', () => {
  const sent = [{ text: 'is anything failing?', at: 1000 }];
  const rows = (o: Partial<Parameters<typeof tailLines>[0]> = {}): readonly string[] => tailLines({ screen: initial('x'), width: 80, now: 3000, turnStartedAt: 0, queue: [], welcome: [], look: LOOK, sent, ...o }).map((spans) => spans.map((span) => span.text).join('').trimEnd()).filter((text) => text !== '');
  it('says the line is being worked on from when it was sent, and that it waits where the daemon says so', () => {
    expect(rows({ sent: [] })).toEqual([]);
    expect(rows()).toEqual(['✳ Getting your line ready… (2s)']);
    // Another sender's line of the same words waits in the follow-ups box, and says nothing of this one.
    expect(rows({ waiting: [{ input: 'is anything failing?', from: 'briefy say', since: 0 }] })).toEqual([' ┌ follow-ups', ' ○ the command line › is anything failing?', '✳ Getting your line ready… (2s)']);
    // This one waiting is said once, on the row alone, and whole in a narrow pane however long it waits.
    const waiting = [{ input: 'is anything failing?', since: 0 }];
    expect(rows({ waiting })).toEqual(['✳ Waiting: the chat is busy… (2s)']);
    expect(rows({ waiting, width: 40, now: 73_000 })).toEqual(['✳ Waiting: the chat is busy… (1m12s)']);
    expect(rows({ width: 30 })).toEqual(['✳ Getting your line… (2s)']);
    expect(rows({ screen: started() })).toEqual(['✳ Thinking… (3s)']);
  });

  it('says what else holds the line where the daemon names it, until its turn starts', () => {
    const git = reduce(initial('x'), ev({ type: 'turn.doing', turnId: 't1', text: 'waiting for git in this repository', before: true }));
    expect(rows({ screen: git })).toEqual(['✳ Waiting for git in this repository… (2s)']);
    expect(rows({ screen: reduce(git, ev({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'is anything failing?' })) })).toEqual(['✳ Thinking… (3s)']);
    // Taken back, as for a turn that ends before it starts: the next line does not show them.
    expect(rows({ screen: reduce(git, ev({ type: 'turn.doing', turnId: 't1', text: '', before: true })) })).toEqual(['✳ Getting your line ready… (2s)']);
    // Words of a turn that is over hold nothing.
    expect(rows({ screen: reduce(initial('x'), ev({ type: 'turn.doing', turnId: 't0', text: 'checking the board' })) })).toEqual(['✳ Getting your line ready… (2s)']);
  });
});

/** The conversation's rows once one call has its answer. */
const rowsAfter = (call: { readonly name: string; readonly input: unknown }, output: unknown): readonly string[] => {
  const called = reduce(started(), ev({ type: 'tool.called', turnId: 't1', callId: 'c1', ...call }));
  const s = reduce(called, ev({ type: 'tool.result', turnId: 't1', callId: 'c1', name: call.name, output, ms: 40 }));
  return transcriptLines(s, 80, [], { look: LOOK }).map((l) => l.map((span) => span.text).join('').trimEnd());
};

describe('the status row through a turn', () => {
  it('thinks, then says the model’s words, then the tool’s sentence, then answers — and settles in place', () => {
    let s = started();
    expect(status(s)).toBe('✳ Thinking… (3s)');
    s = reduce(s, ev({ type: 'turn.doing', turnId: 't1', text: 'I’ll check the board for anything failing.' }));
    expect(status(s)).toBe('✳ I’ll check the board for anything failing… (3s)');
    s = reduce(s, ev({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'act', input: { verb: 'merge', id: 'g10', text: '' } }));
    expect(status(s)).toBe('✳ Merging g10… (3s)');
    s = reduce(s, ev({ type: 'tool.result', turnId: 't1', callId: 'c1', name: 'act', output: 'merged', ms: 40 }));
    // The tool is back and the model says nothing new: it reads what came back (task row 100), never still on its last
    // sentence and never a bare `thinking` again.
    expect(status(s)).toBe('✳ Reading the result… (3s)');
    s = reduce(s, ev({ type: 'turn.delta', turnId: 't1', text: 'Nothing is failing. ' }));
    expect(status(s)).toBe('✳ Answering… (3s)');
    // Twelve seconds: a turn that long ends on a line of its own (a quick one ends on its answer, `conversation.ts`).
    s = reduce(s, ev({ type: 'turn.done', turnId: 't1', usage: { input: 15_767, output: 107, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1500, totalMs: 12_100 }));
    expect(tailLines({ screen: s, width: 80, now: 3000, turnStartedAt: 0, queue: [], welcome: [], look: LOOK })).toEqual([]);
    const rows = transcriptLines(s, 80, [], { look: LOOK }).map((l) => l.map((span) => span.text).join('').trimEnd());
    expect(rows.at(-1)).toMatch(/^✻ Worked for 12s · done \d\d:\d\d$/u);
    expect(rows.join('\n')).not.toMatch(/16k|15\.\dk/u);
  });

  // Walk 7, 2026-11-29: `⏺ Merged g1` stood over "goal g1 did not merge — it conflicts with main in README.md".
  it('says a refused act as not done, its own words under it', () => {
    const rows = rowsAfter({ name: 'act', input: { verb: 'merge', id: 'g10', text: '' } }, { error: 'goal g10 did not merge — it conflicts with main in README.md' });
    expect(rows.find((r) => r.startsWith('⏺'))).toMatch(/^⏺ Could not merge /u);
    expect(rows.join('\n')).not.toMatch(/Merged/u);
  });

  // A line's exit code is its last command's: tests that passed before a lookup that found nothing did not fail.
  it.each([
    ['npm test', 'Could not run tests'],
    ['cd /w && npm test 2>&1', 'Could not run tests'],
    ['npm run build; npx eslint src/a.ts', 'Commands did not all succeed'],
    ["bash -lc 'cd /w; npm test'", 'Could not run tests'],
    ["bash -lc 'npm test; which chromium'", 'Commands did not all succeed'],
    ['npm test 2>&1 | tail -30; npm run typecheck; lsof -nP -iTCP:4310', 'Commands did not all succeed'],
    ['npm test 2>&1 | grep FAIL', 'Commands did not all succeed'],
    ['npm test && which chromium', 'Commands did not all succeed'],
    // A substitution is part of its command, and a comment is none.
    ['npm test -- $(ls a; ls b)', 'Could not run tests'],
    ['# the suite; all of it\nnpm test', 'Could not run tests'],
    ['npm test\n# then; the rest', 'Could not run tests'],
    ['npm test # quick', 'Could not run tests'],
    ['# the suite\nnpm test; lsof -i', 'Commands did not all succeed'],
  ])('names the command that failed only where the line’s exit code is its own: %s', (command, expected) => {
    const rows = rowsAfter({ name: 'shell', input: { command } }, { error: 'Exit code 1' });
    expect(rows.find((r) => r.startsWith('⏺'))?.split(' ▸')[0]).toBe(`⏺ ${expected}`);
    expect(rows.join('\n')).toContain('Exit code 1');
  });

  it('says a refused line of several commands as not run, its reason under it', () => {
    const rows = rowsAfter({ name: 'shell', input: { command: 'npm test; git push' } }, { error: 'denied by user: shell', refused: true });
    expect(rows.find((r) => r.startsWith('⏺'))?.split(' ▸')[0]).toBe('⏺ Could not run tests');
    expect(rows.join('\n')).toContain('denied by user');
  });

  // The 17-job matrix, 2026-11-30: `⏺ Opened the pull request for #1` stood over a push to a folder, with no PR anywhere.
  it('says a pull request asked where origin is no GitHub as the push it was, and opened as opened', () => {
    const answered = (output: string): readonly string[] => {
      let s = reduce(started(), ev({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'act', input: { verb: 'pr', id: '1', text: '' } }));
      s = reduce(s, ev({ type: 'tool.result', turnId: 't1', callId: 'c1', name: 'act', output, ms: 40 }));
      return transcriptLines(s, 120, [], { look: LOOK }).map((l) => l.map((span) => span.text).join('').trimEnd()).filter((r) => r.startsWith('⏺'));
    };
    const folder = answered('pushed briefy/task-1 to origin (/tmp/o.git) — no pull request: origin is a folder on this computer, not a GitHub repository');
    expect(folder).toHaveLength(1);
    expect(folder[0]).toMatch(/^⏺ Pushed briefy\/task-1 to origin; no pull request: origin is a folder on this computer +40 ms$/u);
    expect(answered('opened PR #4 for Add a flag · https://github.com/o/r/pull/4')[0]).toMatch(/^⏺ Opened the pull request for #1 +40 ms$/u);
  });

  it('cuts a long sentence at a word, keeping the clock on the row', () => {
    const s = reduce(started(), ev({ type: 'turn.doing', turnId: 't1', text: 'I’ll look through every open pull request and each failing check on the board before I answer you.' }));
    const row = status(s, 60);
    expect(row.length).toBeLessThanOrEqual(60);
    expect(row).toMatch(/^✳ I’ll look through .*… \(3s\)$/u);
  });

  it('says briefy waits on you while its own card is open, and the way back once it is hidden', () => {
    // With the card hidden by a click outside, the row must not say `thinking … esc to interrupt`.
    const asked = reduce(started(), { ...ev({ type: 'question.asked', questionId: 'q1', text: 'open this page?', options: ['yes', 'no'] }), at: 2000 });
    const hidden = (id: string | null): string => (tailLines({ screen: asked, width: 80, now: 3000, turnStartedAt: 0, queue: [], welcome: [], look: LOOK, cardHidden: id })[1] ?? []).map((span) => span.text).join('').trimEnd();
    // Its clock is the card's, raised a second ago, never the turn's three.
    expect(status(asked)).toMatch(/^◉ waiting on you · a card is open {2,}1s$/u);
    expect(hidden('q1')).toMatch(/^◉ waiting on you · ↵ reopens the card {2,}1s$/u);
    // On a narrow pane the note gives way, marked, and the clock stays on the row.
    expect(status(asked, 30)).toBe('◉ waiting on you · a card…  1s');
    // A worker's card holds that worker, not the turn: the row stays the front's own.
    const worker = reduce(started(), ev({ type: 'question.asked', questionId: 'q2', text: 'may I delete dist?', options: ['allow', 'deny'], taskId: '62' }));
    expect(status(worker)).toBe('✳ Thinking… (3s)');
  });

  it('draws no clock on a card an older daemon gave no time for, rather than the turn’s', () => {
    const old = { ...started(), questions: [{ questionId: 'q1', text: 'open this page?', options: ['yes', 'no'] }] };
    expect(status(old)).toBe('◉ waiting on you · a card is open');
  });

  it('keeps the model’s words for its own turn only: news after the turn is over is not a status', () => {
    const done = reduce(started(), ev({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }));
    expect(reduce(done, ev({ type: 'turn.doing', turnId: 't1', text: 'late' })).doing).toBeNull();
  });
});

// The vendor's estimate counts while a thought runs, the answer carries what it took, and a thought whose estimates
// stopped says how long it has been quiet. No words go deeper with the clock alone: `Deep in thought` for minutes does
// not tell thinking from stuck.
describe('the thought, as it goes', () => {
  /** An event at an exact time on the daemon's clock. */
  const at = (ms: number, o: Record<string, unknown>): ReturnType<typeof asStamped> => asStamped(o, { seq: ms, at: ms, repo: '' });
  const opened = (): Screen => reduce(initial('x'), at(0, { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'can we apply any better strategy' }));
  const row = (s: Screen, now: number, width = 80): string => (tailLines({ screen: s, width, now, turnStartedAt: 0, queue: [], welcome: [], look: LOOK })[1] ?? []).map((span) => span.text).join('').trimEnd();
  const thinking = (s: Screen, ms: number, tokens: number, ended = false): Screen => reduce(s, at(ms, { type: 'turn.thinking', turnId: 't1', tokens, ended }));

  it('says no more than its stream said, however long the wait, on a path that says nothing while it thinks', () => {
    const s = opened();
    expect(row(s, 3000)).toBe('✳ Thinking… (3s)');
    expect(row(s, 10_000)).toBe('✳ Thinking… (10s)');
    expect(row(s, 25_000)).toBe('✳ Thinking… (25s)');
    expect(row(s, 41_000)).toBe('✳ Thinking… (41s)');
    // The row never says words its stream did not give, such as `Deep in thought` at 7 min 41 s.
    expect(row(s, 461_000)).toBe('✳ Thinking… (7m41s)');
  });

  it('counts the vendor’s estimate while a thought is open, and says what it took once the answer comes', () => {
    let s = thinking(opened(), 1000, 0);
    expect(row(s, 1500)).toBe('✳ Thinking… (1s)');
    s = thinking(s, 2000, 1400);
    expect(row(s, 13_000)).toBe('✳ Thinking… (13s · 1.4k tokens)');
    s = reduce(thinking(s, 7000, 1400, true), at(7100, { type: 'turn.delta', turnId: 't1', text: 'Yes: post twice a week. ' }));
    expect(row(s, 8000)).toBe('✳ Answering… (8s · thought 6s)');
    // A thought under a second is not worth a word beside the answer.
    const brief = reduce(thinking(thinking(opened(), 1000, 0), 1600, 0, true), at(1700, { type: 'turn.delta', turnId: 't1', text: 'Yes. ' }));
    expect(row(brief, 2000)).toBe('✳ Answering… (2s)');
  });

  it('says how long a thought has been quiet once its estimates stop, and holds the light still while it is', () => {
    const s = thinking(thinking(opened(), 1000, 0), 2000, 1400);
    expect(row(s, 31_000, 100)).toBe('✳ Thinking… (31s · 1.4k tokens)');
    // The count that stopped gives way to how long it has been quiet.
    expect(row(s, 40_000, 100)).toBe('✳ Thinking… (40s)   38s since last event');
    const cells = statusRowOf({ screen: s, width: 100, now: 40_000, turnStartedAt: 0, queue: [], welcome: [], look: LOOK, alive: true })?.cells ?? [];
    expect(cells.some((cell) => cell.text === 'Thinking…')).toBe(true);
    // A thought whose vendor sends no estimate is never called quiet: it may just be long.
    expect(row(thinking(opened(), 1000, 0), 40_000, 100)).toBe('✳ Thinking… (40s)');
  });

  it('says plain thinking where what the vendor says the thought is about does not fit, never a cut phrase', () => {
    const s = reduce(thinking(thinking(opened(), 1000, 0), 2000, 1400), at(2100, { type: 'turn.doing', turnId: 't1', text: 'Weighing the posting schedule against the reach numbers' }));
    expect(row(s, 13_000, 120)).toBe('✳ Thinking · Weighing the posting schedule against the reach numbers… (13s · 1.4k tokens)');
    expect(row(s, 13_000, 48)).toBe('✳ Thinking… (13s · 1.4k tokens)');
  });

  it('lets go of words said before the thought opened, and keeps what is said of it while it runs', () => {
    const waiting = reduce(opened(), at(500, { type: 'turn.doing', turnId: 't1', text: 'qwen3: waiting for the model' }));
    expect(row(waiting, 900)).toBe('✳ Qwen3: waiting for the model… (0s)');
    const s = thinking(waiting, 1000, 0);
    expect(row(s, 2000)).toBe('✳ Thinking… (2s)');
    const about = thinking(reduce(s, at(2100, { type: 'turn.doing', turnId: 't1', text: 'Weighing the schedule' })), 3000, 0);
    expect(row(about, 4000)).toBe('✳ Thinking · Weighing the schedule… (4s)');
    expect(row(thinking(thinking(about, 5000, 0, true), 6000, 0), 7000)).toBe('✳ Thinking… (7s)');
  });

  it('starts every turn with no thought, and takes none after the turn is over', () => {
    const done = reduce(thinking(opened(), 1000, 0), at(2000, { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 }));
    expect(thinking(done, 3000, 50).thinking).toEqual(done.thinking);
    expect(reduce(done, at(4000, { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'next' })).thinking).toBeNull();
  });
});

// Changed on purpose (the design, 2026-10-22): a call's tense is its state and its dot the outcome — `Read a.ts`, never
// `Read a.ts ✓` on every row (a reference CLI's `Reading → Read`, the other's green or red dot).
describe('a tool in the words a person uses', () => {
  it.each([
    ['bash', 'npm test', 'running', 'Running tests'],
    ['bash', 'npm run typecheck', 'done', 'Ran type checks'],
    ['bash', 'npx eslint src/a.ts', 'failed', 'Ran lint checks'],
    // A call a card holds is the call it is; its row says `held` (the design, 2026-10-22).
    ['bash', "sh -c 'npm run check'", 'waiting', 'Running checks'],
    // Git says what it did, or five rows of `Ran git` are alike.
    ['bash', 'git add test/', 'done', 'Ran git add'],
    ['bash', 'git log --oneline -3', 'done', 'Ran git log'],
    ['bash', 'git -C /w log', 'done', 'Ran git'],
    ['bash', 'npm run -s dup', 'done', 'Ran the duplicate check'],
    ['bash', 'rm -rf test-output', 'done', 'Ran rm'],
    ['bash', 'cat test.log', 'done', 'Ran cat test.log'],
    ['bash', "git commit -m 'fix test'", 'done', 'Ran git commit'],
    ['bash', 'cat src/a.test.ts', 'done', 'Ran cat a.test.ts'],
    ['bash', 'echo typecheck lint eslint', 'done', 'Ran echo'],
    ['bash', 'npm run build && npm test', 'done', 'Ran build'],
    ['bash', 'npm --prefix test run build', 'done', 'Ran npm'],
    ['bash', 'pytest tests/test_api.py', 'done', 'Ran tests · test_api.py'],
    ['bash', 'bun --bun node_modules/vitest/vitest.mjs run src/a.test.ts', 'done', 'Ran tests · a.test.ts'],
    // Live, 2026-11-27: node's own runner read `Ran node`, as a script run does.
    ['bash', 'node --test money.test.js 2>&1 | head -20', 'done', 'Ran tests · money.test.js'],
    // Changed on purpose: a program that runs or writes a file says which, from the command's own words.
    ['bash', 'node scripts/build.js', 'done', 'Ran node build.js'],
    // A script says its name with no extension on it too, from where the program takes its script.
    ['bash', 'bash ./build', 'running', 'Running bash build'],
    ['bash', 'cd /w && env CI=1 /bin/sh scripts/release --dry-run v1.2', 'done', 'Ran sh release'],
    ['bash', 'python3 tools/gen notes.md', 'done', 'Ran python3 gen'],
    ['bash', 'bash -x ./build', 'done', 'Ran bash'],
    ['bash', 'bash < build', 'done', 'Ran bash'],
    ['bash', 'bash $(which x)', 'done', 'Ran bash'],
    ['bash', 'sh $SCRIPT', 'done', 'Ran sh'],
    ['bash', 'python3 -u tools/gen.py --out=x.json 2> err.log', 'running', 'Running python3 gen.py'],
    ['bash', "cat > src/app.py <<'EOF'\nimport os.path\nprint(1) > old.txt\nEOF", 'running', 'Running cat > app.py'],
    ['bash', "python3 - <<'EOF'\nopen('notes.md')\nEOF", 'running', 'Running python3'],
    ['bash', 'cat a.txt > "out/my notes.md"', 'done', 'Ran cat > my notes.md'],
    ['bash', 'python3 -c "import os.path"', 'done', 'Ran python3'],
    ['bash', 'curl -s https://example.com/a.json', 'done', 'Ran curl'],
    ['bash', 'sleep 1.5 2>/dev/null', 'done', 'Ran sleep'],
    // Live, 2026-11-27: the script ran for six seconds under `Running chmod…`. A stage that only makes ready, and a
    // word that only runs the program after it, name nothing.
    ['bash', 'chmod +x scripts/soak.sh && time ./scripts/soak.sh', 'running', 'Running soak.sh'],
    ['bash', 'cd /w && env CI=1 npm test', 'done', 'Ran tests'],
    ['bash', 'mkdir -p out', 'done', 'Ran mkdir'],
    // A value set from a command, or with a blank in it, is one word: what runs is named by the command after it.
    ['bash', 't=$(mktemp -d) && cp src/gen.py "$t/" && python3 "$t/gen.py" && cmp "$t/a.js" src/a.js && echo same; grep -c x src/a.js', 'done', 'Ran cp gen.py'],
    ['bash', 'n=$(ls src | wc -l; echo ")") && npm test', 'done', 'Ran tests'],
    ['bash', 'd=`git rev-parse --show-toplevel` npx eslint src', 'done', 'Ran lint checks'],
    ['bash', 'NODE_OPTIONS="--a --b" npm test', 'done', 'Ran tests'],
    ['bash', '# why; it matters\nnpm test', 'done', 'Ran tests'],
    ['bash', '"$t/bin/gen.sh" --all', 'done', 'Ran gen.sh'],
    // Where the line does not spell its program out, the row names none.
    ['bash', 'version=$(node -p "1 + 1")', 'done', 'Ran a command'],
    ['bash', '$(which node) x', 'done', 'Ran a command'],
    ['bash', '(cd a && npm test)', 'done', 'Ran a command'],
    ['bash', 'npx jest src/a.test.ts', 'done', 'Ran tests · a.test.ts'],
    ['bash', 'cargo test', 'done', 'Ran tests'],
    // A check is said as what it did; how it came out is the row's dot (the design, 2026-10-22).
    ['check', 'test', 'failed', 'Checked test'],
    ['read', 'src/a.ts', 'done', 'Read a.ts'],
    ['edit', 'src/a.ts', 'running', 'Editing a.ts'],
    // Changed on purpose (seen live 2026-11-27): a write a rule refused read `Changed discount.js`. A call that did
    // nothing where it failed says so; a command that failed did run.
    ['write', 'src/a.ts', 'failed', 'Could not change a.ts'],
    ['edit', 'src/a.ts', 'failed', 'Could not edit a.ts'],
    ['read', 'src/gone.ts', 'failed', 'Could not read gone.ts'],
    ['grep', 'rateLimit', 'waiting', 'Searching for rateLimit'],
    ['list', 'src', 'done', 'Listed src'],
    ['fetch', 'example.com', 'running', 'Reading example.com'],
    ['agent', 'find callers', 'running', 'Asking find callers'],
    ['unknown', '', 'running', 'Running a call'],
  ] as const)('labels a worker call: %s %s %s', (verb, subject, state, expected) => {
    expect(workerCallWords({ verb, subject }, state)).toBe(expected);
  });

  it('says each part of a Codex command as the CLI read it, never the shell around it', () => {
    const command = '/bin/zsh -lc "pwd; sed -n 1,40p scripts/near.mts; rg -n BUDGET_MS scripts"';
    const said = (actions: readonly CommandAction[], state: 'running' | 'done' = 'done'): string => workerCallWords({ verb: 'bash', subject: command, actions }, state);
    expect(said([{ type: 'read', path: 'scripts/near.mts', name: 'near.mts' }, { type: 'search', query: 'BUDGET_MS', path: 'scripts' }])).toBe('Read near.mts · Searched for BUDGET_MS in scripts');
    expect(said([{ type: 'read', path: 'scripts/near.mts', name: 'near.mts' }], 'running')).toBe('Reading near.mts');
    expect(said([{ type: 'listFiles', path: null }])).toBe('Listed the repo');
    // A run of one verb is said once, and the same file read twice in a row once.
    expect(said([{ type: 'read', path: 'src/a.ts', name: 'a.ts' }, { type: 'read', path: 'src/b.ts', name: 'b.ts' }, { type: 'read', path: 'src/b.ts', name: 'b.ts' }])).toBe('Read a.ts, b.ts');
    // A part the CLI could not read is the command it is, said by its program.
    expect(said([{ type: 'unknown', command: 'npm run typecheck' }])).toBe('Ran type checks');
  });

  // The design (2026-10-22): a run of calls that only look folds to one line on the pane. A command is a look when every
  // stage of it reads, searches or lists — or only passes text on — and none writes a file.
  it.each([
    ['sed -n 1,40p src/ui/wheel.ts', { reads: ['wheel.ts'], searched: [], listed: [] }],
    ['cd /w && rg -n "owing" src/ui | head -20', { reads: [], searched: ['owing'], listed: [] }],
    ['grep -A 3 -n before src/a.ts; echo ---; cat src/b.ts', { reads: ['b.ts'], searched: ['before'], listed: [] }],
    // Live, 2026-11-27: four files read, and the row said `Read package.json`.
    ['cat cart.js cart.test.js README.md package.json; ls', { reads: ['cart.js', 'cart.test.js', 'README.md', 'package.json'], searched: [], listed: ['.'] }],
    ['ls src/engine', { reads: [], searched: [], listed: ['src/engine'] }],
    ['git log --oneline -5', { reads: ['git log'], searched: [], listed: [] }],
    // Read-only git and its pipes fold with the looking too.
    ['git ls-files | grep -iE "rules"', { reads: [], searched: ['rules'], listed: ['.'] }],
    // A real worker's call, which must not be drawn as `Ran grep` with its output.
    ['grep -n "rules" scripts/gate.sh package.json; wc -l < AGENTS.md; git check-ignore -v notes.md', { reads: ['AGENTS.md', 'git check-ignore'], searched: ['rules'], listed: [] }],
    ['sed -i s/a/b/ src/a.ts', null],
    ['cat src/a.ts > src/b.ts', null],
    ['npm test', null],
    ['cd /w', null],
    // A command run inside a word may do more than look; the same marks in quotes are text.
    ['X=$(rm -rf a) cat src/b.ts', null],
    ['cat `rm a; echo b.ts`', null],
    ['X=$(rm a) bash -lc "cat src/b.ts"', null],
    ["bash -lc 'cat \"$(rm a)\" src/b.ts'", null],
    ['cat src/b.ts <(rm a)', null],
    ["grep '$(x)' src/a.ts", { reads: [], searched: ['$(x)'], listed: [] }],
  ] as const)('reads a command as a look: %s', (command, looked) => {
    expect(lookedAt({ verb: 'bash', subject: command, command })).toEqual(looked);
  });

  it('says what each of the front’s tools is doing, from what it was given', () => {
    expect(callDoing('board', {})).toBe('reading the board');
    expect(callDoing('act', { verb: 'merge', id: 'g10' })).toBe('merging g10');
    expect(callDoing('act', { verb: 'diff', id: '142' })).toBe('reading #142\'s diff');
    expect(callDoing('act', { verb: 'mode', id: '', text: 'plan' })).toBe('changing the mode');
    expect([callDoing('act', { verb: 'checks', id: '', text: 'ci' }), frontLook('act', { verb: 'checks', text: 'ci' })]).toEqual(['filing the task that declares the checks CI runs', false]);
    // help only reads the command table: a look, folded like the board, and said as one.
    expect([callDoing('act', { verb: 'help', id: '', text: 'pr' }), callDoing('act', { verb: 'help', id: '', text: '' })]).toEqual(['reading the help for /pr', 'reading the command list']);
    expect([frontLook('act', { verb: 'help', text: 'pr' }), frontLook('act', { verb: 'merge', id: '4' })]).toEqual([true, false]);
    expect(callDoing('git', { args: ['log', '--oneline', '-5'] })).toBe('running git log --oneline');
    expect(callDoing('delegate', { task: 'add a page' })).toBe('handing it to a worker');
    expect(callDoing('read_file', { path: 'src/ui/state.ts' })).toBe('reading state.ts');
    expect(callDoing('list_files', { dir: '.' })).toBe('listing the repo');
    expect(callDoing('search', { pattern: 'rateLimit' })).toBe('searching for rateLimit');
    expect(callDoing('browser', { read: 'news.ycombinator.com/item?id=1' })).toBe('reading news.ycombinator.com');
    expect(callDoing('browser', { do: 'book a table' })).toBe('working in your browser');
    expect(callDoing('github', { mine: '' })).toBe('checking your GitHub');
    expect(callDoing('recall', { query: 'deploy' })).toBe('checking memory');
    expect(callDoing('shell', { command: '  lsof -i :3000' })).toBe('running lsof');
    expect(callDoing('shell', { command: 'caffeinate -d -i -t 3600', background: true })).toBe('starting caffeinate');
    expect(callDoing('something_new', {})).toBe('running something_new');
  });
});

// The git tool's `then` (2026-12-03): a batch says it is more than its first command, and is a look only where all are.
describe('the git tool’s batch on the screen', () => {
  it('names the batch past its first command, and folds it into the looks only where every command looks', () => {
    expect(callDoing('git', { args: ['switch', '-c', 'x'], then: [['add', '-A'], ['commit', '-m', 'y']] })).toBe('running git switch -c and 2 more');
    expect([frontLook('git', { args: ['status'], then: [['commit', '-m', 'x']] }), frontLook('git', { args: ['status'], then: [['diff']] })]).toEqual([false, true]);
  });
});

describe('output the chat does not model', () => {
  it('shows the whole note that a chat’s commands run as the person, wrapped to a narrow pane', () => {
    const s = reduce(started(), ev({ type: 'turn.unmodeled', turnId: 't1', ...AS_YOU }));
    for (const width of [80, 40]) {
      const rows = transcriptLines(s, width, [], { look: LOOK }).map((l) => l.map((span) => span.text).join('').trimEnd());
      expect(Math.max(...rows.map((r) => r.length))).toBeLessThanOrEqual(width);
      expect(rows.map((r) => r.trim()).join(' ')).toContain(`⏺ ${AS_YOU.kind} ${AS_YOU.text}`);
    }
  });

  it('shows whose browser was used in a row of its own, over the goal’s answer', () => {
    const s = [{ type: 'turn.unmodeled' as const, turnId: 't1', ...OWN_BROWSER }, { type: 'turn.delta' as const, turnId: 't1', text: 'It is saved.' }, { type: 'turn.done' as const, turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }].reduce((at, e) => reduce(at, ev(e)), started());
    const rows = transcriptLines(s, 80, [], { look: LOOK }).map((l) => l.map((span) => span.text).join('').trim()).filter((r) => r !== '');
    expect(rows.slice(rows.findIndex((r) => r.startsWith('⏺ own browser'))), rows.join('\n')).toEqual([
      '⏺ own browser This runs in Briefy’s own browser, not yours, so none of your',
      'sign-ins are used. /browser pair says how to use yours.',
      '⏺ It is saved.',
    ]);
  });

  it('keeps every setup note of a turn, each in a row of its own, and counts one that comes again', () => {
    const notes = ['commands run as you', 'one hook is off', 'one server did not start', 'one plugin was left out'];
    let s = started();
    for (const text of [...notes, 'one hook is off']) s = reduce(s, ev({ type: 'turn.unmodeled', turnId: 't1', kind: 'setup', text }));
    const rows = transcriptLines(s, 80, [], { look: LOOK }).map((l) => l.map((span) => span.text).join('').trimEnd()).filter((r) => r.startsWith('⏺'));
    expect(rows.map((r) => r.replace(/\s+×2$/u, ' ×2'))).toEqual(notes.map((text) => `⏺ setup ${text}${text === 'one hook is off' ? ' ×2' : ''}`));
  });

  it('draws each kind as one row of the turn before its answer, its text on one line, counted when it comes again', () => {
    let s = started();
    s = reduce(s, ev({ type: 'turn.unmodeled', turnId: 't1', kind: 'system/status', text: '{"status":\n"compacting"}' }));
    s = reduce(s, ev({ type: 'turn.unmodeled', turnId: 't1', kind: 'item/imageView', text: '{"path":"a.png"}' }));
    s = reduce(s, ev({ type: 'turn.unmodeled', turnId: 't1', kind: 'system/status', text: '{"status":null}' }));
    s = reduce(s, ev({ type: 'turn.delta', turnId: 't1', text: 'Done.' }));
    s = reduce(s, ev({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }));
    const rows = transcriptLines(s, 80, [], { look: LOOK }).map((l) => l.map((span) => span.text).join('').trimEnd());
    expect(rows.filter((r) => r.startsWith('⏺'))).toEqual([expect.stringMatching(/^⏺ system\/status \{"status":null\}\s+×2$/u), expect.stringMatching(/^⏺ item\/imageView \{"path":"a\.png"\}$/u), '⏺ Done.']);
  });
});
