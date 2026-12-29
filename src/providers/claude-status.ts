// **Claude Code's own word on its login** (task row 106, 2026-10-09). Briefy asks the CLI, never the store: Anthropic's
// terms say "developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a
// Claude account must complete through Anthropic's own flow" (code.claude.com/docs/en/legal-and-compliance). Briefy had
// read the whole Keychain item to learn one expiry time (`auth.ts`, until this row).
//
// `claude auth status --json` (2.1.295, measured here): ~0.13 s; `loggedIn`, `authMethod` (`claude.ai`, `none`, …),
// `apiProvider`, and on a plan `subscriptionType` (`max`, …) beside the account's email and organisation, of which
// only a digest is kept, in memory (`claudeAccount`). Signed out it still prints the JSON, and exits 1.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { attempt } from '../core/result.js';
import type { Env } from './login-homes.js';

/** What the CLI says of its login: signed in or not, and how — `claude.ai · max`, `console`, … — for a person to read. */
export type ClaudeLogin = { readonly signedIn: boolean; readonly how: string | null; /** The plan it is on — `max`, `pro`, … — or null (task row 125). */ readonly plan: string | null };

const said = z.object({ loggedIn: z.boolean(), authMethod: z.string().nullish(), subscriptionType: z.string().nullish() });

/** Long enough for a cold start of the binary; the answer comes in ~0.13 s warm, 0.4 s cold (measured), and a fresh
 *  copy's first start took 3.5 s at load 32 (10-15). */
const STATUS_MS = 10_000;

const statusWord = (value: string | null | undefined): string | null => {
  const word = value?.trim() ?? '';
  return word === '' || word === 'none' ? null : word;
};

/** Its JSON read for the two facts, or null where it said something else. */
export const readClaudeLogin = (stdout: string): ClaudeLogin | null => {
  const json = attempt((): unknown => JSON.parse(stdout));
  const parsed = json.ok ? said.safeParse(json.value) : null;
  if (parsed?.success !== true) return null;
  const { loggedIn, authMethod, subscriptionType } = parsed.data;
  const method = statusWord(authMethod);
  // Preserve a reported "none" plan; only the display treats it as absent.
  const reportedPlan = subscriptionType?.trim() ?? '';
  const plan = loggedIn && reportedPlan !== '' ? reportedPlan : null;
  const how = [method, statusWord(plan)].filter((w) => w !== null).join(' · ');
  return { signedIn: loggedIn, how: loggedIn && how !== '' ? how : null, plan };
};

const whose = z.object({ loggedIn: z.literal(true), authMethod: z.string(), email: z.string().nullish(), orgId: z.string().nullish() });
/** What tells one sign-in from another, as a digest that names nobody, or null where the CLI does not say whose it is. */
export const readClaudeAccount = (stdout: string): string | null => {
  const json = attempt((): unknown => JSON.parse(stdout));
  const parsed = json.ok ? whose.safeParse(json.value) : null;
  if (parsed?.success !== true) return null;
  const { authMethod, email, orgId } = parsed.data;
  return (email ?? '') === '' && (orgId ?? '') === '' ? null : createHash('sha256').update(JSON.stringify([authMethod, email, orgId])).digest('hex');
};
/** Whose sign-in `bin` runs on now, by its own answer. Never written down or logged. */
export const claudeAccount = (bin: string, env: Env): Promise<string | null> =>
  new Promise((resolve) => {
    const started = attempt(() => execFile(bin, ['auth', 'status', '--json'], { timeout: STATUS_MS, env }, (error, stdout) => { resolve(error === null ? readClaudeAccount(stdout) : null); }));
    if (!started.ok) resolve(null);
  });

/** One ask: its answer, or null where it gave none. Its stdout is read whatever it exits with. */
const askOnce = (bin: string, env: Env): Promise<ClaudeLogin | null> =>
  new Promise((resolve) => {
    const started = attempt(() => execFile(bin, ['auth', 'status', '--json'], { timeout: STATUS_MS, env }, (error, stdout) => {
      const login = readClaudeLogin(typeof stdout === 'string' ? stdout : '');
      // Exit 1 is the CLI's explicit signed-out answer, not permission to trust a failed or killed process.
      resolve(error === null || (error.code === 1 && !error.killed && !error.signal && login?.signedIn === false) ? login : null);
    }));
    if (!started.ok) resolve(null);
  });

/** `bin auth status --json` in `env` (the CLI's whole environment): its answer, or null where it gave none — no binary,
 *  a timeout, an older CLI with no such command. A word other than signed in is asked once more before it is believed:
 *  on 10-15, at load ~40, a boot's ask (a fresh copy's first start) gave none on a signed-in machine and the boot had no
 *  worker, and Claude Code itself says signed out when its Keychain read passes 10 s (measured with a slowed `security`).
 *  The second start is warm; a machine really signed out pays one more ask. */
export const claudeLogin = async (bin: string, env: Env = process.env): Promise<ClaudeLogin | null> => {
  const first = await askOnce(bin, env);
  return first?.signedIn === true ? first : await askOnce(bin, env);
};

/** Public status only: null means unknown, never signed out. Each CLI keeps its own credentials. */
export type CliLogin = { readonly signedIn: boolean | null; readonly billing: 'plan' | 'api' | null; readonly plan: string | null };
const UNKNOWN_LOGIN: CliLogin = { signedIn: null, billing: null, plan: null };
const SIGNED_OUT: CliLogin = { signedIn: false, billing: null, plan: null };
const cursorStatus = z.object({ authenticated: z.boolean() });

const claudeFacts = (login: ClaudeLogin | null): CliLogin => {
  if (login === null) return UNKNOWN_LOGIN;
  if (!login.signedIn) return SIGNED_OUT;
  const method = login.how?.split(' · ')[0];
  const billing = method === 'claude.ai' ? 'plan' : method === 'api_key' || method === 'console' ? 'api' : null;
  return { signedIn: true, billing, plan: login.plan };
};

/** Read documented status facts, dropping account identifiers, extra fields and API key previews. */
export const readCliLogin = (cli: string, output: string): CliLogin => {
  if (cli === 'claude-code') return claudeFacts(readClaudeLogin(output));
  if (cli === 'codex') {
    const text = output.trim();
    if (text === 'Not logged in') return SIGNED_OUT;
    if (text === 'Logged in using ChatGPT') return { signedIn: true, billing: 'plan', plan: 'ChatGPT' };
    if (/^Logged in using an API key(?: - [^\r\n]*)?$/u.test(text)) return { signedIn: true, billing: 'api', plan: null };
  }
  if (cli === 'cursor') {
    const json = attempt((): unknown => JSON.parse(output));
    const parsed = json.ok ? cursorStatus.safeParse(json.value) : null;
    // Being authenticated alone does not establish how the account pays.
    if (parsed?.success === true) return { ...UNKNOWN_LOGIN, signedIn: parsed.data.authenticated };
  }
  return UNKNOWN_LOGIN;
};

/** Ask only the selected binary, off the daemon loop; unsupported identifiers never start a process. */
export const cliLogin = async (cli: string, bin: string, env: Env = process.env): Promise<CliLogin> => {
  if (cli === 'claude-code') return claudeFacts(await claudeLogin(bin, env));
  const args = cli === 'codex' ? ['login', 'status'] : cli === 'cursor' ? ['status', '--format', 'json'] : null;
  if (args === null) return UNKNOWN_LOGIN;
  return new Promise((resolve) => {
    const started = attempt(() => execFile(bin, args, { env, timeout: STATUS_MS, maxBuffer: 16_384 }, (error, stdout, stderr) => {
      const login = readCliLogin(cli, [stdout, stderr].filter((text) => text !== '').join('\n'));
      resolve(error === null || (error.code === 1 && !error.killed && !error.signal && login.signedIn === false) ? login : UNKNOWN_LOGIN);
    }));
    if (!started.ok) resolve(UNKNOWN_LOGIN);
  });
};
