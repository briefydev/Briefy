// The picker's training data from the plans `/learn decisions on` kept: train.jsonl and valid.jsonl for MLX's LoRA.
//   bun scripts/picker-data.mts <out dir>
//   then: mlx_lm.lora --model <a small instruct model> --train --mask-prompt --data <out dir>
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { examplesOf, splitOf } from '../src/browser/picker-data.js';
import { paths } from '../src/core/paths.js';

const out = process.argv[2] ?? 'picker-data';
const file = join(paths.home, 'learn', 'decisions.jsonl');
const lines = [...(await readFile(`${file}.1`, 'utf8').catch(() => '')).split('\n'), ...(await readFile(file, 'utf8').catch(() => '')).split('\n')].filter((l) => l.trim() !== '');
const { train, valid } = splitOf(examplesOf(lines));
await mkdir(out, { recursive: true });
await writeFile(join(out, 'train.jsonl'), train.map((e) => JSON.stringify(e)).join('\n') + '\n');
await writeFile(join(out, 'valid.jsonl'), valid.map((e) => JSON.stringify(e)).join('\n') + '\n');
console.log(`${String(lines.length)} plans → ${String(train.length)} training and ${String(valid.length)} validation examples in ${out}`);
