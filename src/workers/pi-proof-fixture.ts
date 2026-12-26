// How the real Pi is set up for the proof of Briefy's extension: the same for each name its package has had.
import { join } from 'node:path';
import { STAND, type ProvenCli } from './hook-proof-fixture.js';
import { OWN } from './own-fixture.js';
import { piHome, roomArgs } from './pi-room.js';

const TOOLS: Pick<ProvenCli, 'cli' | 'shell' | 'edit'> = {
  cli: 'pi',
  shell: (command) => ({ tool: 'bash', args: { command } }),
  edit: (path) => ({ tool: 'write', args: { path, content: 'made\n' } }),
};
const modelAt = (model: string): string => JSON.stringify({ providers: { [STAND]: { baseUrl: model, api: 'openai-completions', apiKey: 'none', models: [{ id: 'model' }] } } });
const ON_MODEL = { defaultProvider: STAND, defaultModel: 'model' };

export const PI: ProvenCli = {
  ...TOOLS,
  setUp: ({ root, cwd, facts, model }) => {
    const home = join(root, 'home');
    return {
      env: piHome({ home, facts, cwd, masked: null }),
      files: {
        'home/agent/models.json': modelAt(model),
        'home/agent/settings.json': JSON.stringify(ON_MODEL),
      },
      args: roomArgs({ session: STAND, resume: false, first: 'go', home }),
    };
  },
};

/** The user's own agent folder. */
export const AGENT = join('.pi', 'agent');
/** A Pi session with no sandbox on the user's own agent folder, with these settings and files of theirs beside. `kept`: the
 *  settings that are there stay. */
export const piOwn = ({ settings = {}, files = {}, session = STAND, first = 'go', exposure = 'direct', kept = false }: { readonly settings?: object; readonly files?: Readonly<Record<string, string>>; readonly session?: string; readonly first?: string; /** How the tool server's tools reach the model. */ readonly exposure?: 'direct' | 'codemode'; readonly kept?: boolean } = {}): ProvenCli => ({
  ...TOOLS,
  server: (file) => ({ tool: `mcp__${STAND}__touch`, args: { file } }),
  setUp: ({ root, server, model, ...at }) => {
    const home = join(root, 'home');
    return {
      // Offline, Pi looks for no newer release and fetches no tools.
      env: { ...piHome({ ...at, home, masked: null, own: OWN }), PI_OFFLINE: '1' },
      files: {
        [join(AGENT, 'models.json')]: modelAt(model),
        ...(kept ? {} : { [join(AGENT, 'settings.json')]: JSON.stringify({ ...ON_MODEL, ...settings }) }),
        [join(AGENT, 'mcp.json')]: JSON.stringify({ mcpServers: { [STAND]: { ...server, exposure } } }),
        ...files,
      },
      args: roomArgs({ session, resume: kept, first, home, own: OWN }),
    };
  },
});
