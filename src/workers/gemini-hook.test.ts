// A call that Briefy refuses, or does not answer, as the real Gemini CLI takes the hook Briefy writes for it.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect } from 'vitest';
import { z } from 'zod';
import { tryCatch } from '../core/result.js';
import { keptHooks, tempDir } from './fixture.js';
import { installedGemini, modelRunning } from './gemini-fixture.js';
import { GEMINI_DIALECT, geminiHome } from './gemini-room.js';
import { answersOf, HELD } from './hooks.js';
import { onHost } from './jail-fixture.js';
import { roomHome } from './room-home.js';
import { execOff } from './spawn-off.js';

const RUN_MS = 90_000;
/** Gemini is ended before the test is, so that a failure says how far it came. */
const GEMINI_MS = 75_000;
/** Loaded into Gemini ahead of its own code: writes down when the hook of a call starts, what it prints and how it ends. */
const NOTES = `const children = require('node:child_process'), { appendFileSync } = require('node:fs'), { spawn } = children;
const note = (text) => appendFileSync(process.env.HOOK_NOTES, new Date().toISOString() + ' ' + text + '\\n');
children.spawn = (file, args, options) => {
  const child = spawn(file, args, options);
  if (!String(args?.at?.(-1)).includes('/PreToolUse.')) return child;
  const said = { out: '', err: '' };
  note('started');
  child.stdout?.on('data', (d) => { said.out += d; });
  child.stderr?.on('data', (d) => { said.err += d; });
  child.on('error', (e) => note('failed: ' + e.message));
  child.on('close', (code, signal) => note('ended with ' + (signal ?? code) + ', having printed ' + JSON.stringify(said)));
  return child;
};
require('node:module').syncBuiltinESMExports();
`;
const written = z.object({ hooks: z.record(z.string(), z.unknown()) });

// Nobody answers a hook here, so a case is mostly its hooks' own waits, one after another: the cases wait side by side.
describe.concurrent('a call in a Gemini tab', () => {
  for (const version of ['0.61.0', '0.74.1']) for (const [how, spoil] of [['Briefy does not answer', () => undefined], ['no refusal is written for its hook', (facts: string) => { rmSync(join(answersOf(facts), HELD)); }]] as const) onHost(`is not run where ${how} (${version})`, { timeout: RUN_MS }, async (ctx) => {
    const file = installedGemini(ctx, version), root = realpathSync(await tempDir()), home = join(root, basename(root)), plain = join(root, 'plain'), cwd = join(root, 'checkout');
    // A session's answers lie in a folder named by its home (`hooks.ts answersOf`), so each case's home has a name of its own.
    for (const dir of [home, join(plain, '.gemini'), cwd]) mkdirSync(dir, { recursive: true });
    const model = await modelRunning('touch ran'), { facts } = roomHome({ vendorHome: home, workerId: '' });
    try {
      const env = geminiHome({ home, facts, cwd, token: null, masked: { url: `http://127.0.0.1:${String(model.port)}`, placeholder: `AIza${'x'.repeat(35)}`, forget: () => undefined } });
      // Its refusal is written, and nobody watches for its requests.
      keptHooks(facts, () => null, 'deny', GEMINI_DIALECT).watch.close();
      spoil(facts);
      // The hooks as they are written, in settings of the user's own: Gemini loads those in every folder.
      const at = readdirSync(home, { recursive: true, encoding: 'utf8' }).find((name) => name.endsWith('hooks.json')) ?? '';
      const { hooks } = written.parse(JSON.parse(readFileSync(join(home, at), 'utf8')));
      writeFileSync(join(plain, '.gemini', 'settings.json'), JSON.stringify({ hooks, security: { auth: { selectedType: 'gemini-api-key' } }, privacy: { usageStatisticsEnabled: false }, general: { enableAutoUpdate: false } }));
      const loaded = join(root, 'notes.cjs'), notes = join(root, 'notes');
      writeFileSync(loaded, NOTES);
      writeFileSync(notes, '');
      // With no terminal Gemini runs only in a trusted folder.
      const ended = await tryCatch(() => execOff(file, ['--approval-mode', 'yolo', '--prompt', 'go'], { cwd, env: { PATH: process.env['PATH'], HOME: plain, ...env, GEMINI_CLI_HOME: plain, GEMINI_CLI_TRUST_WORKSPACE: 'true', NODE_OPTIONS: `--require ${loaded}`, HOOK_NOTES: notes }, timeout: GEMINI_MS }));
      const why = `${String(model.sent.length)} requests reached the model; the call's hook: ${readFileSync(notes, 'utf8') || 'not started'}; ${ended.ok ? `it said ${ended.value.stdout}${ended.value.stderr}` : `${ended.error.message} ${JSON.stringify(ended.error)}`}`;
      expect(existsSync(join(cwd, 'ran')), why).toBe(false);
      expect(model.sent.some((body) => body.includes('briefy held this call back')), why).toBe(true);
      expect(ended.ok, why).toBe(true);
    } finally { model.close(); }
  });
});
