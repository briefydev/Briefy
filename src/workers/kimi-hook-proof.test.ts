// Briefy's hook in the real Kimi Code, in a plugin of a session's own home.
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { describe } from 'vitest';
import { hearsEachCall, PROOF_MS, STAND, type ProvenCli } from './hook-proof-fixture.js';
import { onHost } from './jail-fixture.js';
import { kimiHome } from './kimi-room.js';

/** CI reads this line and installs each as `kimi-<version>`: the oldest one that Briefy opens, and a later one. */
const RELEASES = { cli: 'kimi', pkg: '@moonshot-ai/kimi-code', versions: ['2.1.1', '2.11.0'] } as const;

/** Where Kimi keeps that the user trusts a folder: by its name and the start of its path's hash. */
const trustOf = (cwd: string): string => `home/kimi/workspace-trust/wd_${basename(cwd)}_${createHash('sha256').update(cwd).digest('hex').slice(0, 12)}`;

const KIMI: ProvenCli = {
  cli: RELEASES.cli,
  typed: true,
  shell: (command) => ({ tool: 'Bash', args: { command, description: 'make a file' } }),
  edit: (path) => ({ tool: 'Write', args: { path, content: 'made\n' } }),
  server: (file) => ({ tool: `mcp__${STAND}__touch`, args: { file } }),
  subagent: (prompt) => ({ tool: 'Agent', args: { prompt, description: 'make files' } }),
  setUp: ({ root, cwd, facts, model, server }) => ({
    env: {
      ...kimiHome({ home: join(root, 'home'), facts, cwd, masked: null }),
      KIMI_MODEL_NAME: 'model', KIMI_MODEL_API_KEY: 'none', KIMI_MODEL_PROVIDER_TYPE: 'openai', KIMI_MODEL_BASE_URL: model, KIMI_MODEL_CAPABILITIES: 'tool_use',
    },
    files: {
      [trustOf(cwd)]: JSON.stringify({ root: cwd, trustedAt: 1 }),
      'home/kimi/mcp.json': JSON.stringify({ mcpServers: { [STAND]: server } }),
    },
    args: ['--auto'],
  }),
};

describe('Briefy’s hook in a Kimi session, loaded from a plugin of its home', () => {
  for (const version of RELEASES.versions) onHost(`hears a shell command, an edit, a tool server’s call and a subagent’s before each runs, and its refusal stops each (${version})`, { timeout: PROOF_MS }, (ctx) => hearsEachCall(ctx, version, KIMI));
});
