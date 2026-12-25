// Briefy's hook in the real Crush, in the config of a session's own home.
import { join } from 'node:path';
import { describe } from 'vitest';
import { crushHome, roomArgs } from './crush-room.js';
import { hearsEachCall, PROOF_MS, STAND, type ProvenCli } from './hook-proof-fixture.js';
import { onHost } from './jail-fixture.js';
import { DECISION_DIALECT } from './room-home.js';

/** CI reads this line and installs each as `crush-<version>`. */
const RELEASES = { cli: 'crush', pkg: '@charmland/crush', versions: ['1.1.0', '1.2.1'] } as const;

const MODEL = { provider: STAND, model: 'model' };

const CRUSH: ProvenCli = {
  cli: RELEASES.cli,
  dialect: DECISION_DIALECT,
  typed: true,
  shell: (command) => ({ tool: 'bash', args: { command, description: 'make a file' } }),
  edit: (path) => ({ tool: 'write', args: { file_path: path, content: 'made\n' } }),
  server: (file) => ({ tool: `mcp__${STAND}__touch`, args: { file } }),
  subagent: (prompt) => ({ tool: 'agent_dispatch', args: { prompt, label: 'maker' } }),
  setUp: ({ root, cwd, facts, model, server }) => {
    const home = join(root, 'home');
    return {
      env: { ...crushHome({ home, facts, cwd, masked: null }), CRUSH_DISABLE_DEFAULT_PROVIDERS: '1' },
      files: {
        // The user's own choices, where Crush keeps them, and a project it has opened before.
        'home/data/crush/crush.json': JSON.stringify({
          providers: { [STAND]: { type: 'openai-compat', base_url: model, api_key: 'none', models: [{ id: MODEL.model, name: MODEL.model, context_window: 200_000, default_max_tokens: 4096 }] } },
          models: { large: MODEL, small: MODEL },
          mcp: { [STAND]: { type: 'stdio', ...server } },
        }),
        'home/data/project/init': '',
      },
      args: [...roomArgs({ resume: false, home }), '--yolo'],
    };
  },
};

describe('Briefy’s hook in a Crush session, loaded from the config of its home', () => {
  for (const version of RELEASES.versions) onHost(`hears a shell command, an edit, a tool server’s call and a subagent’s before each runs, and its refusal stops each (${version})`, { timeout: PROOF_MS }, (ctx) => hearsEachCall(ctx, version, CRUSH));
});
