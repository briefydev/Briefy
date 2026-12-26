// Native login selection for the existing glass chat. Neither this wrapper nor the dispatcher handles vendor tokens.
import { ok, type Result } from '../core/result.js';
import { codexThreadProvider, type CodexOptions } from './codex-thread.js';
import { briefyCodexProfile, claudeHome, codexHome } from './login-homes.js';
import { nativeSession } from './native-session.js';
import { nativeAdmission, nativeProblem } from './native-control.js';
import type { Provider } from './types.js';
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { quoted } from '../core/shell.js';
import { splitIdentity, workerOfFront } from '../workers/adapter.js';
import { keyIn, keysOf, ollamaServing, type AuthStatus } from './auth.js';
import { ownCodexChat } from './models.js';
import { OLLAMA_WORDS, windowSaid } from './local-window.js';
import { endpointRow, endpointWindow } from './server-window.js';
import type { Config } from '../core/config.js';
import { claudeLogin } from './claude-status.js';
import { onPath, planInstallation } from './cli-bins.js';
import { movedAside, settleProfile } from './native-profile.js';

const signInFor = (profile: string) => ({ command: '/usr/bin/env', args: [`CODEX_HOME=${profile}`, 'codex', 'login', '-c', 'cli_auth_credentials_store="file"'] });
export const nativeSignIn = async (o: { readonly create?: boolean } = {}): Promise<Result<{ readonly command: string; readonly args: readonly string[] }, string>> => {
  const profile = await briefyCodexProfile(o);
  return profile.ok ? ok(signInFor(profile.value)) : profile;
};

export type NativeLoginStatus = { readonly ready: boolean; readonly profile: string; readonly detail: string; readonly signIn: ReturnType<typeof signInFor> };

/** Only fixed method labels leave here: API-mode status includes a masked key on stderr. */
const codexStatus = (bin: string, profile?: string): Promise<'chatgpt' | 'apiKey' | 'signedOut' | 'unavailable'> => new Promise((resolve) => {
  const options = profile === undefined ? {} : {
    cwd: profile, env: { HOME: profile, CODEX_HOME: profile, PATH: process.env['PATH'] ?? '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
  };
  execFile(bin, ['login', 'status', ...(profile === undefined ? [] : ['-c', 'cli_auth_credentials_store="file"'])], { ...options, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }, (error, stdout, stderr) => {
    const text = `${stdout}\n${stderr}`.trim();
    resolve(error === null && text === 'Logged in using ChatGPT' ? 'chatgpt'
      : error === null && text.startsWith('Logged in using an API key - ') ? 'apiKey'
      : text === 'Not logged in' ? 'signedOut' : 'unavailable');
  });
});

/** Vendor status only: never prepare a runtime/catalog, start an owner or create a missing profile. */
export const nativeStatus = async (): Promise<Result<NativeLoginStatus, string>> => {
  const profile = await briefyCodexProfile({ create: false });
  if (!profile.ok) return profile;
  const base = { profile: profile.value, signIn: signInFor(profile.value) };
  const present = await access(profile.value).then(() => true, () => false);
  if (!present) return ok({ ...base, ready: false, detail: 'signed out (profile does not exist; open /codex-login to prepare it)' });
  const bin = onPath('codex');
  // Before the CLI loads the profile: a forced login method in it could end the sign-in.
  const settled = bin === null ? ok(undefined) : await settleProfile(profile.value, null);
  if (!settled.ok) return settled;
  const method = bin === null ? 'unavailable' : await codexStatus(bin, profile.value);
  return ok({ ...base, ready: method === 'chatgpt', detail: method === 'chatgpt' ? 'signed in to ChatGPT' : method === 'apiKey' ? 'API key login; ChatGPT sign-in required' : method === 'signedOut' ? 'signed out' : 'status unavailable' });
};

/** `admits`: a task may start though the row is not ready, which only a note on it says (a local window too small). */
export type LoginRow = { readonly ready: boolean; readonly line: string; readonly admits?: boolean };
type RoleRoute = { readonly role: string; readonly model: string };
type Plan = { readonly held: boolean; readonly signedIn: boolean };
type HeldDoors = { readonly plan: boolean; readonly keys: ReadonlySet<string> };
const sealedKey = (auth: AuthStatus, config: Config, held: HeldDoors, vendor: 'openai' | 'anthropic'): string | null =>
  config.keys[vendor] === 'off' ? null : keyIn(auth, vendor) ?? (held.keys.has(vendor) ? 'sealed' : null);

/** Presence placeholders list routes without opening a provider or reading a sealed key. */
export const availableLogins = (auth: AuthStatus, config: Config, held: HeldDoors, signIn: AuthStatus['nativeCodex']): AuthStatus => ({
  ...auth,
  codexLogin: held.plan || (config.keys['openai'] !== 'off' && (auth.codexLogin || held.keys.has('openai'))),
  responsesKey: sealedKey(auth, config, held, 'openai'),
  messagesKey: sealedKey(auth, config, held, 'anthropic'),
  ...(signIn === undefined ? {} : { nativeCodex: signIn }),
});

const report = ({ ready, detail, repair }: { readonly ready: boolean; readonly detail: string; readonly repair: string }): LoginRow => ({ ready, line: `${detail}${ready ? '' : ` — sign in: ${repair}`}` });

/** The vendor prints status on stderr, including a masked key in API mode. Only fixed method labels leave here. */
const installedStatus = async (): Promise<LoginRow> => {
  const bin = onPath('codex');
  if (bin === null) return report({ ready: false, detail: 'installed CLI unavailable', repair: 'codex login' });
  const method = await codexStatus(bin);
  const ready = method === 'chatgpt' || method === 'apiKey';
  return report({ ready, detail: `installed CLI profile ${codexHome()} · ${ready ? `signed in using ${method === 'chatgpt' ? 'ChatGPT' : 'API key'}` : method === 'signedOut' ? 'signed out' : 'status unavailable'}`, repair: 'codex login' });
};

const privateStatus = async (): Promise<LoginRow> => {
  const state = await nativeStatus();
  if (!state.ok) return { ready: false, line: `private profile unavailable: ${state.error}` };
  const { ready, profile, detail, signIn } = state.value;
  return report({ ready, detail: `private profile ${profile} · ${detail}`, repair: [signIn.command, ...signIn.args].map(quoted).join(' ') });
};

const sessionStatus = (state: { readonly signedIn: boolean; readonly how?: string | null } | null): LoginRow =>
  report({ ready: state?.signedIn === true, detail: `CLI profile ${claudeHome()} · ${state === null ? 'status unavailable' : state.signedIn ? state.how ?? 'signed in' : 'signed out'}`, repair: 'claude auth login' });

const installedSession = async (bin: string | null = planInstallation.binary()): Promise<LoginRow> => {
  return sessionStatus(bin === null ? null : await claudeLogin(bin));
};

const storeStatus = (auth: AuthStatus, plan: Plan): LoginRow => plan.held
  ? report({ ready: plan.signedIn, detail: `sealed ChatGPT plan · ${plan.signedIn ? 'signed in' : 'signed out or lapsed'}`, repair: 'briefy login chatgpt' })
  : report({ ready: keysOf(auth).codexLogin, detail: 'OpenAI API key', repair: 'briefy login chatgpt' });

/** A local model needs no sign-in; doctor marks a window Briefy's chat does not fit (`local-window.ts`), which holds no task. */
const localLogin = async (auth: AuthStatus, model: string): Promise<LoginRow> => {
  if (!auth.ollama || model === '') return { ready: auth.ollama, line: 'local model · no vendor sign-in' };
  const window = windowSaid({ window: await ollamaServing(model), words: OLLAMA_WORDS });
  return { ready: window.fits, admits: true, line: `local model · ${window.line}` };
};

/** A server of yours signs in its own way; doctor marks a window it does not name, or one Briefy's chat does not fit,
 *  which holds no task either. */
const endpointLogin = async (auth: AuthStatus, model: string): Promise<LoginRow> => {
  const on = endpointRow(auth.endpoints, model);
  if (on === null) return { ready: false, line: 'configured endpoint · its own authentication' };
  const window = windowSaid(await endpointWindow(on.endpoint, on.model));
  return { ready: window.fits, admits: true, line: `configured endpoint · its own authentication · ${window.line}` };
};

/** One probe per distinct login, even when several roles share it. Unknown authentication fails closed.
 * Worker admission and recovery read fresh session facts from the installed binary, not boot's snapshot. */
export const roleLogins = async (rows: readonly RoleRoute[], auth: AuthStatus, plan: Plan): Promise<readonly LoginRow[]> => {
  let native: Promise<LoginRow> | undefined;
  let installed: Promise<LoginRow> | undefined;
  let session: Promise<LoginRow> | undefined;
  const keys = keysOf(auth);
  const byAdapter: Readonly<Record<string, (model: string) => LoginRow | Promise<LoginRow>>> = {
    'codex-native': () => native ??= privateStatus(),
    codex: () => storeStatus(auth, plan),
    'claude-code': () => session ??= installedSession(),
    'raw-openai': () => report({ ready: keys.responsesKey !== null, detail: 'OpenAI API key', repair: '/key openai' }),
    'raw-anthropic': () => report({ ready: keys.messagesKey !== null, detail: 'Claude API key', repair: '/key claude' }),
    'claude-code-key': () => report({ ready: keys.messagesKey !== null, detail: 'Claude API key', repair: '/key claude' }),
    'raw-ollama': (model) => localLogin(auth, model),
  };
  const loginFor = async (model: string): Promise<LoginRow> => {
    if (ownCodexChat(model)) return installed ??= installedStatus();
    if (model === 'claude-binary:cli') return session ??= installedSession();
    const { adapter, model: named } = splitIdentity(workerOfFront(model) ?? model);
    const check = byAdapter[adapter];
    if (check !== undefined) return check(named);
    if (model.startsWith('openai-compat:')) return endpointLogin(auth, model);
    return { ready: false, line: model === '' || model === 'none:no-model' ? 'no route available' : 'installed CLI owns its sign-in · status unknown' };
  };
  return Promise.all(rows.map(async (row) => {
    const state = await loginFor(row.model);
    return { ...state, line: `${row.role}: ${row.model || 'none'} — ${state.line}` };
  }));
};

const connect = async () => {
  const session = await nativeSession();
  if (!session.ok) { nativeProblem(session.error); return session; }
  return ok(session.value.server);
};

export const nativeChat = (options: CodexOptions): Provider => {
  // Each once in a chat, however often its thread opens again, and with a turn: a thread can open before one.
  const rows = new Set<string>(), told = new Set<string>();
  const provider = codexThreadProvider({ ...options, native: { connect, before: nativeAdmission, said: (found) => { found.forEach((row) => rows.add(row)); } } });
  return { ...provider, async *stream(request, signal) {
    for await (const event of provider.stream(request, signal)) {
      const fresh = [...movedAside(), ...rows].filter((row) => !told.has(row));
      fresh.forEach((row) => told.add(row));
      yield* fresh.map((text) => ({ type: 'unmodeled', kind: 'setup', text }) as const);
      if (event.type === 'error') nativeProblem(event.message);
      yield event;
    }
  } };
};
