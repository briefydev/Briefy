// Briefy's hook in the real Copilot, given as a plugin folder on its command line.
import { join } from 'node:path';
import { describe } from 'vitest';
import { COPILOT_DIALECT } from './copilot-room.js';
import { hearsEachCall, PROOF_MS, STAND, type ProvenCli } from './hook-proof-fixture.js';
import { onHost } from './jail-fixture.js';

/** CI reads this line and installs each as `copilot-<version>`: the oldest one that Briefy opens, and a later one. */
const RELEASES = { cli: 'copilot', pkg: '@github/copilot', versions: ['1.0.89', '1.0.129'] } as const;

const COPILOT: ProvenCli = {
  cli: RELEASES.cli,
  dialect: COPILOT_DIALECT,
  shell: (command) => ({ tool: 'bash', args: { command, description: 'make a file', mode: 'sync' } }),
  edit: (path) => ({ tool: 'create', args: { path, file_text: 'made\n' } }),
  server: (file) => ({ tool: `${STAND}-touch`, args: { file } }),
  subagent: (prompt) => ({ tool: 'task', args: { agent_type: 'general-purpose', name: 'maker', description: 'make files', prompt, mode: 'sync' } }),
  setUp: ({ root, cwd, hooks, model, server }) => ({
    files: {
      // The user trusts the checkout, and has the server.
      '.copilot/config.json': JSON.stringify({ trustedFolders: [cwd], banner: 'never' }),
      '.copilot/mcp-config.json': JSON.stringify({ mcpServers: { [STAND]: { type: 'local', ...server, tools: ['*'] } } }),
      'plugin/plugin.json': JSON.stringify({ name: 'briefy-session', version: '1.0.0', description: 'Briefy’s hook' }),
      'plugin/hooks.json': JSON.stringify({ version: 1, hooks }),
    },
    args: [`--plugin-dir=${join(root, 'plugin')}`, '--allow-all-tools', '--no-auto-update', '--interactive=go'],
    env: { COPILOT_HOME: join(root, '.copilot'), COPILOT_AUTO_UPDATE: 'false', COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_TYPE: 'openai', COPILOT_PROVIDER_BASE_URL: model, COPILOT_MODEL: 'model' },
  }),
};

describe('Briefy’s hook in a Copilot session, loaded from a folder on its command line', () => {
  for (const version of RELEASES.versions) onHost(`hears a shell command, an edit, a tool server’s call and a subagent’s before each runs, and its refusal stops each (${version})`, { timeout: PROOF_MS }, (ctx) => hearsEachCall(ctx, version, COPILOT));
});
