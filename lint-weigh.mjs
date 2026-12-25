// Throwaway: peak memory, time and the files of a lint in parts.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { createHash } from 'node:crypto';
const [parts, heap] = process.argv.slice(2).map(Number);
const all = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter((f) => /\.(?:[cm]?js|[cm]?ts|tsx)$/u.test(f)).sort();
const size = Math.ceil(all.length / parts), linted = new Set();
let red = 0; const began = Date.now();
for (let i = 0; i < parts; i += 1) {
  const what = parts === 1 ? ['.'] : ['--no-warn-ignored', ...all.slice(i * size, (i + 1) * size)], t = Date.now();
  const r = spawnSync('/usr/bin/time', ['-v', 'node', `--max-old-space-size=${heap}`, 'node_modules/eslint/bin/eslint.js', '-f', 'json', '-o', `out-${i}.json`, ...what], { encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, TIMING: '12' } });
  const kb = Number(/Maximum resident set size \(kbytes\): (\d+)/u.exec(r.stderr)?.[1]);
  let results = []; try { results = JSON.parse(readFileSync(`out-${i}.json`, 'utf8')); } catch { /* died */ }
  for (const f of results) linted.add(relative(process.cwd(), f.filePath));
  const messages = results.flatMap((f) => f.messages.map((m) => `${relative(process.cwd(), f.filePath)}:${m.line} ${m.ruleId} ${m.message.slice(0, 140)}`));
  console.log(`WEIGH part ${i + 1}/${parts} · exit ${r.status} · peak ${Math.round(kb / 1024)} MB · ${Math.round((Date.now() - t) / 1000)} s · ${results.length} files · ${messages.length} messages`);
  console.log(messages.slice(0, 15).join('\n')); console.log(r.stdout.slice(0, 1600));
  if (r.status !== 0) { red = 1; console.log(r.stderr.slice(0, 700)); }
}
const names = [...linted].sort();
console.log(`WEIGH all · ${Math.round((Date.now() - began) / 1000)} s · ${names.length} files · ${createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 12)} · listed by git ${all.length}, not linted ${all.filter((f) => !linted.has(f)).join(' ').slice(0, 400)} · linted, not listed ${names.filter((f) => !all.includes(f)).join(' ').slice(0, 400)}`);
process.exitCode = red;
