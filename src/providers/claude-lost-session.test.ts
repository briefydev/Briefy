// What the CLI shipped in the installed Agent SDK writes when it is told to take up a conversation it does not have, and
// what it writes for another failed start, so the two are told apart by data alone (`claude-start.ts`). It fails when an
// update changes either.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';

const shipped = (): string => join(dirname(createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`)), 'claude');

type Ran = { readonly asked: string; readonly status: number | null; readonly results: readonly unknown[]; readonly requests: number };
const LIMIT_MS = 60_000;

const counting = async (): Promise<{ readonly url: string; readonly count: () => number; readonly server: Server }> => {
  let count = 0;
  const server = createServer((req, res) => { count += 1; req.resume(); res.writeHead(500).end(); });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, count: () => count, server };
};

/** One start of the CLI in a home of its own, on a made-up key and the test's server, as the chat starts it. */
const started = async (o: { readonly brokenConfig?: true } = {}): Promise<Ran> => {
  const home = await tempDir(), config = join(home, 'config'), work = join(home, 'work');
  await mkdir(config, { recursive: true });
  await mkdir(work, { recursive: true });
  if (o.brokenConfig === true) await writeFile(join(config, '.claude.json'), '{');
  const api = await counting();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'] ?? '', HOME: home, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: 'sk-ant-made-up-for-a-test', ANTHROPIC_BASE_URL: api.url,
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const asked = randomUUID(), args = ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--resume', asked];
  const child = spawn(shipped(), args, { cwd: work, env, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
  child.stdin.end(`${JSON.stringify({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', hooks: {} } })}\n`);
  const late = setTimeout(() => { child.kill('SIGKILL'); }, LIMIT_MS);
  const status = await new Promise<number | null>((done) => { child.on('close', (code) => { done(code); }); });
  clearTimeout(late);
  api.server.close();
  const results = out.split('\n').flatMap((line) => {
    try { const frame: unknown = JSON.parse(line); return typeof frame === 'object' && frame !== null && (frame as { type?: unknown }).type === 'result' ? [frame] : []; } catch { return []; }
  });
  return { asked, status, results, requests: api.count() };
};

describe('a start of the shipped CLI on a conversation it does not have', () => {
  onHost('ends with 1 before any model request, on one failed result that names the conversation and no reason, as another failure names its own', async () => {
    const lost = await started(), broken = await started({ brokenConfig: true });
    expect(lost).toMatchObject({ status: 1, requests: 0, results: [{ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: lost.asked }] });
    expect(lost.results[0]).not.toHaveProperty('startup_failure_reason');
    expect(broken).toMatchObject({ status: 1, requests: 0, results: [{ is_error: true, startup_failure_reason: 'config_file_invalid' }] });
  });
});
