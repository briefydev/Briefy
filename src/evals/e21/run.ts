// User flow: merging — a done task's work read with /diff, landed with /merge, kept with /kill, gone with /drop.
// E21 — the results loop (pain 9, R26): a done task's work is one command away — /diff shows it, /merge lands
// it on the checkout's branch (never over an edit it would write), /kill keeps the worktree, /drop removes it.
//
// The order changed with A14 (plan.md 25.13): a merged task gives its checkout back on the merge itself, since
// its commits are in the developer's history by then and 1,481 orphaned directories were the cost of keeping
// them. So `/open` is asserted *before* the merge, where a ready-to-take checkout is exactly what it is for,
// and the assertion after it is that the directory is gone. `/drop` on a reclaimed task answers rather than
// refuses — the state it asks for already holds.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mergeTask, openTask } from '../../harness/results.js';
import { dropTask } from '../../harness/drop-work.js';
import { diffOf } from '../../harness/branch-diff.js';
import { commitAll, tempRepo } from '../../workers/fixture.js';
import { OK_COLUMN, adapterOf, allPass, observe, ratio, runEval, runOne, sampleOf, taskState, toolEvent, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';

type Metrics = { readonly diffLines: number; readonly merged: boolean; readonly refusedDirty: boolean; readonly droppedOk: boolean };

const FILE = 'NOTES.md';
const CHECKS = 4;

type Booted = Awaited<ReturnType<typeof observe>>['b'];

/** `path` holding `text`, staged: an uncommitted edit git tracks. */
const staged = async (repo: string, path: string, text: string): Promise<void> => {
  await writeFile(join(repo, path), text);
  execFileSync('git', ['-C', repo, 'add', path]);
};

/** diff → openable → refused over an edit it writes → merged past one it does not → landed → reclaimed → dropped. */
const exercise = async (b: Booted, repo: string, id: string): Promise<Metrics> => {
  const diff = await diffOf(b.store, repo, id);
  // While the task is done and waiting to be taken, its checkout is real and openable.
  const openable = (await openTask(b.store, id)).ok;
  const diffLines = diff.ok ? diff.value.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length : 0;
  // With nobody to ask, as here (2026-12-11, `merge-card.ts outOfTheWay`): an uncommitted edit to a file the merge
  // writes is refused, never landed on...
  await staged(repo, FILE, 'mine, uncommitted');
  const refused = await mergeTask({ store: b.store, bus: b.bus }, repo, id);
  const refusedDirty = !refused.ok && refused.error.includes('uncommitted');
  execFileSync('git', ['-C', repo, 'rm', '-qf', FILE]);
  // ...and one to a file it does not write stays as it is, still staged, while the merge goes on.
  await staged(repo, 'dirty.txt', 'uncommitted');
  const merged = await mergeTask({ store: b.store, bus: b.bus }, repo, id);
  const kept = execFileSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).split('\n').includes('dirty.txt');
  const landed = kept && (await readFile(join(repo, FILE), 'utf8').catch(() => '')).includes('written by the worker');
  // The merge reclaimed it: there is nothing left to open, and /drop says so instead of erroring.
  const reclaimed = !(await openTask(b.store, id)).ok;
  const dropped = await dropTask({ store: b.store, bus: b.bus }, id);
  const droppedOk = openable && reclaimed && dropped.ok;
  return { diffLines, merged: merged.ok && landed, refusedDirty, droppedOk };
};

/** Writes a file, commits, reports the change. */
const writer: WorkerAdapter = adapterOf(
  (o) =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      await writeFile(join(o.cwd, FILE), '# notes\n\nwritten by the worker\n');
      commitAll(o.cwd, 'add notes');
      yield toolEvent('Write', { file_path: FILE });
      yield { type: 'output', output: { kind: 'report', summary: 'added NOTES.md', changes: [{ path: FILE, kind: 'added', note: '' }], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] } };
    },
);

await runEval<Metrics>({
  id: 'e21',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'loop', label: 'diff · merge · dirty refused · drop', align: 'right' },
  ],
  footer: 'gate: /diff shows the change, a done task opens, /merge refuses over an uncommitted edit it writes and lands past one it does not, the merged file is in the checkout, the merge reclaims the worktree and /drop says so',
  run: async () => {
    const repo = await tempRepo();
    const { b } = await observe(writer, repo);
    const id = 'e21-01';
    const r = await runOne(b, id, 'add a notes file');
    const m = await exercise(b, repo, id);
    const state = taskState(b, id);
    await b.stop();
    const ok = r.ok && state === 'merged' && m.diffLines > 0 && m.merged && m.refusedDirty && m.droppedOk;
    write(`  ${id} ${ok ? 'ok ' : 'BAD'} report=${String(r.ok)} state=${state} diff+=${String(m.diffLines)} refusedDirty=${String(m.refusedDirty)} merged=${String(m.merged)} dropped=${String(m.droppedOk)}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e21', candidate: 'results', caseId: id, ok, metrics: m })];
    return [allPass('results', samples, { loop: ratio([m.diffLines > 0, m.merged, m.refusedDirty, m.droppedOk].filter(Boolean).length, CHECKS) })];
  },
});
