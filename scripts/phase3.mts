// R27 phase-3 driver (plan.md §11n): two repos on one daemon, each with its own board and card; `briefy doctor`
// at the end. Two clients, the same RPCs the TUI sends.
//   BRIEFY_HOME=... bun <briefy>/scripts/phase3.mts <repoA> <repoB>
import { connect } from '../src/ui/client.js';
import { paths } from '../src/core/paths.js';
import { doctor, doctorLines } from '../src/harness/doctor.js';
import type { Result } from '../src/core/result.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [, , repoA = '/tmp/bp4a', repoB = '/tmp/bp4b'] = process.argv;
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const valueOf = (r: Result<unknown, string>): any => (r.ok ? r.value : null);

const open = async (cwd: string, label: string) => {
  const c = await connect(paths.socket);
  if (!c.ok) throw new Error(`no daemon: ${c.error}`);
  const client = c.value;
  const attached: any = valueOf(await client.call('repo.attach', { cwd }));
  client.attach(attached.repo);
  console.log(`${stamp()} ${label} attached ${attached.repo} · front ${attached.candidate} · adapters ${attached.adapters.join(', ')}`);
  client.onEvent((e: any) => {
    if (['task.started', 'task.done', 'task.failed', 'question.asked'].includes(e.type)) console.log(`${stamp()} [${label}] ${JSON.stringify(e).slice(0, 200)}`);
  });
  return { client, repo: attached.repo as string };
};

const a = await open(repoA, 'A');
const b = await open(repoB, 'B');

const turn = async (who: typeof a, label: string, input: string) => {
  console.log(`\n${stamp()} [${label}] › ${input}`);
  const r = await who.client.call('turn.run', { input });
  console.log(`${stamp()} [${label}] ${r.ok ? String((r.value as any).text).slice(0, 300) : `error: ${r.error}`}`);
};

await turn(a, 'A', '/review off');
await turn(b, 'B', '/review off');
await turn(a, 'A', 'add a HELLO.md that says what this repo is');
await turn(b, 'B', 'add a NOTES.md with one line about this repo');

const answered = new Set<string>();
const deadline = Date.now() + 600_000;
const settled = async (who: typeof a) => {
  const rows: any[] = valueOf(await who.client.call('board.list')) ?? [];
  return rows.length > 0 && rows.every((r) => ['done', 'failed', 'merged', 'blocked'].includes(r.state));
};
const answerPending = async (who: typeof a) => {
  const s: any = valueOf(await who.client.call('status'));
  for (const p of s?.pending ?? []) {
    if (answered.has(p.questionId)) continue;
    answered.add(p.questionId);
    await who.client.call('question.answer', { questionId: p.questionId, answer: p.options.join(',') === 'y,e,n' ? 'y' : 'allow' });
    console.log(`${stamp()} answered ${p.text.slice(0, 80)}`);
  }
};
while (Date.now() < deadline && !((await settled(a)) && (await settled(b)))) {
  await sleep(3000);
  for (const who of [a, b]) await answerPending(who);
}

for (const [label, who] of [['A', a], ['B', b]] as const) {
  const rows: any[] = valueOf(await who.client.call('board.list')) ?? [];
  console.log(`\n${stamp()} [${label}] ${who.repo}`);
  for (const r of rows) console.log(`  #${r.id} ${r.state} · ${r.adapter ?? '-'} · repo=${r.repo ?? '-'} · ${String(r.summary ?? '').replace(/\n/g, ' ').slice(0, 90)}`);
  const card = valueOf(await who.client.call('status'))?.card ?? '';
  console.log(`  card: ${String(card).replace(/\n/g, ' · ').slice(0, 200)}`);
  const tail: any[] = valueOf(await who.client.call('transcript.tail', { limit: 200 })) ?? [];
  const foreign = tail.filter((e) => e.repo !== undefined && e.repo !== who.repo).length;
  console.log(`  transcript: ${tail.length} events, ${foreign} from another repo`);
}

console.log(`\n${stamp()} briefy doctor`);
console.log(doctorLines(await doctor(repoA)).join('\n'));
a.client.close();
b.client.close();
