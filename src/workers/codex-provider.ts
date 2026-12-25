// The model provider a Codex session runs on: the one the user's own config names, in a session with no sandbox and with no key
// of its own given to Briefy; else Briefy's login. Only the user's own file counts, as for Codex, which takes none from a
// project's config.
import { join } from 'node:path';
import { codexHome } from '../providers/login-homes.js';
import type { RoomSpawn } from './adapter.js';
import { CONFIG, configNow, tableOf } from './codex-own.js';
import { fieldOf } from './tool-calls.js';

/** Codex's own name for OpenAI, which a config cannot give to another provider. */
const OPENAI = 'openai';
type Theirs = { readonly id: string; /** It takes Codex's own OpenAI sign-in, which no session has. */ readonly signsIn: boolean };
const theirsNow = (): Theirs | null => {
  const config = configNow(join(codexHome(), CONFIG)), id = fieldOf(config, 'model_provider');
  if (id === null || id === '' || id === OPENAI) return null;
  return { id, signsIn: tableOf(tableOf(config['model_providers'])[id])['requires_openai_auth'] === true };
};

/** Whether the user's config names a provider that a session can run on with no login of Briefy's. */
export const theirsPays = (): boolean => theirsNow()?.signsIn === false;

type Start = Pick<RoomSpawn, 'token'> & { readonly own?: RoomSpawn['own'] | undefined };
/** The name of the user's provider where the session runs on it, or null. */
export const onTheirs = ({ token, own }: Start): string | null => {
  const theirs = own === undefined || token !== null ? null : theirsNow();
  return theirs === null || theirs.signsIn ? null : theirs.id;
};
/** What the row says of the provider the user's config names. */
export const providerSaid = ({ token, own }: Start): readonly string[] => {
  const theirs = theirsNow();
  if (theirs === null) return [];
  const named = `the provider \`${theirs.id}\` in your Codex config`;
  if (token !== null) return [`runs on the key you gave Briefy for Codex, not on ${named}`];
  if (theirs.signsIn) return [`runs on Briefy’s login: ${named} takes Codex’s own OpenAI sign-in, which this tab does not have`];
  return [own === undefined ? `runs on Briefy’s login: ${named} is used in a tab with no sandbox` : `runs on ${named}`];
};
