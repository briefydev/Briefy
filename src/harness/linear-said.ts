// `/linear` (plan step 2c): the Linear door, connected, bound to this repo's team, read back, and taken down. The key
// is asked on a card that echoes dots, checked against Linear before it is kept, and kept sealed; a model never sees
// it. The team is this folder's alone — a repo takes the issues of the one team it was bound to.
import { readConfig, writeConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import type { SecretStore } from '../memory/store-secrets.js';
import type { Asker } from './ask.js';
import { LINEAR_DOOR } from './linear.js';
import { whoIs, type Dial } from '../clients/linear.js';

const USAGE = '/linear connect · /linear team <KEY> · /linear off · /linear forget';
const ASK_KEY = 'Paste your Linear API key\nFrom Linear → Settings → Security & access → Personal API keys';

/** `config`: the file the team is kept in — Briefy's own unless a test names another. */
export type LinearSaidDeps = { readonly store: Pick<SecretStore, 'doorOf' | 'keepDoor' | 'forgetDoor'>; readonly ask: Asker['ask']; readonly folder: string; readonly dial?: Dial; readonly config?: string };

/** The team this folder takes issues from, or null. */
export const linearTeamOf = async (folder: string, config = paths.config): Promise<string | null> => (await readConfig(config)).linearTeams[folder] ?? null;

const teamsLine = (teams: readonly { readonly key: string; readonly name: string }[]): string => teams.map((t) => `${t.key} (${t.name})`).join(' · ');

const connect = async (d: LinearSaidDeps): Promise<string> => {
  const key = (await d.ask(ASK_KEY, [], { kind: 'question', secret: true })).trim();
  if (key === '') return 'linear: nothing kept — no key';
  const who = await whoIs({ key, dial: d.dial ?? fetch });
  if (!who.ok) return `linear: not kept — ${who.error}`;
  const kept = d.store.keepDoor(LINEAR_DOOR, key, Date.now());
  if (!kept.ok) return `linear: ${kept.error.message}`;
  return `linear: connected as ${who.value.viewer.name}, the key sealed on this machine — /linear team <KEY> picks the team whose issues labelled briefy become work here: ${teamsLine(who.value.teams.nodes)}`;
};

const bind = async (d: LinearSaidDeps, wanted: string): Promise<string> => {
  const key = d.store.doorOf(LINEAR_DOOR);
  if (key === null) return 'linear: not connected — /linear connect first';
  const who = await whoIs({ key, dial: d.dial ?? fetch });
  if (!who.ok) return `linear: ${who.error}`;
  const team = who.value.teams.nodes.find((t) => t.key.toUpperCase() === wanted.toUpperCase());
  if (team === undefined) return `linear: no team ${wanted} — ${teamsLine(who.value.teams.nodes)}`;
  const file = d.config ?? paths.config;
  const saved = await writeConfig(file, { linearTeams: { ...(await readConfig(file)).linearTeams, [d.folder]: team.key } });
  return saved.ok ? `linear: issues labelled briefy in ${team.key} (${team.name}) become work here — looked for every 2 minutes, each answered on the issue; its PR says Fixes <id>, which Linear's GitHub link closes at the merge` : `linear: ${saved.error}`;
};

const unbind = async (d: LinearSaidDeps): Promise<string> => {
  const file = d.config ?? paths.config;
  const now = (await readConfig(file)).linearTeams;
  const had = now[d.folder];
  const saved = await writeConfig(file, { linearTeams: Object.fromEntries(Object.entries(now).filter(([folder]) => folder !== d.folder)) });
  if (!saved.ok) return `linear: ${saved.error}`;
  return had === undefined ? 'linear: this repo takes no issues from Linear' : `linear: this repo takes no more issues from ${had} — the key stays for your other repos; /linear forget drops it`;
};

const forget = (d: LinearSaidDeps): string => {
  const gone = d.store.forgetDoor(LINEAR_DOOR);
  if (!gone.ok) return `linear: ${gone.error.message}`;
  return gone.value ? 'linear: the key is forgotten — no repo asks Linear anything now' : 'linear: no key was kept';
};

const state = async (d: LinearSaidDeps): Promise<string> => {
  if (d.store.doorOf(LINEAR_DOOR) === null) return `linear: not connected — ${USAGE}`;
  const team = await linearTeamOf(d.folder, d.config);
  return team === null ? 'linear: connected; this repo takes no issues — /linear team <KEY> binds one' : `linear: connected; issues labelled briefy in ${team} become work here`;
};

export const linearSaid = (rest: readonly string[], d: LinearSaidDeps): Promise<string> => {
  const [first = '', second = ''] = rest;
  if (first === '') return state(d);
  if (first === 'connect') return connect(d);
  if (first === 'team' && second !== '') return bind(d, second);
  if (first === 'off') return unbind(d);
  if (first === 'forget') return Promise.resolve(forget(d));
  return Promise.resolve(`linear: ${USAGE}`);
};
