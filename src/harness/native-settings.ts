// Explicit product preferences only. The user runs the vendor's one sign-in; no account settings or credentials change.
import type { Config } from '../core/config.js';
import { err, mapOk, ok, orError, type Result } from '../core/result.js';
import { quoted } from '../core/shell.js';
import { nativeSignIn } from '../providers/native-chat.js';

type Deps = { readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void> };
const MAX_PERCENT = 100;
const route = (id: string, o: { readonly enabled: boolean }): string => o.enabled ? id.replace(/^codex-thread(?=:|$)/u, 'codex-native-thread').replace(/^codex(?=:|$)/u, 'codex-native') : id.replace(/^codex-native-thread(?=:|$)/u, 'codex-thread').replace(/^codex-native(?=:|$)/u, 'codex');
const routes = (c: Config, o: { readonly enabled: boolean }): Partial<Config> => ({
  front: c.front === null ? null : route(c.front, o), pin: route(c.pin, o),
  pins: Object.fromEntries(Object.entries(c.pins).map(([repo, id]) => [repo, route(id, o)])),
  roles: Object.fromEntries(Object.entries(c.roles).map(([repo, roles]) => [repo, Object.fromEntries(Object.entries(roles).map(([role, id]) => [role, route(id, o)]))])),
});

const loginCommand = async (o: { readonly create?: boolean } = {}): Promise<Result<string, string>> => mapOk(await nativeSignIn(o), ({ command, args }) => [command, ...args].map(quoted).join(' '));
export const nativeLoginCommand = async (): Promise<string> => orError(await loginCommand({ create: false }));

const status = async (current: Config['nativeCodex']): Promise<string> => `Own Codex login: ${current.enabled ? 'enabled' : 'off'} · optional weekly stop ${current.stopAt === null ? 'off' : `${String(current.stopAt)}%`}\nSign in once for Briefy; your own Codex login stays separate.\n${await nativeLoginCommand()}\n/codex-login native | sharing · /codex-login stop off|<percent> · /codex-login keep-going`;

const chooseLogin = async (d: Deps, word: string): Promise<Result<string, string>> => {
  const enabled = word === 'native';
  const command = enabled ? await loginCommand() : ok('');
  if (!command.ok) return command;
  const config = d.config();
  await d.save({ ...routes(config, { enabled }), nativeCodex: { ...config.nativeCodex, enabled } });
  const signIn = enabled ? `Sign in once for Briefy; your own Codex login stays separate.\n${command.value}` : 'No native profile was signed out or deleted.';
  return ok(`Codex workers and chat will use ${enabled ? 'Briefy’s own native login' : 'the sharing login'} after Briefy restarts. Rooms keep their current login. ${signIn}\nRestart Briefy to apply the login choice.`);
};

const chooseStop = async (d: Deps, amount: string): Promise<Result<string, string>> => {
  const stopAt = amount === 'off' ? null : Number(amount);
  if (stopAt !== null && (!Number.isInteger(stopAt) || stopAt < 1 || stopAt > MAX_PERCENT)) return err('Use /codex-login stop off or a whole account-week percentage from 1 to 100.');
  await d.save({ nativeCodex: { ...d.config().nativeCodex, stopAt } });
  return ok(stopAt === null ? 'The optional Codex weekly stop is off. Briefy keeps showing its recorded weekly use.' : `Briefy will stop new native Codex turns at ${String(stopAt)}% of the account week. Running turns finish; Settings can change or switch this off.`);
};

export const nativeSettings = async (d: Deps, words: readonly string[]): Promise<Result<string, string>> => {
  const [word = '', amount = ''] = words;
  if (word === '') return ok(await status(d.config().nativeCodex));
  if (word === 'native' || word === 'sharing') return chooseLogin(d, word);
  if (word === 'stop') return chooseStop(d, amount);
  if (word !== 'keep-going') return err('Use /codex-login native, sharing, stop off|<percent>, or keep-going.');
  await d.save({ nativeCodex: { ...d.config().nativeCodex, noticeChoice: 'keep-going' } });
  return ok('The weekly heads-up choice is “Keep going”. Your optional stop setting is unchanged.');
};
