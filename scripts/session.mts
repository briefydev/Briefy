// R27 session driver (plan.md §11l): the same RPCs the TUI sends, against the live daemon.
// Run from the target repo after `briefy` started its daemon: bun <briefy>/scripts/session.mts
// Prints timings per turn, cards it answered, the board row, /diff /merge /report, and the transcript tail.
import { connect } from '../src/ui/client.js';
import { paths } from '../src/core/paths.js';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const c = await connect(paths.socket);
if (!c.ok) { console.log('no daemon:', c.error); process.exit(1); }
const client = c.value;
const log: string[] = [];
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
client.onEvent((e) => {
  if (e.type === 'turn.delta') return;
  const short = JSON.stringify(e).slice(0, 220);
  log.push(`${stamp()} ${short}`);
  if (['turn.done', 'turn.error', 'task.started', 'task.done', 'task.failed', 'task.verified', 'question.asked', 'tool.called', 'task.alert', 'memory.written'].includes(e.type)) console.log(`${stamp()} ${short}`);
});
const turn = async (input: string) => { console.log(`\n› ${input}`); const r = await client.call('turn.run', { input }); console.log(`${stamp()} reply:`, r.ok ? JSON.stringify(r.value).slice(0, 700) : r.error); return r; };
const status = await client.call('status'); console.log('status', JSON.stringify(status.ok ? status.value : status.error).slice(0, 300));
await turn('hi');
await turn('what can you build for me');
await turn('what does src/index.js do');
await turn(process.env['BRIEFY_TASK'] ?? 'add an MIT LICENSE file and mention it in the README');
const started = Date.now();
let row: any = null;
while (Date.now() - started < 600000) {
  await sleep(5000);
  const b = await client.call('board.list');
  const rows = b.ok && Array.isArray(b.value) ? b.value : [];
  row = rows.at(-1);
  if (row && ['done', 'failed', 'paused', 'merged'].includes(row.state)) break;
  const q = await client.call('status');
  const pending = (q.ok && (q.value as any).pending) || [];
  for (const p of pending) { console.log(`${stamp()} card: ${p.text} → allow`); await client.call('question.answer', { questionId: p.questionId, answer: 'allow' }); }
}
console.log(`${stamp()} board row:`, JSON.stringify({ id: row?.id, state: row?.state, adapter: row?.adapter, cost: row?.costUsd, ctx: row?.contextTokens, summary: row?.summary?.slice(0, 200), worktree: row?.worktree }));
if (row) {
  const d = await client.call('task.diff', { taskId: row.id }); console.log(`${stamp()} /diff:`, d.ok ? String(d.value).split('\n').slice(0, 12).join(' | ') : d.error);
  const m = await client.call('task.merge', { taskId: row.id }); console.log(`${stamp()} /merge:`, m.ok ? m.value : m.error);
  const rep = await client.call('task.report', { taskId: row.id }); console.log(`${stamp()} /report:`, rep.ok ? String(rep.value).slice(0, 300) : rep.error);
}
const tail = await client.call('transcript.tail', { limit: 50 }); console.log(`${stamp()} tail events:`, tail.ok && Array.isArray(tail.value) ? tail.value.length : tail);
client.close();
