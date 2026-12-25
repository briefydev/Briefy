// How the real Pi is set up for the proof of Briefy's extension: the same for each name its package has had.
import { join } from 'node:path';
import { STAND, type ProvenCli } from './hook-proof-fixture.js';
import { piHome, roomArgs } from './pi-room.js';

export const PI: ProvenCli = {
  cli: 'pi',
  shell: (command) => ({ tool: 'bash', args: { command } }),
  edit: (path) => ({ tool: 'write', args: { path, content: 'made\n' } }),
  setUp: ({ root, cwd, facts, model }) => {
    const home = join(root, 'home');
    return {
      env: piHome({ home, facts, cwd, masked: null }),
      files: {
        'home/agent/models.json': JSON.stringify({ providers: { [STAND]: { baseUrl: model, api: 'openai-completions', apiKey: 'none', models: [{ id: 'model' }] } } }),
        'home/agent/settings.json': JSON.stringify({ defaultProvider: STAND, defaultModel: 'model' }),
      },
      args: roomArgs({ session: STAND, resume: false, first: 'go', home }),
    };
  },
};
