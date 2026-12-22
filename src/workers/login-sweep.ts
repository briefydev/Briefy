// **What earlier versions kept of your sign-ins, removed once** (task row 106, 2026-10-09). Until this version Briefy copied
// your CLIs' sign-ins into each agent's home — Claude Code's from the Keychain, Codex's `auth.json`, Copilot's and Cursor's
// config — and kept a `claude setup-token` you pasted for its rooms. Anthropic's terms forbid exactly that ("developers may
// not collect, store, or intermediate Claude.ai credentials or session tokens"), and none of it is read any more: each
// CLI reaches its login its own vendor's way (`vendor-home.ts`). So the first boot of this version removes every
// copy left in a home, the stored Claude token, and a Copilot token that is not a fine-grained one made for Briefy (a
// `gh` or `copilot login` token is those CLIs' own); keys you made for its agents stay. It is said once, in words.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeWhole } from '../core/paths.js';
import { attempt, tryCatch } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { COPIED_LOGINS, vendorHomes } from './vendor-home.js';

/** The mark that this home was cleared, so it is said once. */
const MARK = 'logins-cleared';
/** Where `/drive login <cli>` kept a key (`room-login.ts`). */
const DOOR = (cli: string): string => `room-login:${cli}`;
/** A Copilot token Briefy keeps: a fine-grained one, made for it (`copilot-room.ts`). */
const MADE_FOR_BRIEFY_HEAD = 'github_pat_';
/** Every name a copy was written under, whichever CLI's home it is. */
const COPIES: readonly string[] = [...new Set(Object.values(COPIED_LOGINS).flat())];
/** A home's `config.json` is Copilot's own, unless it holds a GitHub token: then it is the copy of yours (Linux keeps the
 *  token there when there is no keychain — docs.github.com, authenticate-copilot-cli). */
const COPILOT_CONFIG = 'config.json';
const GITHUB_TOKEN = /\b(?:gho|ghu|github_pat)_\w{20,}/u;

/** Each copy in one home removed; how many. */
const clearHome = (home: string): number => {
  const copies = COPIES.filter((name) => name !== COPILOT_CONFIG && existsSync(join(home, name)));
  const config = attempt(() => readFileSync(join(home, COPILOT_CONFIG), 'utf8'));
  const copilot = config.ok && GITHUB_TOKEN.test(config.value) ? [COPILOT_CONFIG] : [];
  for (const name of [...copies, ...copilot]) rmSync(join(home, name), { force: true });
  return copies.length + copilot.length;
};

/** The stored keys earlier versions kept that are no key you made: the Claude token, a Copilot token from another CLI. */
const clearDoors = (store: Pick<Store, 'doorOf' | 'forgetDoor'>): { readonly claude: boolean; readonly copilot: boolean } => {
  const claude = store.doorOf(DOOR('claude-code')) !== null && store.forgetDoor(DOOR('claude-code')).ok;
  const copilotToken = store.doorOf(DOOR('copilot')) ?? MADE_FOR_BRIEFY_HEAD;
  const copilot = !copilotToken.startsWith(MADE_FOR_BRIEFY_HEAD) && store.forgetDoor(DOOR('copilot')).ok;
  return { claude, copilot };
};

/** What was removed, in words — each part said only where something went. */
const removed = (files: number, doors: { readonly claude: boolean; readonly copilot: boolean }): readonly string[] =>
  [files === 0 ? '' : `${String(files)} ${files === 1 ? 'copy' : 'copies'} of your CLIs' sign-ins from its agents' homes`, doors.claude ? 'the Claude token you pasted for its rooms (`claude setup-token`)' : '', doors.copilot ? 'the GitHub token you gave Copilot rooms (not a fine-grained one made for Briefy)' : ''].filter((g) => g !== '');

/** **Once per home, at boot**: the copies, the stored Claude token and a Copilot token no one made for Briefy, removed —
 *  the words that say so, or null where this home was cleared before. */
export const clearOldLogins = async (o: { readonly home: string; readonly store: Pick<Store, 'doorOf' | 'forgetDoor'> }): Promise<string | null> => {
  const mark = join(o.home, MARK);
  if (existsSync(mark)) return null;
  const vendor = join(o.home, 'vendor');
  const files = (await vendorHomes(vendor)).reduce((n, name) => n + clearHome(join(vendor, name)), 0);
  const gone = removed(files, clearDoors(o.store));
  await tryCatch(() => writeWhole(mark, `${new Date().toISOString()}\n`));
  if (gone.length === 0) return null;
  return `Briefy keeps none of your CLIs' sign-ins now: removed ${gone.join(', ')} · each CLI signs in its own vendor's way — your own Claude Code login is used as it is; Codex asks once for your consent: briefy login chatgpt`;
};
