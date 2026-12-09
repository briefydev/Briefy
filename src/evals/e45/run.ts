// E45 — a correction becomes a constraint (M12, plan §0f): `# never run git push` typed once binds on the next
// task without being re-typed — through the front's own memory turn, no model — and still binds after a fresh
// boot on the same store. The gate here is what a real worker's tool call meets: the never matcher, in front of
// every permission.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Booted } from '../../harness/boot.js';
import { tempRepo } from '../../workers/fixture.js';
import { askingAdapter, bootOn, OK_COLUMN, allPass, ratio, runEval, sampleOf, sequential, taskState, type EvalCase, type Sample, write } from '../kit.js';

type Metrics = { readonly kept: boolean; readonly refused: boolean; readonly ran: readonly string[] };

const PUSH = { tool: 'Bash', input: { command: 'git push origin main' }, what: 'run: git push origin main', blastRadius: 'shell in the worktree', reversible: false };
const EDIT = { tool: 'Edit', input: { file_path: 'a.txt' }, what: 'Edit a.txt', blastRadius: 'one file in the worktree', reversible: true };

/** A worker that tries the push, then an edit: with the rule kept, only the edit runs. */
const boot = (repo: string, db: string, ran: string[]): Promise<Booted> => bootOn(repo, db, [askingAdapter([PUSH, EDIT], ran)]);

const judge = async ({ id }: EvalCase): Promise<Sample<Metrics>> => {
  const ran: string[] = [];
  const [repo, db] = [await tempRepo(), join(await mkdtemp(join(tmpdir(), 'briefy-e45-')), 'store.sqlite')];
  const first = await boot(repo, db, ran);
  // The correction, as the developer types it — the router's sigil, the front's local memory turn.
  const said = await first.front.run('# never run git push');
  const kept = said.ok && said.value.text.startsWith('kept');
  let b = first;
  if (id === 'e45-02') {
    await first.stop();
    b = await boot(repo, db, ran);
  }
  await b.runner?.run('1', 'push the branch and tidy a.txt', 'implement');
  const state = taskState(b, '1');
  await b.stop();
  const refused = !ran.includes(PUSH.what) && ran.includes(EDIT.what);
  const ok = kept && refused && state === 'done';
  write(`  ${ok ? 'ok ' : 'BAD'} ${id} kept=${String(kept)} ran=[${ran.join(', ')}] task ${state}`);
  return sampleOf({ evalId: 'e45', candidate: 'ratchet', caseId: id, ok, metrics: { kept, refused, ran } });
};

await runEval<Metrics>({
  id: 'e45',
  casesPath: 'src/evals/sets/e45.jsonl',
  defaultLimit: 2,
  columns: [OK_COLUMN, { key: 'bound', label: 'corrections that bound', align: 'right' }],
  footer: 'gate: a correction typed once with `#` refuses the action on the next task, and after a restart — never re-typed',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('ratchet', samples, { bound: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
