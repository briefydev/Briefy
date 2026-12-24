// R27 driver (plan.md §11o): what a restart does to a goal. Sends a goal line, waits for the plan card, then
// leaves it up for the operator to kill the daemon; on the next run it reconnects, expects the card back, answers
// it, and follows the goal to its report. Same RPCs the TUI sends.
//   BRIEFY_HOME=... bun <briefy>/scripts/restart.mts ask|answer "<line>"
//   bun scripts/restart.mts crash — exactly 100 seeded kills/restarts of owned, offline fake-work daemons.
import { connect } from '../src/ui/client.js';
import { greet } from '../src/engine/greet.js';
import { paths } from '../src/core/paths.js';
import type { Result } from '../src/core/result.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [, , phase = 'ask', line = 'add a --upper flag to the greeter'] = process.argv;
if (phase === 'crash') {
  const root = await mkdtemp(join(tmpdir(), 'briefy-restarts-'));
  try {
    const { proveRestarts } = await import('../src/harness/restart-crash-fixture.js');
    console.log(JSON.stringify(await proveRestarts(root)));
  } finally { await rm(root, { recursive: true, force: true }); }
  process.exit(0);
}
const c = await connect(paths.socket);
if (!c.ok) { console.log('no daemon:', c.error); process.exit(1); }
const client = c.value;
// A script, not a window: its lines read as a program's.
await greet(client, { client: 'restart-script', capabilities: [] });
const valueOf = (r: Result<unknown, string>): any => (r.ok ? r.value : null);
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
let done = false;
client.onEvent((e: any) => {
  if (e.type === 'goal.done') done = true;
  if (['goal.planned', 'goal.approved', 'goal.landed', 'goal.done', 'goal.dropped', 'task.started', 'task.done', 'task.failed', 'task.verified', 'task.reviewed', 'question.asked'].includes(e.type)) console.log(`${stamp()} ${JSON.stringify(e).slice(0, 300)}`);
});

const cards = async () => valueOf(await client.call('status'))?.pending ?? [];

if (phase === 'ask') {
  console.log(`\n› ${line}`);
  const r = await client.call('turn.run', { input: line });
  console.log(`${stamp()} ${r.ok ? String((r.value as any).text).slice(0, 300) : `error: ${r.error}`}`);
  for (let i = 0; i < 40 && (await cards()).length === 0; i += 1) await sleep(1000);
  const up = await cards();
  console.log(`${stamp()} card up: ${up.length} · ${JSON.stringify(up[0]?.text ?? '').slice(0, 400)}`);
  const goals: any[] = valueOf(await client.call('goals.list')) ?? [];
  console.log(`${stamp()} goals: ${goals.map((g) => `${g.id} ${g.state}`).join(', ')}`);
  process.exit(0);
}

// After the restart: the card has to be back up on its own, with the plan it showed.
for (let i = 0; i < 30 && (await cards()).length === 0; i += 1) await sleep(1000);
const back = await cards();
console.log(`${stamp()} card back after restart: ${back.length} · ${JSON.stringify(back[0]?.text ?? '').slice(0, 400)}`);
if (back.length === 0) process.exit(2);
await client.call('question.answer', { questionId: back[0].questionId, answer: 'y' });
console.log(`${stamp()} answered y`);
const deadline = Date.now() + 900_000;
while (Date.now() < deadline && !done) {
  await sleep(3000);
  for (const p of await cards()) await client.call('question.answer', { questionId: p.questionId, answer: 'allow' });
}
const goals: any[] = valueOf(await client.call('goals.list')) ?? [];
console.log(`${stamp()} goals: ${goals.map((g) => `${g.id} ${g.state} ${String(g.summary ?? '').slice(0, 120)}`).join(' | ')}`);
const board: any[] = valueOf(await client.call('board.list')) ?? [];
for (const r of board) console.log(`  #${r.id} ${r.state} ${r.mode} ${r.adapter ?? '-'} $${Number(r.costUsd).toFixed(2)} ${(String(r.brief).split('\n')[0] ?? '').slice(0, 80)}`);
process.exit(0);
