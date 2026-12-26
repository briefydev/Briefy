// Briefy's hook in a chat with the user's own Cursor. Cursor takes a hook from the user's `~/.cursor/hooks.json` alone, for
// every Cursor on the machine: so the entry is there only while such a chat is open, and acts only in a process that Briefy
// started, which has a script of the chat's own in its variable.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { heldConfig, writeConfig } from '../core/config.js';
import { log } from '../core/log.js';
import { attempt, err, type Result } from '../core/result.js';
import { paths } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { entryCut, entryPut, type ListPath } from '../core/json-place.js';
import type { Ask, First } from '../providers/acp-first.js';
import type { OwnCall } from '../providers/types.js';
import { CURSOR_DIALECT } from './cursor-room.js';
import { LONGEST_S } from './hooks.js';
import { lend, type Lent, type LentEntry } from './lent-entry.js';
import { hooksFor, writeMade } from './room-home.js';
import { fieldOf, searchCalls } from './tool-calls.js';

/** Names the chat's script. */
const HOOK = 'BRIEFY_CURSOR_HOOK';
const IN: ListPath = ['hooks', 'preToolUse'];
/** One command for `sh`, whatever shell Cursor hands it to. Elsewhere it reads what it is given and answers nothing, which
 *  leaves the call to Cursor. */
const COMMAND = `/bin/sh -c 'if [ -r "$${HOOK}" ]; then exec /bin/sh "$${HOOK}"; fi; exec cat >/dev/null'`;
const ENTRY = JSON.stringify({ command: COMMAND, timeout: LONGEST_S });
/** Known by the variable, so one that another version of Briefy left is taken out too. */
const ours = (item: unknown): boolean => z.object({ command: z.string().includes(HOOK) }).safeParse(item).success;
/** A file of Briefy's making, with the newline where an empty one was there. Its spaces tell it from one of the user's
 *  that holds a version alone, which stays. */
const MADE = entryPut('{  "version":1  }', IN, { entry: ENTRY, ours }) ?? '';
/** Cursor reads no hook from a file without a version. */
const isRead = (text: string): boolean => {
  const file = attempt((): unknown => JSON.parse(text));
  return file.ok && isObject(file.value) && typeof file.value['version'] === 'number';
};
export const CURSOR_HOOK: Omit<LentEntry, 'file'> = {
  cli: 'cursor',
  put: (text) => {
    if (text === null) return MADE;
    if (text === '') return `${MADE}\n`;
    return isRead(text) ? entryPut(text, IN, { entry: ENTRY, ours }) ?? undefined : undefined;
  },
  cut: (text) => {
    if (text === MADE) return null;
    return text === `${MADE}\n` ? '' : entryCut(text, IN, ours) ?? undefined;
  },
};
/** Asked for as it is used: a test's home is its own. */
export const cursorHook = (): LentEntry => ({ ...CURSOR_HOOK, file: join(homedir(), '.cursor', 'hooks.json') });

const YES = 'add it', NO = 'leave my Cursor as it is';
const ASKS = 'May Briefy keep one entry in ~/.cursor/hooks.json while a Cursor chat is open here? With it Briefy can ask you before a command publishes, a secret is read or your files are deleted. It is taken out as the chat closes, or some minutes after you leave Briefy and nothing runs here any more. In a Cursor outside Briefy it does nothing, though it may start there too, and your sign-ins, settings and own hooks stay as they are. Asked once.';
const answer = async (): Promise<string | undefined> => (await heldConfig(paths.config)).hookIn['cursor'];
/** The user's answer, kept for this machine. Asked only of someone who typed here; until then it is a no for one session. */
const settles = async (ask: Ask | null): Promise<boolean> => {
  if (await answer() !== undefined) return true;
  const said = await ask?.(ASKS, [YES, NO]);
  if (said?.ok !== true || (said.value !== YES && said.value !== NO)) return false;
  const saved = await writeConfig(paths.config, (now) => ({ hookIn: { ...now.hookIn, cursor: said.value === YES ? 'yes' : 'no' } }));
  if (!saved.ok) log(`the answer on Briefy’s hook in Cursor was not saved: ${saved.error}`);
  return saved.ok;
};
const enters = async (): Promise<Result<Lent, string>> => {
  const kept = await answer();
  if (kept === undefined) return err('Briefy has no saved answer from you yet on whether it may add its hook to your Cursor');
  if (kept !== 'yes') return err('You chose to leave your Cursor’s settings as they are (the hookIn setting in Briefy’s config.json)');
  const entry = cursorHook(), lent = await lend(entry);
  return lent.ok ? lent : err(`Briefy could not add its hook to ${entry.file} (${lent.error})`);
};

const FILES: ReadonlyMap<string, (path: string) => OwnCall> = new Map<string, (path: string) => OwnCall>([
  ['Read', (path) => ({ kind: 'read', path })], ['Write', (path) => ({ kind: 'edit', path })], ['Delete', (path) => ({ kind: 'edit', path, does: 'delete' })],
]);
/** Cursor's calls, by the names its hooks have for them. */
const callsIn = (tool: string, input: unknown): readonly OwnCall[] => {
  if (tool === 'Grep') return searchCalls(input, { path: 'file_path', files: 'glob' });
  const command = tool === 'Shell' ? fieldOf(input, 'command') : null, from = fieldOf(input, 'cwd'), path = fieldOf(input, 'file_path'), file = FILES.get(tool);
  if (command !== null) return [{ kind: 'shell', command, asYou: true, ...(from === null || from === '' ? {} : { from }) }];
  return file === undefined || path === null ? [] : [file(path)];
};

const scriptIn = (home: string): string => join(home, 'cursor-hook');
export const CURSOR_FIRST: First = {
  name: 'Cursor',
  args: (home, facts) => {
    const { preToolUse = '' } = hooksFor(facts, { preToolUse: 'PreToolUse' }, (command) => command, { reads: {}, longestS: LONGEST_S });
    writeMade(scriptIn(home), `${preToolUse}\n`);
    return [];
  },
  env: (home) => ({ [HOOK]: scriptIn(home) }),
  settles, enters, cards: true, dialect: CURSOR_DIALECT, reads: { callsIn }, closed: () => false, allowing: [],
};
