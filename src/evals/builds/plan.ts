// What the workflow runs before and after the real builds: `plan <compare> <macs>` writes its matrix, `report <folder>`
// prints what the builds left. Neither starts anything of Briefy, so neither needs a Briefy home.
import { appendFile, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planFor } from './cases.js';
import { outcomeSchema, reportOf } from './table.js';

const ARGS_AT = 2;

const plan = async (planned: Parameters<typeof planFor>[1]): Promise<void> => {
  const lines = (['linux', 'macos'] as const).map((on) => `${on}=${JSON.stringify(planFor(on, planned))}\n`).join('');
  await appendFile(process.env['GITHUB_OUTPUT'] ?? '/dev/stdout', lines);
};
const report = async (dir: string): Promise<void> => {
  const files = (await readdir(dir)).filter((name) => name.endsWith('.json')).sort();
  process.stdout.write(reportOf(await Promise.all(files.map(async (name) => outcomeSchema.parse(JSON.parse(await readFile(join(dir, name), 'utf8')))))));
};

const [what, first = '', macs = ''] = process.argv.slice(ARGS_AT);
if (what === 'plan') await plan({ compare: first === 'true', macs: macs === 'true' });
else if (what === 'report') await report(first);
else throw new Error(`plan or report, not ${what ?? 'nothing'}`);
