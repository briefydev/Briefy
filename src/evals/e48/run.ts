// E48 — evidence and decay (M12.2, plan §0f): a rule that binds is counted, a rule overridden twice in a row is
// demoted to feedback with the reasons kept, and a rule a worker inferred that never fires expires on the sweep
// — no constraint is immortal by accident, and none is dropped without a record.
import { MEMORY } from '../../core/budgets.js';
import { neverRules } from '../../harness/never.js';
import { overrideText } from '../../harness/why.js';
import { OK_COLUMN, allPass, bootScripted, quietWorker, ratio, runEval, sampleOf, sequential, type EvalCase, type Sample, write } from '../kit.js';
import { tempRepo } from '../../workers/fixture.js';
import type { Booted } from '../../harness/boot.js';

type Metrics = { readonly detail: string };

const RULE = 'never run git push';
const PUSH = { command: 'git push origin main' };

type Verdict = { readonly ok: boolean; readonly detail: string };
const EXPECTED_FIRES = 2;

const hasRule = (b: Booted, kind: 'rule' | 'feedback', text: string): boolean => {
  const rows = b.store.byKind(kind);
  return rows.ok && rows.value.some((m) => m.text === text);
};

/** The rule kept, and the gate that reads it. */
const armed = (b: Booted): { readonly gate: ReturnType<typeof neverRules>; readonly memoryId: number } => {
  const kept = b.curator.propose({ text: RULE, kind: 'rule', tags: [], source: 'e48' });
  return { gate: neverRules(b.store), memoryId: kept.ok ? kept.value.id : 0 };
};

const counted = (b: Booted): Verdict => {
  const { gate, memoryId } = armed(b);
  gate('Bash', PUSH);
  gate('Bash', PUSH);
  gate('Bash', { command: 'git status' });
  const r = b.store.ratchetOf(memoryId);
  const fired = r.ok ? (r.value?.fired ?? -1) : -1;
  const stamped = r.ok && r.value?.lastFiredAt !== null;
  return { ok: fired === EXPECTED_FIRES && stamped, detail: `fired ${String(fired)} times` };
};

/** An override lets one call through; the rule binding again breaks the streak; two in a row demote. */
const demoted = (b: Booted): Verdict => {
  const { gate, memoryId } = armed(b);
  const first = overrideText(b.store, b.curator, memoryId, 'this one push is the release');
  const letThrough = gate('Bash', PUSH) === null;
  const boundAgain = gate('Bash', PUSH) === RULE;
  overrideText(b.store, b.curator, memoryId, 'again');
  const still = hasRule(b, 'rule', RULE);
  const second = overrideText(b.store, b.curator, memoryId, 'and again, in a row');
  const gone = !hasRule(b, 'rule', RULE) && hasRule(b, 'feedback', RULE);
  return { ok: first.includes('once') && letThrough && boundAgain && still && second.includes('feedback now') && gone, detail: `once:${String(letThrough)} bound-again:${String(boundAgain)} kept-after-broken-streak:${String(still)} demoted:${String(gone)}` };
};

const decayed = (b: Booted): Verdict => {
  const kept = b.curator.propose({ text: 'never touch the vendored sdk', kind: 'rule', tags: [], source: 'task:9', provenance: 'worker', confidence: 0.8 });
  const memoryId = kept.ok ? kept.value.id : 0;
  const before = b.store.memoryById(memoryId);
  const expires = before.ok && before.value !== null && before.value.expiresAt !== null;
  const swept = b.curator.sweep(Date.now() + MEMORY.workerTtlMs + 1);
  const after = b.store.memoryById(memoryId);
  const gone = after.ok && after.value === null;
  return { ok: expires && swept === 1 && gone, detail: `expires:${String(expires)} swept:${String(swept)} gone:${String(gone)}` };
};

const recorded = (id: string, v: Verdict): Sample<Metrics> => {
  write(`  ${v.ok ? 'ok ' : 'BAD'} ${id} ${v.detail}`);
  return sampleOf({ evalId: 'e48', candidate: 'ratchet', caseId: id, ok: v.ok, metrics: { detail: v.detail } });
};

const judge = async ({ id }: EvalCase): Promise<Sample<Metrics>> => {
  const b = await bootScripted(quietWorker(), await tempRepo());
  const v = id === 'e48-01' ? counted(b) : id === 'e48-02' ? demoted(b) : decayed(b);
  await b.stop();
  return recorded(id, v);
};

await runEval<Metrics>({
  id: 'e48',
  casesPath: 'src/evals/sets/e48.jsonl',
  defaultLimit: 3,
  columns: [OK_COLUMN, { key: 'moved', label: 'counters and expiry moved as stated', align: 'right' }],
  footer: 'gate: a deny is counted · two overrides in a row demote, a broken streak does not · an inferred rule that never fires expires',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('ratchet', samples, { moved: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
