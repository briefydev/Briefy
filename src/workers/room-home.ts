// What every room-only CLI's door does to its room's private home (rooms P3, task row 19): the folder its hooks write
// into, its instructions carried over, and its hook files written whole. Each CLI's own module decides the names; the
// home is the one the pool seeded with your login (`vendor-home.ts`), and a bare spawn gets an empty one.
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { isObject } from '../core/schema.js';
import { attempt } from '../core/result.js';
import { paths } from '../core/paths.js';
import { roomHookCommand, type Hook, type HookAnswer, type HookDialect } from './hooks.js';
import { FACTS_DIR, ROOM_BROWSER_NOTE } from './browser-asks.js';
import type { HeldHook, SpawnOptions, TurnEnd } from './adapter.js';
import { carriedRules, NO_FOLLOW, regularText } from './rules-files.js';
import { putAway, realFolders } from './jail-paths.js';

export { foldersDown, putAway, realFolders } from './jail-paths.js';

/** The room's home and the folder its hooks write into, made — each a folder of its own (`foldersMade`). */
export const roomHome = (o: Pick<SpawnOptions, 'vendorHome' | 'workerId'>): { readonly home: string; readonly facts: string } => {
  const home = o.vendorHome ?? join(paths.home, 'vendor', o.workerId);
  const facts = join(home, FACTS_DIR);
  foldersMade(facts);
  return { home, facts };
};

/** The vendor root `path` lies in, including the root itself, or null. */
const vendorOf = (path: string): string | null => {
  const vendor = join(paths.home, 'vendor');
  const [id = ''] = relative(vendor, path).split(sep);
  return id === '..' || isAbsolute(id) ? null : vendor;
};

/** `dir` made — in a room's home, every folder from the vendor root down to it a folder of its own (`realFolders`): the room's
 *  agent writes its home, and a link it left there took the daemon's next write wherever it pointed (task row 121). */
export const foldersMade = (dir: string): void => {
  const vendor = vendorOf(dir);
  if (vendor === null) mkdirSync(dir, { recursive: true });
  else realFolders(vendor, dir);
};

/** A file's text, or null where it is missing or blank. */
export const textIn = (file: string): string | null => {
  const read = attempt(() => readFileSync(file, 'utf8'));
  return read.ok && read.value.trim() !== '' ? read.value : null;
};

/** Text as a JSON object, or an empty one where there is none or it does not parse. */
const objectOf = (text: string | null): Readonly<Record<string, unknown>> => {
  const parsed = text === null ? null : attempt((): unknown => JSON.parse(text));
  return parsed?.ok === true && isObject(parsed.value) ? parsed.value : {};
};

/** A JSON file as an object, or an empty one where it is missing or does not parse. */
export const objectIn = (file: string): Readonly<Record<string, unknown>> => objectOf(textIn(file));

/** A JSON file the room's CLI keeps in the room's own home, as an object: a regular file alone — a link left in its
 *  place is never followed, which read whatever file the agent named into the room (task row 121). */
export const keptIn = (file: string): Readonly<Record<string, unknown>> => objectOf(regularText(file));

/** A config the room's CLI kept, but `say`: what that CLI reads as your say over its agent and its hooks, which a room's
 *  last session never carries into its next (task rows 119 and 121). */
export const withoutSay = (kept: Readonly<Record<string, unknown>>, say: ReadonlySet<string>): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(kept).filter(([key]) => !say.has(key)));

/** A JSON config the room's CLI writes itself in its home, kept but `say` (`withoutSay`) — where it has one; a link left
 *  in its place is put away. */
export const keepWithoutSay = (file: string, say: ReadonlySet<string>): void => {
  putAway(file, { file: true });
  const text = regularText(file);
  if (text !== null) writeMade(file, JSON.stringify(withoutSay(objectOf(text), say)));
};

/** Briefy's own file, written whole with its folders made (`foldersMade`) — never through a link: one left in its place
 *  is put away, and the file is opened never following one (`O_NOFOLLOW`, as a rules file is). Through a link an agent
 *  left in its room's home, the daemon wrote over the file it named, outside the jail (task row 121, 2026-10-10). */
export const writeMade = (file: string, text: string): void => {
  foldersMade(dirname(file));
  putAway(file, { file: true });
  const fd = openSync(file, NO_FOLLOW);
  try {
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
};

/** What a switch carried into a room's home for the session it begins there (task row 122): where the chat and the work
 *  stand — said to the CLI in the room's word at every opening of that session, and set aside with the home at the next
 *  switch (`harness/room-homes.ts homeAside`). */
const CARRIED = 'briefy-carried.md';
export const carriedInto = (home: string, text: string): void => {
  writeMade(join(home, CARRIED), text);
};

/** The room's word on the repo's files its CLI reads as your say (task row 124): which are read-only in the room, and what
 *  was set back before this start — written by the pool at every start (`pool-room.ts heldOf`). */
export const GUARD_NOTE = 'briefy-guarded.md';

/** **The room's own word to its CLI**: Briefy's browser, the repo's say it keeps read-only, then what a switch carried into
 *  its home, where one did — read by the CLI as instructions, never drawn in its chat. Each file is read as the room's own
 *  alone: through a link the agent left in its place, the text of any file it named went into the room (task row 121). */
export const roomWord = (home: string): string => {
  const said = [GUARD_NOTE, CARRIED].map((name) => regularText(join(home, name))).filter((text) => text !== null && text.trim() !== '');
  return [ROOM_BROWSER_NOTE, ...said].join('\n\n');
};

/** Your own instructions, then the repo's own at the worktree's root — the first of `names` that holds its text — with
 *  Briefy's rules once, then the room's own word (`roomWord`) — rewritten at every opening. A room whose CLI is told the
 *  folder is untrusted reads the repo's through here; it carried the first name there, which under Briefy's names was
 *  Briefy's compiled copy over the repo's own (row 52). */
export const writeInstructionsTo = (file: string, own: string, o: { readonly cwd: string; readonly names: readonly string[]; readonly home: string }): void => {
  writeMade(file, [textIn(own), ...carriedRules(o.cwd, o.names), roomWord(o.home)].filter((text) => text !== null).join('\n\n'));
};

/** Git's own settings where git keeps them under XDG (`~/.config/git`), carried into the room's XDG folder: the room's
 *  is its own — OpenCode makes its global folder there, since the jail hides `~/.config/opencode` and a `mkdir` of it
 *  quit the CLI at start (2026-09-30) — and your name, email and ignores must not go missing from the room's git. */
const carryGit = (xdg: string): void => {
  for (const name of ['config', 'ignore', 'attributes']) {
    const text = textIn(join(homedir(), '.config', 'git', name));
    if (text !== null) writeMade(join(xdg, 'git', name), text);
  }
};

/** The room's own XDG folders — config (`xdg`), data, cache and state under its home — for a CLI that keeps its config,
 *  its sessions and its login copy where XDG says, the jail hiding yours; git's own settings carried into its config. */
export const xdgRoom = (home: string): Readonly<Record<string, string>> => {
  carryGit(join(home, 'xdg'));
  return { XDG_CONFIG_HOME: join(home, 'xdg'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'), XDG_STATE_HOME: join(home, 'state') };
};

/** The room's word on Briefy's browser in an `AGENTS.md` one folder above the worktree, for a CLI with no instruction
 *  file of yours to carry it: Cursor reads one in every folder from the worktree up (2026.09.28, proven with a turn on
 *  2026-10-01). Written only where that folder is Briefy's own, under its worktrees — never a repo of yours. */
export const writeAboveWorktree = (cwd: string): void => {
  const above = dirname(cwd);
  const within = relative(paths.worktrees, above);
  if (within !== '' && !within.startsWith('..')) writeMade(join(above, 'AGENTS.md'), ROOM_BROWSER_NOTE);
};

/** A room's one hook file as its door holds it (`RoomDoor.held`, task row 119) — and the folder it lies in Briefy's, where
 *  the CLI reads every file of that folder (`owned`). */
export const heldFile = (file: (home: string) => string, o: { readonly owned?: true } = {}) => (home: string): readonly HeldHook[] => [{ file: file(home), ...(o.owned === true ? { owns: dirname(file(home)) } : {}) }];

/** A CLI's events, each the room's own name for it: `vendor` → the room's event its hook reports as. */
export type EventMap = Readonly<Record<string, Hook['hook_event_name']>>;

/** The turn ends a CLI's hooks tell a room, read off the events they are installed for (task row 87). */
const ENDS: readonly (readonly [Hook['hook_event_name'], TurnEnd])[] = [['Stop', 'done'], ['StopFailure', 'failed']];
export const endsOf = (events: EventMap): readonly TurnEnd[] => {
  const told = new Set(Object.values(events));
  return ENDS.filter(([event]) => told.has(event)).map(([, end]) => end);
};

/** The events of a CLI that names them as the first CLI does, each its own name. */
export const sameNames = (names: readonly Hook['hook_event_name'][]): EventMap => Object.fromEntries(names.map((name) => [name, name]));

/** One command per event, in a CLI's own nesting: `nest` wraps the command the room's hook runs for that event. */
export const hooksFor = <T>(facts: string, events: EventMap, nest: (command: string, vendor: string) => T): Readonly<Record<string, T>> =>
  Object.fromEntries(Object.entries(events).map(([vendor, room]) => [vendor, nest(roomHookCommand(facts, room), vendor)]));

/** A payload with the room's event named in it, over whatever the CLI said. */
export const asRoom = (event: string, raw: unknown, fields: Readonly<Record<string, unknown>> = {}): unknown => (isObject(raw) ? { ...raw, ...fields, hook_event_name: event } : raw);

/** A field of a payload as text, '' where it is not text. */
export const textField = (raw: unknown, key: string): string => {
  const value = isObject(raw) ? raw[key] : undefined;
  return typeof value === 'string' ? value : '';
};

/** A never-rule's reason, as every CLI's answer carries it. */
export const reasonOf = (a: HookAnswer): string => a.permissionDecisionReason ?? '';

/** The dialect of a CLI whose hook payload carries the first CLI's field names and whose answer is a top-level
 *  `decision` (Crush): a refusal is `deny`; anything else says no decision, never an `allow`, which some of
 *  them read as your approval. */
export const DECISION_DIALECT: HookDialect = {
  read: (event, raw) => asRoom(event, raw),
  answer: (a) => JSON.stringify(a.permissionDecision === 'deny' ? { decision: 'deny', reason: reasonOf(a) } : { reason: reasonOf(a) }),
};
