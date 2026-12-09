// Explicitly owner-run fixture validation. This is the only program that reads the downloaded gold patch.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { historyTasks } from '../src/evals/e162/history.js';
import { outsideRoot, type OutsideGrade } from '../src/evals/e162/outside-data.js';
import { gradeOutside } from '../src/evals/e162/outside-grade.js';

const rows: { id: string; base: OutsideGrade; gold: OutsideGrade }[] = [];
for (const task of (await historyTasks('src/evals/sets/e162o-vue.jsonl')).values()) {
  if (task.benchmark === undefined) throw new Error('proof needs an explicitly pinned benchmark');
  const target = { id: task.id, benchmark: task.benchmark };
  const gold = z.object({ patch: z.string() }).parse(JSON.parse(readFileSync(join(outsideRoot(), 'data', 'records', `${task.id}.json`), 'utf8')));
  const row = { id: task.id, base: await gradeOutside(target, ''), gold: await gradeOutside(target, gold.patch) };
  rows.push(row);
  writeFileSync(join(outsideRoot(), 'proof', 'results.json'), JSON.stringify(rows, null, 2));
  process.stdout.write(`${row.id}: base=${row.base.status}, gold=${row.gold.status}\n`);
}
process.exitCode = rows.every((r) => r.base.status === 'failed' && Object.values(r.base.failToPass).every((s) => s === 'failed') && r.gold.status === 'passed') ? 0 : 1;
