// Briefy's hook in the real Goose, in a plugin of a session's own home.
import { join } from 'node:path';
import { GOOSE_DIALECT, gooseHome } from './goose-room.js';
import { provesHook, STAND, type ProvenCli } from './hook-proof-fixture.js';

/** CI reads this line and installs each as `goose-<version>`, from the archives named in `.github/clis`. */
const RELEASES = { cli: 'goose', pkg: 'aaif-goose/goose', versions: ['1.55.0', '1.64.0'] } as const;

const GOOSE: ProvenCli = {
  cli: RELEASES.cli,
  dialect: GOOSE_DIALECT,
  typed: true,
  shell: (command) => ({ tool: 'shell', args: { command } }),
  edit: (path) => ({ tool: 'write', args: { path, content: 'made\n' } }),
  server: (file) => ({ tool: `${STAND}__touch`, args: { file } }),
  subagent: (instructions) => ({ tool: 'delegate', args: { instructions } }),
  answersWith: ['recipe__final_output', 'final_output'],
  setUp: ({ root, facts, model, server }) => ({
    env: { ...gooseHome({ home: join(root, 'home'), facts, masked: null }), OPENAI_BASE_URL: model, OPENAI_API_KEY: 'none' },
    files: {
      // The user's own choices, in Goose's config: JSON is YAML too.
      'home/goose/config/config.yaml': JSON.stringify({
        GOOSE_TELEMETRY_ENABLED: false,
        extensions: { [STAND]: { enabled: true, type: 'stdio', name: STAND, description: 'makes files', cmd: server.command, args: server.args } },
      }),
    },
    // A session of Briefy's names Anthropic as the provider; the stand-in model speaks as OpenAI's.
    args: ['session', '--provider', 'openai', '--model', 'model', '--name', STAND],
  }),
};

provesHook('Briefy’s hook in a Goose session, loaded from a plugin of its home', GOOSE, RELEASES.versions);
