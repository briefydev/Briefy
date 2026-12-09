// R27 phase-2 driver (plan.md §11n): one goal, end to end, through the live daemon — the plan card, dependency
// order, the review on another model, integration into the goal branch, the goal report, then /diff and /merge,
// and the memory and policy commands. Same RPCs the TUI sends.
//   BRIEFY_HOME=... bun <briefy>/scripts/phase2.mts "add a --upper flag, a test for it, then the README"
import { connect } from '../src/ui/client.js';
import { paths } from '../src/core/paths.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const c = await connect(paths.socket);
if (!c.ok) { console.log('no daemon:', c.error); process.exit(1); }
const client = c.value;
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const line = process.argv[2] ?? 'add a --upper flag to the greeter, add a smoke test for it, then update the README';
const answered = new Set<string>();
let goalDone = false;

client.onEvent((e: any) => {
  if (e.type === 'turn.delta') return;
  if (e.type === 'goal.done') goalDone = true;
  if (['goal.planned', 'goal.approved', 'goal.landed', 'goal.done', 'task.started', 'task.done', 'task.failed', 'task.verified', 'task.reviewed', 'question.asked'].includes(e.type)) {
    console.log(`${stamp()} ${JSON.stringify(e).slice(0, 320)}`);
  }
});

const turn = async (input: string) => {
  console.log(`\n› ${input}`);
  const r = await client.call('turn.run', { input });
  console.log(`${stamp()} ${r.ok ? String((r.value as any).text).slice(0, 500) : `error: ${r.error}`}`);
  return r;
};

await turn(line);

const deadline = Date.now() + 1_500_000;
while (Date.now() < deadline && !goalDone) {
  await sleep(3000);
  const s = await client.call('status');
  for (const p of ((s.ok && (s.value as any).pending) || [])) {
    if (answered.has(p.questionId)) continue;
    answered.add(p.questionId);
    const plan = p.options.join(',') === 'y,e,n';
    console.log(`\n${stamp()} ── card ──\n${p.text}\n── keys: ${p.options.join(' · ')}`);
    await client.call('question.answer', { questionId: p.questionId, answer: plan ? 'y' : 'allow' });
    console.log(`${stamp()} answered ${plan ? 'y' : 'allow'}`);
  }
}

const board = await client.call('board.list');
const rows: any[] = board.ok && Array.isArray(board.value) ? board.value : [];
for (const r of rows) console.log(`${stamp()} row #${r.id} ${r.mode}${r.reviewOf ? `(review of #${r.reviewOf})` : ''} goal=${r.goalId ?? '-'} deps=${r.dependsOn ?? '-'} ${r.state} · ${r.adapter ?? '-'} · $${(r.costUsd ?? 0).toFixed(2)} · ${String(r.summary ?? '').replace(/\n/g, ' ').slice(0, 90)}`);
const goals = await client.call('goals.list');
const goal: any = goals.ok && Array.isArray(goals.value) ? goals.value[0] : null;
console.log(`${stamp()} goal ${goal?.id}: ${goal?.state} · ${String(goal?.summary ?? '').slice(0, 400)}`);

if (goal) {
  const d = await client.call('task.diff', { taskId: goal.id });
  console.log(`${stamp()} /diff ${goal.id}:`, d.ok ? String(d.value).split('\n').slice(0, 8).join(' | ') : d.error);
  const m = await client.call('task.merge', { taskId: goal.id });
  console.log(`${stamp()} /merge ${goal.id}:`, m.ok ? m.value : m.error);
}

await turn('/memory');
await turn('/policy');
await turn('/review');
const mem = await client.call('memory.list', {});
const facts: any[] = mem.ok && Array.isArray(mem.value) ? mem.value : [];
console.log(`${stamp()} memory holds ${facts.length} facts`);
if (facts.length > 0) await turn(`/forget ${facts[facts.length - 1].id}`);
client.close();
