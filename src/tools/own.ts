// **The model's own tools, as the dial reads them** (task row 99). Where the chat's model runs inside its maker's own
// harness, that harness reads, edits and runs commands itself: Briefy runs none of those calls. It decides whether each
// may run, on the same dial and with the same cards as its own tools (`harness/dispatch.ts askingPermits`), so each
// kind of call is a tool here that nobody invokes: the permission it needs, what its card says, the program it runs.
import { homedir, tmpdir } from 'node:os';
import { lstat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { err, tryCatch, type Result } from '../core/result.js';
import { paths } from '../core/paths.js';
import { NOT_DIALLED_HERE, ownDial, type Profile } from '../core/profile.js';
import { notFromAPhone } from '../core/relay.js';
import { riskOf } from '../core/secrets.js';
import type { FileDoing, HarnessAsk, Launch, OwnCall } from '../providers/types.js';
import { agentShared, loginNamed } from '../workers/agent-homes.js';
import { chatReads, keptSecret, liesIn, ownHome, secretToRead } from '../workers/jail.js';
import { ownSecret } from '../workers/own-secret.js';
import { describePermission } from '../workers/describe.js';
import { plainAsYou } from '../workers/plain-card.js';
import { matchedOnDisk, onDiskSoFar } from '../workers/jail-paths.js';
import { projectAt } from './call-place.js';
import { heldPlaces } from './held-places.js';
import { inOwnSearch } from './hidden-project.js';
import { calledAs, defineTool, inWords, type Permission, type Tool, type ToolContext } from './types.js';
import type { UndoableEdit } from '../harness/dispatch.js';
import { inForce } from '../harness/shadow.js';

/** Why a call may not run before any dial is read: a phone's turn runs no program on this machine, and a tool Briefy does
 *  not know runs on a line the person typed, or in their own session, whose follow-on turns are told only of work that
 *  began with them (`theirs`). It may act outside this chat or later on, and on any other turn the words that led to it
 *  can be a worker's or a page's. */
export const ownRefusal = (call: OwnCall, o: { readonly remote: boolean; readonly theirs: boolean }): string | null => {
  if (call.kind === 'other' && call.unknown === true && !o.theirs) return `${call.name} runs only on a line the user typed at their own machine, and this turn is none. Say what you would use it for: they can ask you for it there.`;
  if (!o.remote) return null;
  if (call.kind === 'shell') return notFromAPhone('a shell command');
  // A helper agent runs on past the phone's turn, with a shell of its own.
  return call.kind === 'other' && call.name === 'agent' ? notFromAPhone('a helper agent') : null;
};

const never = (): Promise<Result<never, string>> => Promise.resolve(err('the model’s own harness runs this call, never Briefy'));
const onPath = z.object({ path: z.string() });
/** A change carries the call itself where its harness gave it (`OwnCall.change`): its card shows the lines. `does`: what
 *  the call does to the file, in the card's words, where it deletes or moves it. */
const onEdit = onPath.extend({ change: z.unknown().optional(), does: z.string().optional() });
const doing = (i: z.infer<typeof onEdit>): string => i.does ?? `change ${i.path}`;

/** **A place in the folder that runs as the person** (`held-places.ts`): the CLI's settings and servers, git's config,
 *  its includes and its hooks, in the folder or its repo's root. The sandbox keeps a line from them, so a file tool's
 *  write there is a card on every dial, as one to git's own files is, in any spelling the disk opens it by
 *  (`matchedOnDisk`). Where git cannot read the repo, nothing in the folder is said free. */
const heldEdit = async (cwd: string, path: string): Promise<boolean> => {
  const [held, at] = await Promise.all([heldPlaces(cwd), matchedOnDisk(resolve(cwd, path))]);
  return held.ok ? (await Promise.all(held.value.map(matchedOnDisk))).some((place) => within(place, at)) : inFolder(cwd, path);
};
/** An edit's permission in its folder: a write, but a place `heldEdit` names is outward. */
export const editPermission = async (path: string, place?: Pick<ToolContext, 'cwd'>): Promise<Permission> =>
  (place !== undefined && (await heldEdit(place.cwd, path)) ? 'outward' : 'write');

/** A change to a file in this folder: git takes it back, and `^Z` too (`harness/own-door.ts`), so the dial decides
 *  it as an edit `^Z` undoes: no card at auto-edits and above, a card at manual, refused at plan (`dispatch.ts`). */
const asEdit = defineTool({ name: 'edit', description: 'a change to a file in this folder', schema: onEdit, permission: 'write', cost: 'io', asked: (i) => `${doing(i)}?`, shown: (i) => i.change, handler: never,
  permissionOf: (i, place) => editPermission(i.path, place) });
const edit: UndoableEdit = { ...asEdit, undoable: () => true };
/** A change in this folder that is no project's to make unasked (`freeEdit`): a write as before, a card below full-auto. */
const editAsked: Tool = asEdit;

/** A change outside the folder, or to git's own files: nothing here takes it back, so overwriting a file there is a card
 *  on every dial. **A new file in the home is a write**: it loses nothing, so the dial decides it — never one in git's
 *  store, Briefy's home, a dot or Library folder of the home, or a secret (`guarded`). */
const editOutside = defineTool({ name: 'edit', description: 'a change outside this folder', schema: onEdit, permission: 'outward', cost: 'io', asked: (i) => `${doing(i)}, outside this folder?`, shown: (i) => i.change, handler: never,
  permissionOf: async (i, place) => ((await guarded(i.path)) || (await tryCatch(() => lstat(i.path))).ok || (place !== undefined && (await heldEdit(place.cwd, i.path))) ? 'outward' : 'write') });

/** A read, silent as `read_file` is. */
const read = defineTool({ name: 'read_file', description: 'a read', schema: onPath, permission: 'read', cost: 'io', handler: never });

/** A read of a login or a key (`jail.ts secretToRead`, but for an agent CLI's skills, commands and the like:
 *  `agentShared`): what is read goes to the model's vendor, so it
 *  is a card on every dial. No worker may read these at all. */
const readSecret = defineTool({ name: 'read_file', description: 'a read of a secret', schema: onPath.extend({ why: z.string() }), permission: 'outward', cost: 'io', asked: (i) => `read ${i.path}? It ${i.why}.`, handler: never });

/** How much of another tool's input its card shows. */
const SHOWN_CHARS = 160;
/** Those characters, and how many more there are: a card never hides that it was cut. */
const given = (input: unknown): string => {
  const words = inWords(input ?? {}), more = words.length - SHOWN_CHARS;
  return more > 0 ? `${words.slice(0, SHOWN_CHARS)}… (${String(more)} more characters)` : words;
};

/** How a server's tool is named: its server's name and its own, so one name is one tool. */
const SERVER_TOOL = 'mcp__';

/** Any other tool: one of the harness's own that asks, or a tool of a server the user added for themselves. It acts
 *  where nothing here can see, so it is a card with its name and what it was given — once, where it is a server's: "always" holds for
 *  that tool here, as the model's own CLI offers (2026-12-15: a card on every call, full-auto's too). */
const other = defineTool({
  name: 'other',
  description: 'another tool of the model’s own',
  schema: z.object({ name: z.string(), input: z.unknown() }),
  permission: 'outward',
  cost: 'io',
  asked: (i) => `use ${i.name} — ${given(i.input)}?`,
  always: (i) => (i.name.startsWith(SERVER_TOOL) ? i.name : null),
  handler: never,
});
/** …a server's, whose "always" says that it holds whatever the tool is given; */
const serverTool: Tool = { ...other, alwaysSaid: 'always, for every call of this tool' };
/** …and one of the harness's own it asks leave for: the dial decides it as it does a write. */
const otherOwn: Tool = { ...other, permission: 'write' };

/** Whether `path` is inside `root`, by the paths they really have (a link that leads out is out), and in no git store
 *  at any depth, where a change is a repo's history and not a file. */
export const inFolder = async (root: string, path: string): Promise<boolean> => {
  const rel = relative(...(await Promise.all([matchedOnDisk(root), matchedOnDisk(resolve(root, path))])));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('.git');
};

/** `at` is `dir` or under it. */
const within = (dir: string, at: string): boolean => at === dir || at.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
/** A dot or Library folder of the home — its startup files, keys and LaunchAgents — or anywhere past the home. */
const homeKept = (at: string, home: string): boolean => {
  const top = relative(home, at).split(sep)[0] ?? '';
  return !within(home, at) || top.startsWith('.') || top === 'Library';
};
/** A place past the folder no new file goes unasked: git's store, Briefy's home, `homeKept`, or a secret. */
const guarded = async (path: string): Promise<boolean> => {
  const at = onDiskSoFar(path);
  return (await matchedOnDisk(path)).split(sep).includes('.git') || within(onDiskSoFar(paths.home), at) || homeKept(at, onDiskSoFar(homedir())) || keptSecret(at);
};

/** **An edit the dial may let through unasked** (the review of #562): inside a project folder, by real paths — never a
 *  folder that holds the home directory or Briefy's own home, or lies in either, or is a dot or Library folder of the
 *  home (but for the temp folder, wherever it lies) — and never a secret (`keptSecret`). Started in `~`, a change to
 *  `.ssh/authorized_keys`, `.zshenv` or a LaunchAgent is a card, as before. */
export const freeEdit = async (cwd: string, path: string): Promise<boolean> => {
  const root = onDiskSoFar(cwd), home = onDiskSoFar(homedir()), own = onDiskSoFar(paths.home);
  if (!(await inFolder(cwd, path)) || within(root, home) || within(root, own) || within(own, root)) return false;
  if (within(home, root) && homeKept(root, home) && !within(onDiskSoFar(tmpdir()), root)) return false;
  return !keptSecret(resolve(cwd, path));
};

/** The temp folders the chat may make its scratch in, as the disk spells them: the system's own and `/tmp`. */
const temps = (): readonly string[] => [...new Set([tmpdir(), '/tmp'].map(onDiskSoFar))];
/** **The chat's own scratch**: a place in a temp folder, where a plain agent CLI writes its helpers unasked. Its edits are
 *  decided as edits `^Z` undoes. Never Briefy's home or a secret. */
const inScratch = (path: string): boolean => {
  const at = onDiskSoFar(path), own = onDiskSoFar(paths.home);
  if (within(own, at) || within(at, own) || keptSecret(at)) return false;
  return temps().some((t) => at !== t && within(t, at));
};
/** A call's tool and the input its card reads. `covers`: what an "always" on its card covers in the person's own session,
 *  the exact command, file or call; null where each one is asked about: a publish, a secret, a deletion, a move. */
export type OwnDecided = { readonly tool: Tool; readonly input: unknown; readonly covers: string | null };
/** What an "always" on this card is kept as, or null where it offers none: in the person's own session alone, and never
 *  while the turn plans. Kept apart from every other, so it answers for no sandboxed work, nor any of theirs for it. */
export const alwaysYours = ({ covers }: Pick<OwnDecided, 'covers'>, { asYou, tasks }: Pick<ToolContext, 'asYou' | 'tasks'>, { planning }: HarnessAsk): string | null =>
  asYou !== true || covers === null || planning !== undefined || tasks.profile() === 'plan' ? null : `as you: ${covers}`;
/** The harness's own reason over the card's question. A call it hands to the person takes no "always" but `always`. */
export const askedBy = (tool: Tool, { reason, person, said }: HarnessAsk, always: string | null, at: Pick<ToolContext, 'asYou'> = {}): Tool => ({
  ...tool,
  ...(person ? { alwaysOf: () => always } : {}),
  ...(reason === '' ? {} : { askedOf: async (input, place) => `${reason}\n${(await tool.askedOf?.(input, place)) ?? calledAs(tool.name, input)}` }),
  ...wordsOf(tool.plainFor?.(at.asYou === true), said),
});
/** **The card's words** (`card-effects.ts cardWords`): its plain line, and what the CLI says the call does; none, nothing. */
const wordsOf = (plain: string | undefined, said: HarnessAsk['said']): Pick<Tool, 'cardWords'> =>
  (plain === undefined && said === undefined ? {} : { cardWords: { ...(plain === undefined ? {} : { plain }), ...(said === undefined ? {} : { said }) } });
/** A read as the dial weighs it: a secret's by its own tool. */
const readOf = (call: Extract<OwnCall, { readonly kind: 'read' }>, cwd: string): OwnDecided => {
  const secret = secretRead(cwd, call);
  return secret === null ? { tool: read, input: { path: call.path }, covers: resolve(cwd, call.path) } : { tool: readSecret, input: { path: resolve(cwd, secret.path), why: secret.why }, covers: null };
};
/** **A file call's plain line**: its kind and its place, by the folder the call is made in, as a worker's card says them
 *  (`describe.ts describePermission`), and that it runs as you where the turn does. */
const plainly = (made: OwnDecided, card: 'Edit' | 'Read', at: { readonly path: string; readonly cwd: string }): OwnDecided => ({
  ...made,
  tool: { ...made.tool, plainFor: (asYou) => { const { plain } = describePermission(card, { file_path: resolve(at.cwd, at.path) }, at.cwd); return asYou ? plainAsYou({ plain }).plain : plain; } },
});
type Naming = (path: string) => Promise<string>;
/** A path as a card names it: from the chat's folder where it is inside, else whole, as every path of a call made in a worktree is. */
const namedIn = async (cwd: string, chat: string, from: string | undefined): Promise<Naming> => {
  const whole = (await projectAt(chat, from)) !== chat;
  return async (path) => { const at = resolve(from ?? cwd, path); return !whole && (await inFolder(cwd, at)) ? relative(cwd, at) : at; };
};
/** What a call that deletes or moves a file does, for its card. */
const saidDoing = async (path: string, does: FileDoing, named: Naming): Promise<string> => {
  if (does === 'delete') return `delete ${await named(path)}`;
  const from = await named(does.move), to = does.to === undefined ? '' : ` to ${await named(does.to)}`;
  return does.changed === true ? `change ${from} and move it${to}` : `move ${from}${to}`;
};
/** An edit as the dial decides it: in the folder, a write or an edit `^Z` undoes; outside it, a card — but in the
 *  chat's own scratch (`inScratch`), an edit `^Z` undoes. */
const editTool = async ({ path, from, change, does }: Extract<OwnCall, { readonly kind: 'edit' }>, cwd: string, chat: string): Promise<OwnDecided> => {
  const named = await namedIn(cwd, chat, from), at = resolve(cwd, path);
  const shown = { ...(change === undefined ? {} : { change }), ...(does === undefined ? {} : { does: await saidDoing(path, does, named) }) };
  const decided = (await inFolder(cwd, path)) ? { tool: (await freeEdit(cwd, path)) ? edit : editAsked, input: { path: await named(path), ...shown } } : { tool: inScratch(at) ? edit : editOutside, input: { path: at, ...shown } };
  return { ...decided, covers: does !== undefined || (await decided.tool.permissionOf(decided.input, { cwd })) === 'outward' ? null : at };
};

const HOLDS = 'holds secrets';
/** Said of a file closed for where it lies, whose name is no key's or login's: what is in it is not known. */
const BESIDE = 'is kept where logins and keys are';
/** Why a read asks first, or null. One that holds a secret does: a login or a key under the home, but for an agent CLI's skills and the like, and a
 *  project's own (`.env`, a key), as a command that reads one is. Briefy's own records are no secret to read, nor is a
 *  long output of this session's own calls, by where the disk has it: a link there to a login is the login. */
type OwnRead = Extract<OwnCall, { readonly kind: 'read' }>;
const whySecret = (cwd: string, { path: named, saved }: OwnRead, own?: 'open'): string | null => {
  const path = resolve(cwd, named), given = saved !== undefined && liesIn(path, [saved]);
  if (riskOf(path) === 'secret' || (own === 'open' && ownSecret(path))) return HOLDS;
  if (!secretToRead(path) || given || agentShared(path)) return null;
  return [path, onDiskSoFar(path)].some(loginNamed) ? HOLDS : BESIDE;
};
/** **Whether the chat's CLI may attach a path a mention names** without a card: a read of it would ask nothing, as the
 *  chat's own reads are held (`whySecret`, with Briefy's own keys), and Briefy's own home is closed but for what the chat
 *  reads of it (`chatReads`). Words no one typed at their own composer are held to it. */
export const mentionReads = (cwd: string) => (path: string): boolean =>
  whySecret(cwd, { kind: 'read', path }, 'open') === null && !(ownHome(path) && !chatReads(path));
/** The first place a read names that asks, and why, or null: a search names where it looks and each file it is held to. A
 *  `*` may stand for nothing, so `.env*` names `.env`. A search of the project is no read beside logins where the project
 *  only lies in a hidden folder. `own`: in a session with no sandbox, where Briefy's own keys and tokens
 *  ask too. */
export const secretRead = (cwd: string, call: OwnRead, own?: 'open'): { readonly path: string; readonly why: string } | null => {
  for (const path of [call.path, ...(call.files ?? [])]) {
    const why = whySecret(cwd, { ...call, path }, own) ?? (path !== call.path && riskOf(path.replaceAll('*', '')) === 'secret' ? HOLDS : null);
    if (why !== null && !(why === BESIDE && inOwnSearch(cwd, call.path, path))) return { path, why };
  }
  return null;
};

/** The turn a read or an edit is decided in. An edit: in the worktree it was made in where its file is there. A read made
 *  past the chat's folder: in the worktree it looks in. Else in the turn's own folder. */
export const decidedAt = async <T extends { readonly cwd: string }>(ctx: T, call: Exclude<OwnCall, { readonly kind: 'shell' }>): Promise<T> => {
  if (call.kind === 'other') return ctx;
  const cwd = await projectAt(ctx.cwd, call.kind === 'read' && call.from !== undefined ? call.path : call.from);
  return cwd !== ctx.cwd && (call.kind === 'read' || (await inFolder(cwd, call.path))) ? { ...ctx, cwd } : ctx;
};
/** The tool a call is decided as, and the input its card reads: a path as the folder names it where it is inside, and
 *  whole where that folder is not the chat's own (`chat`). A command is decided by what it does (`own-shell.ts`). */
export const ownTool = async (call: Exclude<OwnCall, { readonly kind: 'shell' }>, cwd: string, chat = cwd): Promise<OwnDecided> => {
  switch (call.kind) {
    case 'edit':
      return plainly(await editTool(call, cwd, chat), 'Edit', { path: call.path, cwd: call.from ?? cwd });
    case 'read':
      return plainly(readOf(call, cwd), 'Read', { path: call.path, cwd: call.from ?? cwd });
    case 'other':
      if (call.name.startsWith(SERVER_TOOL)) return { tool: serverTool, input: { name: call.name, input: call.input }, covers: call.name };
      return { tool: call.unknown === true ? otherOwn : other, input: { name: call.name, input: call.input }, covers: `${call.name} ${JSON.stringify(call.input ?? {})}` };
  }
};

/** **A turn that runs with no sandbox, on the dial it reads** (`core/profile.ts ownDial`): the CLI's own mode, and whatever
 *  Briefy decides of its calls, take it from here. */
export const onOwnDial = (now: ToolContext): ToolContext => {
  const { tasks } = now, profile = (): Profile => ownDial(tasks.profile(), { here: tasks.dialledHere() });
  return { ...now, tasks: { ...tasks, profile }, dialElsewhere: now.dialElsewhere ?? (() => { const set = tasks.profile(); return profile() === set ? undefined : set; }) };
};
/** Why a call is asked about that the dial, had it been set at this machine, would have let through; '' for any other. */
export const askedElsewhere = ({ dialElsewhere, tasks }: Pick<ToolContext, 'dialElsewhere' | 'tasks'>, call: 'edit' | 'other' | 'question'): string => {
  const set = dialElsewhere?.();
  // Full-auto that is not switched on puts no question to anybody either; a call is decided by what is in force.
  if (set === undefined || call === 'question') return set === 'full-auto' ? NOT_DIALLED_HERE : '';
  const dial = inForce(set, tasks.shadow().state);
  return dial === 'full-auto' || (dial === 'auto-edits' && call === 'edit') ? `${NOT_DIALLED_HERE}. It holds from your next line` : '';
};

/** **The turn as one of the chat's two sessions has it**. The other session's turn lends its line, its sender's reach and
 *  the dial to nothing that runs on from this one's; and a card of the person's own session is answered at this machine. */
export const sessionTurn = (now: ToolContext, { mine, launch }: { readonly mine: boolean; readonly launch: Launch }): ToolContext => ({
  ...(launch === 'yours' ? onOwnDial(now) : now), asYou: launch === 'yours' ? true : undefined,
  ...(launch === 'yours' ? { ask: (text, options, extra) => now.ask(text, options, { ...extra, here: true }) } : {}),
  ...(mine ? {} : { turnKind: 'event', turnLine: '', turnFrom: 'work an earlier line left running' }),
});
