// What a chat thread's own tool bridge (`briefy mcp`) holds at rest, one and then two of them beside one daemon, on the
// built program. Linux only: memory is read from `/proc`.
//
//   bun scripts/bridge-weighed.mts <the built program>
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const root = mkdtempSync(join(tmpdir(), 'briefy-bridge-')), cwd = join(root, 'work');
for (const [name, dir] of [['HOME', 'home'], ['BRIEFY_HOME', 'briefy']] as const) { process.env[name] = join(root, dir); mkdirSync(join(root, dir)); }
mkdirSync(cwd);
const { toolOwner } = await import('../src/providers/tool-owner.js');
const [, , program = ''] = process.argv;
const REST_MS = 5000, KB_PER_MB = 1024;

/** `plain`: as any client's CLI starts it, which starts the daemon; `turn`: as a chat thread's CLI does, beside it. */
const bridge = async (as: 'plain' | 'turn') => {
  const owner = as === 'plain' ? null : await toolOwner('codex', cwd);
  await owner?.give('');
  const began = performance.now();
  const child = spawn(program, ['mcp'], { cwd, env: { ...process.env, ...(owner === null ? {} : { BRIEFY_TOOL_OWNER_FILE: owner.file, BRIEFY_OWN_TOOLS: '1' }) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const answered = new Promise<string>((resolve) => { child.stdout.once('data', (d: Buffer) => { resolve(String(d)); }); child.once('exit', (code) => { resolve(`ended with ${String(code)}`); }); });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'weighed', version: '1' } } })}\n`);
  const said = await answered, ms = Math.round(performance.now() - began);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  console.log(`${as} answered in ${String(ms)} ms: ${said.slice(0, 160)}`);
  return child;
};
const field = (text: string, name: string): string => {
  const line = text.split('\n').find((l) => l.startsWith(`${name}:`)) ?? '';
  return (Number(line.split(' ').findLast((w) => Number(w) > 0) ?? 0) / KB_PER_MB).toFixed(1);
};
const weigh = (pid: number | undefined): string => {
  const rollup = readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8');
  return `RSS ${field(rollup, 'Rss')} MB · PSS ${field(rollup, 'Pss')} MB · private ${field(rollup, 'Private_Dirty')} MB`;
};
const all: { readonly as: string; readonly child: Awaited<ReturnType<typeof bridge>> }[] = [];
for (const as of ['plain', 'plain', 'turn', 'turn'] as const) {
  all.push({ as, child: await bridge(as) });
  await sleep(REST_MS);
  console.log(`${String(all.length)} started: ${all.map((b) => `${b.as} ${b.child.exitCode === null ? weigh(b.child.pid) : 'ended'}`).join(' | ')}`);
}
for (const { child } of all) child.kill();
process.exit(0);
