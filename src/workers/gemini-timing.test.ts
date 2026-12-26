// The same run of Gemini many times on a busy machine: when its hook started, what it printed and how it ended.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { z } from 'zod';
import { tryCatch } from '../core/result.js';
import { keptHooks, tempDir } from './fixture.js';
import { installedGemini, modelRunning } from './gemini-fixture.js';
import { GEMINI_DIALECT, geminiHome } from './gemini-room.js';
import { answersOf, HELD } from './hooks.js';
import { onHost } from './jail-fixture.js';
import { roomHome } from './room-home.js';
import { execOff } from './spawn-off.js';

const RUN_MS = 1_500_000;
/** Gemini is ended before the test is, so that a failure says how far it came. */
const GEMINI_MS = 120_000;
const RUNS = 54, AT_ONCE = 6;
const written = z.object({ hooks: z.record(z.string(), z.unknown()) });

const once = async (file: string, n: number): Promise<{ readonly ran: boolean; readonly said: string }> => {
  const root = realpathSync(await tempDir()), home = join(root, `home-${String(n)}`), plain = join(root, 'plain'), cwd = join(root, 'checkout'), log = join(root, 'spawned.log'), shell = join(root, 'shell.log');
  for (const dir of [home, join(plain, '.gemini'), cwd]) mkdirSync(dir, { recursive: true });
  const model = await modelRunning('touch ran'), { facts } = roomHome({ vendorHome: home, workerId: '' });
  try {
    const env = geminiHome({ home, facts, cwd, token: null, masked: { url: `http://127.0.0.1:${String(model.port)}`, placeholder: `AIza${'x'.repeat(35)}`, forget: () => undefined } });
    keptHooks(facts, () => null, 'deny', GEMINI_DIALECT).watch.close();
    const at = readdirSync(home, { recursive: true, encoding: 'utf8' }).find((name) => name.endsWith('hooks.json')) ?? '';
    const held = join(answersOf(facts), HELD);
    // The hook says at its end how it ended and how many bytes stood ready to be printed.
    const hooks = JSON.stringify(JSON.parse(readFileSync(join(home, at), 'utf8'))).replaceAll('"command":"', `"command":"trap 'echo end $? looks $n ready $(wc -c < ${held}) $(date +%s%N) >> ${shell}' EXIT; `);
    writeFileSync(join(plain, '.gemini', 'settings.json'), JSON.stringify({ ...written.parse(JSON.parse(hooks)), security: { auth: { selectedType: 'gemini-api-key' } }, privacy: { usageStatisticsEnabled: false }, general: { enableAutoUpdate: false } }));
    const started = Date.now();
    const ended = await tryCatch(() => execOff(file, ['--approval-mode', 'yolo', '--prompt', 'go'], { cwd, env: { PATH: process.env['PATH'], HOME: plain, ...env, GEMINI_CLI_HOME: plain, GEMINI_CLI_TRUST_WORKSPACE: 'true', NODE_OPTIONS: `--require ${join(process.cwd(), 'scripts/spawned.cjs')}`, SPAWNED_LOG: log }, timeout: GEMINI_MS }));
    const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : 'none\n');
    const ran = existsSync(join(cwd, 'ran'));
    return { ran, said: `case ${String(n)} ran=${String(ran)} ms=${String(Date.now() - started)} from=${String(started)} ok=${String(ended.ok)} held=${String(statSync(held).size)}\n${read(log)}${read(shell)}${ran && ended.ok ? ended.value.stderr.slice(-1500) : ''}` };
  } finally { model.close(); }
};

for (const version of ['0.61.0', '0.74.1']) onHost(`many runs (${version})`, { timeout: RUN_MS }, async (ctx) => {
  const file = installedGemini(ctx, version), found: boolean[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < RUNS) {
      const r = await once(file, next++);
      found.push(r.ran);
      console.log(r.said);
    }
  }));
  console.log(`${version}: ${String(found.filter(Boolean).length)} of ${String(found.length)}`);
  expect(found).toHaveLength(RUNS);
});
