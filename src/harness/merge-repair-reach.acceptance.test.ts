// Dependable, part 10, the second half: a brief Briefy writes never names a file outside the worker's reach. Tasks
// #2556, #2496 and #2526 were filed to fix a merge-queue red and told to `grep` the queue's own log under
// `~/.local/state/briefy-gate/logs/full-<sha>.log`, which no worker's jail reaches — so each one argued with the
// permission judge instead of fixing the red. The queue's red lines and its log tail belong in the brief at filing,
// read on the host where the log is, as a goal's files are.
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { ok } from '../core/result.js';
import { taskIn } from '../memory/store.js';
import { describePermission } from '../workers/describe.js';
import { tempDir } from '../workers/fixture.js';
import { createDisposition } from './disposition.js';
import { freshStore } from './fixture.js';
import { sentBackWhy } from './queue-out.js';

/** The goal the queue sent back, and the commit its note names (`scripts/gate.sh out`: `${2:0:8}`). */
const GOAL = 'g7';
const SHA = 'abcdef1234';
/** What the runner itself said, which the brief must still carry. */
const SAID = "main's full run went red with it: src/engine/chat-live.test.ts";
/** The worker that reads the brief: every path in it is measured from its checkout. */
const WORKER = join(paths.worktrees, 'briefy-acceptance', 'briefy', 'slot-20');
/** A path with at least two segments — `/resume` in the brief's prose names no file. */
const NAMED_PATH = /\/[\w.-]+(?:\/[\w.-]+)+/gu;
/** How many lines of the log a brief carries at the end of it. */
const TAIL = 20;
const NOISE = 25;

/** Every file the brief tells the worker to open that its jail would refuse it — as the queue's own `grep` did. */
const outOfReach = (brief: string): readonly string[] =>
  [...brief.matchAll(NAMED_PATH)].map((m) => m[0]).filter((path) => describePermission('Bash', { command: `grep -n red ${path}` }, WORKER).blastRadius.includes('OUTSIDE'));

/** The note the runner leaves when it sends `GOAL` back, naming `log` as the full run's log. */
const noteIn = (state: string, log: string): void => { writeFileSync(join(state, 'queue'), `2026-10-28 12:52 out queue/${GOAL} abcdef12 ${SAID} (${log})\n`); };

/** The brief Briefy files against the goal when the queue's send-back reaches it — the one a worker is given. */
const filedBrief = async (state: string): Promise<string> => {
  const why = await sentBackWhy({ entry: GOAL, sha: SHA, state });
  const store = freshStore(), bus = createBus();
  let filed = '';
  const fileTask = (line: string): void => { const added = store.addTask(line, 'implement'); filed = added.ok ? added.value : ''; };
  const disposition = createDisposition({ store, bus, cwd: state, profile: () => 'full-auto', merge: () => Promise.resolve(ok('merged')), join: (_goal, line) => { fileTask(line); return ok(filed); } });
  bus.emit({ type: 'task.alert', taskId: GOAL, kind: 'queue-out', detail: 'sent back', why: why ?? '' });
  const brief = taskIn(store, filed)?.brief ?? '';
  disposition.stop();
  store.close();
  return brief;
};

describe('the repair brief Briefy files for a merge-queue red', () => {
  // Done when: the filed brief stays within worker reach, and names no file outside it — not the queue's own log
  // under the daemon's state folder, which is #2556's `grep` and the three tasks that argued with the judge.
  it("names no file outside the worker's reach, and still says what the runner said", async () => {
    const state = await tempDir();
    // Named but never written: the queue's log lives on the host, where this worker has no business reading.
    noteIn(state, join(homedir(), '.local', 'state', 'briefy-gate', 'logs', 'full-acceptance.log'));
    const brief = await filedBrief(state);
    expect(outOfReach(brief)).toEqual([]);
    expect(brief).not.toContain('briefy-gate');
    expect(brief).toContain(SAID);
  });

  // Done when: the queue's red lines and log tail go into the brief at filing. Read on the host before the task is
  // filed, so the worker is handed the evidence rather than a path it cannot open.
  it('carries the red lines and the last twenty log lines, and no log file to open', async () => {
    const state = await tempDir(), log = join(state, 'logs', 'full-abcdef12.log');
    mkdirSync(join(state, 'logs'));
    const rows = Array.from({ length: NOISE }, (_, i) => `output ${String(i)}`);
    writeFileSync(log, [
      ' FAIL  src/engine/chat-live.test.ts > draws the queue',
      'AssertionError: expected 3 to be 4',
      ' ❯ src/engine/chat-live.test.ts:184:7',
      ...rows,
    ].join('\n'));
    noteIn(state, log);
    const brief = await filedBrief(state);
    const [, evidence = ''] = brief.split('Red lines:\n');
    const [red = '', tail = ''] = evidence.split('\nLog tail:\n');
    expect(red.split('\n')).toEqual([
      'FAIL  src/engine/chat-live.test.ts > draws the queue',
      '  AssertionError: expected 3 to be 4',
      '  ❯ src/engine/chat-live.test.ts:184:7',
    ]);
    expect(tail.split('\n')).toEqual(rows.slice(-TAIL));
    expect(brief).not.toMatch(/\.log\b/u);
  });

  // Done when: with nothing to show, the new path says so — never a blank stretch of brief, and never an empty
  // reading dressed up as a failure.
  it('says an empty log is empty, and keeps the runner\'s own words beside it', async () => {
    const state = await tempDir(), log = join(state, 'full-abcdef12.log');
    writeFileSync(log, ' \n');
    noteIn(state, log);
    expect(await filedBrief(state)).toContain(`The merge queue sent this back: ${SAID}\nQueue log is empty; no red lines or log tail were recorded.`);
  });

  // Done when: where the new path fails, the brief says it failed and why — the reader of the brief is the caller,
  // and a read that quietly produced nothing is how the send-back said only "sent back" before (#2051).
  it('reports why the log could not be read, instead of filing the brief as if it had been', async () => {
    const state = await tempDir(), log = join(state, 'full-abcdef12.log');
    // A directory where the runner's note named a file: the read fails for a reason the brief has to carry.
    mkdirSync(log);
    noteIn(state, log);
    const brief = await filedBrief(state);
    expect(brief).toContain('Queue log could not be read:');
    expect(brief).toContain('EISDIR');
  });
});
