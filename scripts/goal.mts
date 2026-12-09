// R27 phase-2 driver (plan.md §11m): one goal line through the live daemon — the plan card, dependency order,
// the goal report. Run from the target repo after its daemon is up:
//   BRIEFY_HOME=... bun <briefy>/scripts/goal.mts "add a flag, a test for it, then update the readme"
import { connect } from '../src/ui/client.js';
import { paths } from '../src/core/paths.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const c = await connect(paths.socket);
if (!c.ok) { console.log('no daemon:', c.error); process.exit(1); }
const client = c.value;
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const line = process.argv[2] ?? 'add a --upper flag to the greeter, add a smoke test for it, then update the README';
let goalDone = false;
const shown = new Set<string>();

client.onEvent((e: any) => {
  if (e.type === 'turn.delta') return;
  if (e.type === 'goal.done') goalDone = true;
  if (['goal.planned', 'goal.approved', 'goal.dropped', 'goal.done', 'task.started', 'task.done', 'task.failed', 'task.verified', 'task.alert', 'question.asked'].includes(e.type)) {
    console.log(`${stamp()} ${JSON.stringify(e).slice(0, 400)}`);
  }
});

console.log(`\n› ${line}`);
const t = await client.call('turn.run', { input: line });
console.log(`${stamp()} ack:`, t.ok ? JSON.stringify(t.value).slice(0, 300) : t.error);

const deadline = Date.now() + 900_000;
while (Date.now() < deadline && !goalDone) {
  await sleep(3000);
  const s = await client.call('status');
  const pending = (s.ok && (s.value as any).pending) || [];
  for (const p of pending) {
    if (shown.has(p.questionId)) continue;
    shown.add(p.questionId);
    const plan = p.options.join(',') === 'y,e,n';
    console.log(`\n${stamp()} ── card ──\n${p.text}\n── keys: ${p.options.join(' · ')}`);
    const answer = plan ? 'y' : 'allow';
    await client.call('question.answer', { questionId: p.questionId, answer });
    console.log(`${stamp()} answered ${answer}`);
  }
}

const board = await client.call('board.list');
const rows: any[] = board.ok && Array.isArray(board.value) ? board.value : [];
for (const r of rows) console.log(`${stamp()} row #${r.id} goal=${r.goalId ?? '-'} deps=${r.dependsOn ?? '-'} ${r.state} · ${r.adapter ?? '-'} · $${(r.costUsd ?? 0).toFixed(2)} · ${String(r.summary ?? '').slice(0, 120)}`);
const goals = await client.call('goals.list');
console.log(`${stamp()} goals:`, goals.ok ? JSON.stringify(goals.value).slice(0, 600) : goals.error);
for (const r of rows.filter((r) => r.state === 'done')) {
  const d = await client.call('task.diff', { taskId: r.id });
  console.log(`${stamp()} /diff ${r.id}:`, d.ok ? String(d.value).split('\n').slice(0, 6).join(' | ') : d.error);
}
client.close();
