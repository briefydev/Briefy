// Undo (§12 phase 4). Every destructive thing Briefy does has an inverse, or says plainly that it has none —
// and the difference is written down here rather than guessed at the moment someone presses `^Z`.
//
// The rule that matters: **refuse rather than guess**. An inverse that might do the wrong thing in the state the
// repo is in now is not offered at all. Undoing a merge is itself a change to your branch, so it is offered with
// what it will do said out loud; undoing a push is not offered, because it cannot be done from here.
import { basename } from 'node:path';
import { MENTIONED, unquoted } from './mention.js';
import type { Stamped } from './events.js';
import { CLI_OWN_WORK } from './words.js';
import { err, ok, type Result } from './result.js';

/** Who asked for a task's stop: the user, the user's stop of its goal (one step of theirs), `^Z` itself, or Briefy. */
export type StopBy = 'user' | 'goal' | 'undo' | 'briefy';
const STOP_BY: readonly string[] = ['user', 'goal', 'undo', 'briefy'];
export const isStopBy = (by: string | undefined): by is StopBy => by !== undefined && STOP_BY.includes(by);

export type Undo =
  | { readonly kind: 'call'; readonly method: string; readonly params: Record<string, unknown>; readonly says: string; readonly confirm: string; /** The step an answer uses up (`undo.answered`), for an inverse whose call leaves no record of its own. */ readonly seq?: number; /** What `says` ends with after `: `, the confirm's promise: left out of the answer once the call says what came of it. */ readonly promised?: string; /** `says` for the person's own session, where it quotes a line or command that is not theirs (`saysTo`). */ readonly unquoted?: string }
  | { readonly kind: 'none'; readonly says: string; /** A step named once, used up once said (`undo.answered`). */ readonly seq?: number; /** Its words where they name a line not known to be the person's (`saysTo`). */ readonly unquoted?: string; /** Its name inside the step named before it. */ readonly short?: string };

/** A repo's rows set aside because its folder turned out to hold a different repo (`renew.ts`): the inverse is
 *  the same move the other way, and the mark comes back with them. A repo that moved or came back is already
 *  where it should be, so those are not undone. */
const renewInverse = (e: Extract<Stamped, { type: 'repo.renewed' }>): Undo | null =>
  e.how === 'moved' || e.how === 'back' ? null : { kind: 'call', method: 'repo.renew.undo', params: { path: e.path, previous: e.previous }, says: `keep the old ${e.name}'s tasks and notes for this folder`, confirm: '', seq: e.seq };


/** Each line you sent, by its key, and the tasks it filed, oldest first (`delegated.ts Said.line`) — and each such task's line. */
type Line = { readonly id: string; readonly text: string };
/** A project Briefy made for a line (`repo.initialised` `made`): what taking the line back takes back with it. */
export type MadeFor = { readonly folder: string; readonly place: string; readonly copies: readonly { readonly at: string; readonly source: string; readonly bytes: number }[]; readonly ignore: string };
/** A safety net Briefy set up for a line with no card (`repo.initialised` `setup`). */
export type BornFor = { readonly folder: string; readonly ignore: string };
/** Drops a line copied into a project Briefy made (`files.copied`). */
type CopiedFor = { readonly folder: string; readonly commit: string; readonly files: MadeFor['copies'] };
type Lines = { readonly tasks: ReadonlyMap<string, readonly string[]>; readonly of: ReadonlyMap<string, Line>; readonly made: ReadonlyMap<string, MadeFor>; readonly born: ReadonlyMap<string, BornFor>; readonly copied: ReadonlyMap<string, readonly CopiedFor[]> };

/** A line's words as its confirm quotes them: one line, and short, with each `@path` mention (a dropped file's
 *  `ui/drop.ts mentionsFor`) shown by its file name — the person's words, not a temp folder's path. */
const QUOTED = 60;
const MENTION = new RegExp(String.raw`(?<=^|\s)@(${MENTIONED})`, 'gu');
const quoted = (text: string): string => {
  const one = text.replace(MENTION, (_, path: string) => `@${basename(unquoted(path))}`).replace(/\s+/gu, ' ').trim();
  return `“${one.length > QUOTED ? `${one.slice(0, QUOTED - 1)}…` : one}”`;
};

/** What else the line's confirm says goes: the project made for it, or the safety net set up for it — and the copies its
 *  drops made in a project, with the commit that keeps them rewound. */
const backSaid = (made: MadeFor | undefined, born: BornFor | undefined, copied: readonly CopiedFor[] = []): string => {
  const n = copied.reduce((sum, c) => sum + c.files.length, 0);
  const copies = n === 0 ? '' : `, and the ${n === 1 ? 'copy' : `${String(n)} copies`} it made ${n === 1 ? 'goes' : 'go'}, with the commit that keeps ${n === 1 ? 'it' : 'them'}. Your originals stay where they are`;
  if (made !== undefined) return ', and Briefy takes back the folder it made, with its safety net and the copies. Your originals stay where they are';
  return born === undefined ? copies : `, and the safety net goes: its .git folder and the .gitignore Briefy wrote. Your files stay as they are${copies}`;
};

/** **A line you sent, taken back whole** (setup and the start have no card, so `^Z` is how a line is taken back): every
 *  task it filed stops, in one confirm. The stops it makes are spent (`line.undone`), so no later `^Z` restarts them
 *  (`spends`). */
const lineInverse = (line: Line, lines: Lines, tasks: readonly string[]): Undo => {
  const named = tasks.map((id) => `#${id}`).join(' and ');
  // A line whose copies were kept but whose work never started (a stop after the copy commit) has nothing to stop.
  const stops = tasks.length === 0 ? 'nothing was started' : `${named} ${tasks.length === 1 ? 'stops' : 'stop'}`;
  const made = lines.made.get(line.id);
  const born = lines.born.get(line.id);
  return { kind: 'call', method: 'line.undo', params: { line: line.id, tasks: [...tasks], ...(made === undefined ? {} : { made }), ...(born === undefined ? {} : { born }) }, says: `take back your line ${quoted(line.text)}: ${stops}`, promised: stops, unquoted: `take back a line not known to be the user’s own: ${stops}`, confirm: `Take back your line ${quoted(line.text)}? ${stops}${backSaid(made, born, lines.copied.get(line.id))}.` };
};

/** The tasks filed with a line's very words: an id alone does not say two lines are one. */
const sameWords = (line: Line, lines: Lines): readonly string[] => (lines.tasks.get(line.id) ?? []).filter((id) => lines.of.get(id)?.text === line.text);

/** A task a line you sent filed, a fork from the timeline included (it is sent as a line): taken back with the line. */
const createdInverse = (e: Extract<Stamped, { type: 'task.created' }>, lines: Lines): Undo | null =>
  e.line === undefined ? null : lineInverse(e.line, lines, lines.tasks.get(e.line.id) ?? [e.taskId]);

/** **A stop of a task a line filed takes the line back, not a restart** (cards2-6): `^Z` after `/kill 3` is the line's one
 *  undo; `/resume 3` is how it starts again. Any other stop restarts the task, as it always has. */
const killedInverse = (e: Extract<Stamped, { type: 'task.failed' }>, lines: Lines): Undo => {
  const line = lines.of.get(e.taskId);
  return line === undefined ? { kind: 'call', method: 'task.resume', params: { taskId: e.taskId }, says: `restart #${e.taskId} from its last checkpoint`, confirm: '', seq: e.seq } : lineInverse(line, lines, lines.tasks.get(line.id) ?? [e.taskId]);
};

/** A task's own two inverses: a merge reverted, a kill restarted — and the line that filed it, taken back; a goal's merge. */
const taskInverse = (e: Stamped, lines: Lines): Undo | null => {
  if (e.type === 'goal.merged') return goalInverse(e);
  if (e.type === 'task.merged') {
    if (e.nothing === true) return null;
    return {
      kind: 'call',
      method: 'task.revert',
      params: { taskId: e.taskId },
      says: `undo the merge of #${e.taskId}`,
      confirm: `Undo the merge of #${e.taskId}? What it landed is reverted on top of ${e.into ?? 'your branch'}; nothing is rewritten.`,
    };
  }
  if (e.type === 'task.failed' && yourStop(e)) return killedInverse(e, lines);
  // Copies kept for a line whose work never started: the line is still its own `^Z` (a stop after the copy commit).
  if (e.type === 'files.copied') return e.line === undefined ? null : lineInverse(e.line, lines, sameWords(e.line, lines));
  return e.type === 'task.created' ? createdInverse(e, lines) : null;
};

type Edited = Extract<Stamped, { type: 'chat.edited' }>;

/** Who made a chat edit, as `^Z` names it: a command the CLI began on its own is not the line the user typed. */
const whoEdited = (e: Pick<Edited, 'cliOwn'>): string => (e.cliOwn === true ? CLI_OWN_WORK : 'the chat');

/** What an undo says it will do, as the question its confirm opens with. */
const asked = (says: string): string => `${says[0]?.toUpperCase() ?? ''}${says.slice(1)}?`;

/** **A file the chat changed itself** (task row 99): put back as the turn found it, or removed where the turn made it.
 *  Anything changed in it since goes too, so it is said and asked first. */
const editInverse = (e: Edited): Extract<Undo, { kind: 'call' }> => {
  const name = basename(e.path), who = whoEdited(e);
  const says = e.kept === null ? `remove ${name}, which ${who} made` : `put ${name} back as it was before ${who} changed it`;
  return { kind: 'call', method: 'chat.unedit', params: { path: e.path, id: e.id, kept: e.kept }, says, confirm: `${asked(says)} Anything changed in it since is lost too.` };
};

/** How many things a confirm or an answer names before it counts the rest. */
const NAMED = 3;
/** What stopping each of a line's tasks came to: stopped, over before it, or still running with the refusal's words. */
export type Stops = { readonly stopped: readonly string[]; readonly ended: readonly string[]; readonly running: readonly (readonly [string, string])[] };
/** What came of the stops, each task said once. */
export const stopsSaid = (s: Stops): readonly string[] => [
  ...(s.stopped.length === 0 ? [] : [`${numbered(s.stopped)} stopped`]),
  ...(s.ended.length === 0 ? [] : [`${numbered(s.ended)} had already ended`]),
  ...s.running.map(([id, why]) => `#${id} still runs: ${why}`),
];
const numbered = (ids: readonly string[]): string => namedList(ids.map((id) => `#${id}`), ' and ');
/** `names` in one clause: the first few, then how many more. */
const namedList = (names: readonly string[], and = ', '): string =>
  names.length > NAMED ? `${names.slice(0, NAMED).join(', ')} and ${String(names.length - NAMED)} more` : names.join(and);

/** What taking a turn's files back does, said in one line: `files` is each file once, as the turn first found it. */
const turnSays = (files: readonly Edited[]): string => {
  const names = files.map((e) => basename(e.path));
  const listed = namedList(names);
  const made = files.filter((e) => e.kept === null).length;
  const back = files.length - made, who = whoEdited(files[0] ?? {});
  if (made === 0) return `put ${String(back)} files back as they were before ${who} changed them (${listed})`;
  if (back === 0) return `remove ${String(made)} files ${who} made (${listed})`;
  return `take back ${who === CLI_OWN_WORK ? `the changes ${who} made` : "the chat's changes"} to ${String(files.length)} files: ${String(back)} ${back === 1 ? 'goes back as it was' : 'go back as they were'} and ${String(made)} it made ${made === 1 ? 'is' : 'are'} removed (${listed})`;
};

/** **A turn's files, taken back in one step** (walk 8, 2026-12-08: one "rename it everywhere" line took eight `^Z` and
 *  eight cards). `edits` is the turn's, newest first, and they go back in that order: a file changed twice ends as the
 *  turn first found it, and one the turn made is removed. A turn that changed one file keeps that file's own words. */
const turnInverse = (edits: readonly [Edited, ...Edited[]]): Undo => {
  // Each file once, by its oldest edit: a later entry of the same path takes the earlier one's place.
  const files = [...new Map<string, Edited>(edits.map((e) => [e.path, e])).values()].reverse();
  const one = editInverse(files[0] ?? edits[0]);
  if (edits.length === 1) return one;
  const params = { files: edits.map((e) => ({ path: e.path, id: e.id, kept: e.kept })) };
  if (files.length === 1) return { ...one, params };
  const says = turnSays(files);
  return { kind: 'call', method: 'chat.unedit', params, says, confirm: `${asked(says)} Anything changed in them since is lost too.` };
};

/** **A turn's files, put back one by one** (`chat.unedit`, `turnInverse`'s `files`): `put` is the one-file put-back,
 *  called for each in the order given. One that cannot go back is named with why, and the rest still go — each is
 *  spent on its own, so the next `^Z` offers only what is left. Any other params are one file's, and go to `put` whole. */
export const putEach = (params: unknown, put: (file: unknown) => Result<string, string>): Result<string, string> => {
  const files: unknown = typeof params === 'object' && params !== null && 'files' in params ? params.files : undefined;
  if (!Array.isArray(files)) return put(params);
  const done = files.map((file: unknown) => put(file));
  const not = done.flatMap((d) => (d.ok ? [] : [d.error]));
  if (not.length === 0) return ok(done.flatMap((d) => (d.ok ? [d.value] : [])).join(', '));
  return err(`${String(done.length - not.length)} of ${String(done.length)} files went back; not put back: ${not.join(' · ')}`);
};

/** What `^Z` after leaving says it will do: the row, and the chat where leaving cleared it (task row 104). */
const backSays = (e: Extract<Stamped, { type: 'repo.left' }>): string => {
  if (e.label !== undefined) return `list ${e.label} in /repo again`;
  const back = `put ${e.name} back in the sidebar${e.chat === undefined ? '' : ', with its chat'}`;
  return e.removed ? `${back} — its worktrees stay given back` : back;
};

/** **A line the chat ran with an undo snapshot instead of a card** (`harness/snapshot.ts`): the project put back as it
 *  was before the line ran. Anything changed in those files since goes too, so it is said and asked first. */
const ranInverse = (e: Extract<Stamped, { type: 'chat.ran' }>): Undo => {
  const n = e.changed === 1 ? '1 file goes' : `${String(e.changed)} files go`;
  const says = `take back ${quoted(e.command)}${e.cliOwn === true ? `, which ${CLI_OWN_WORK} ran` : ''}: ${n} back as ${e.changed === 1 ? 'it was' : 'they were'} before it ran`;
  return { kind: 'call', method: 'chat.unrun', params: { id: e.id }, says, ...(e.own === true ? {} : { unquoted: `take back a command not known to be the user’s own: ${n} back as ${e.changed === 1 ? 'it was' : 'they were'} before it ran` }), confirm: `Take back ${quoted(e.command)}? ${n} back as ${e.changed === 1 ? 'it was' : 'they were'} before it ran; anything changed in ${e.changed === 1 ? 'it' : 'them'} since is lost too.` };
};

/** The curator is the only writer, so putting a memory back is proposing it again — with what it said. Only what the user
 *  forgot: Briefy keeping its own notes is no step of theirs. Before `by` was kept, every forget of theirs but the
 *  settings dialog's wrote a line in the chat, and none of Briefy's did. */
const forgetInverse = (e: Extract<Stamped, { type: 'memory.forgotten' }>): Undo | null => (e.by ?? (e.quiet === true ? 'briefy' : 'user')) !== 'user' ? null : ({
  kind: 'call', method: 'memory.restore', params: { text: e.text, kind: e.kind, here: e.here, ...(e.owner === undefined ? {} : { owner: e.owner, kept: e.kept, ...(e.kept === 'before' ? { source: e.source } : {}) }) }, says: `remember "${e.text}" again`, confirm: '', seq: e.seq,
  ...(e.owner === true ? {} : { unquoted: `remember m${String(e.id)} again, a line that is not the user’s own` }),
});

/** Whether everything the line an undo takes back filed is the person's own work, as the asker's `own` knows it. */
const isOwn = (f: unknown): f is (id: string) => boolean => typeof f === 'function';
const ownLine = (undo: Extract<Undo, { kind: 'call' }>, params: unknown): boolean => {
  const own = typeof params === 'object' && params !== null && 'own' in params ? params.own : undefined, tasks: unknown = undo.params['tasks'];
  return undo.method === 'line.undo' && isOwn(own) && Array.isArray(tasks) && tasks.length > 0 && tasks.every((id: unknown) => typeof id === 'string' && own(id));
};
/** What an undo did, said after it: its confirm's promise left out where the call says what came of it. */
export const didOf = (undo: Extract<Undo, { kind: 'call' }>, says: string): string =>
  undo.promised !== undefined && says.endsWith(`: ${undo.promised}`) ? says.slice(0, -`: ${undo.promised}`.length) : says;
/** What an undo says to the chat that asked: in the person's own session (`here`), a line or command not known to be theirs by a reference alone. */
export const saysTo = async (undo: Undo, params: unknown, who: (() => Promise<string>) | undefined): Promise<string> =>
  (undo.unquoted !== undefined && !(undo.kind === 'call' && ownLine(undo, params)) && await who?.() === 'here' ? undo.unquoted : undo.says);

/** A stop of yours: who asked for it, where the stop says. One that says is never read by its words; one from before it
 *  said is read as it always was, by the words Briefy wrote for a stop of yours. */
const yourStop = (e: Extract<Stamped, { type: 'task.failed' }>): boolean => (e.stop === undefined ? e.message.startsWith('killed') : e.stop.by === 'user');

/** **A goal you stopped or dropped is one step**, named once: nothing takes it back (a dropped goal takes no new work),
 *  and the next `^Z` goes on to the step it names, never one of the goal's own stops. */
const goalDropped = (e: Extract<Stamped, { type: 'goal.dropped' }>, tail: readonly Stamped[]): Undo => {
  const next = lastUndo(tail.filter((x) => x !== e));
  const head = `goal ${e.goalId} was dropped (${e.reason}), and nothing takes that back: a dropped goal takes no new work, so neither /resume ${e.goalId} nor /resume of one of its tasks brings any of it back — send what is left of it again as a new line. The next ^Z goes on to: `;
  return { kind: 'none', says: head + (next.kind === 'none' ? next.short ?? next.says : next.says), seq: e.seq, short: `goal ${e.goalId}, dropped too`, ...(next.unquoted === undefined ? {} : { unquoted: head + next.unquoted }) };
};

/** A step `^Z` names rather than takes back: a goal dropped by you, or a merge it cannot revert here. */
const isNamed = (e: Stamped): boolean => (e.type === 'goal.dropped' && e.by === 'user') || cannotTakeBack(e) !== undefined;

const inverseOf = (e: Stamped, lines: Lines): Undo | null => {
  if (e.type === 'repo.renewed') return renewInverse(e);
  if (e.type === 'chat.edited') return editInverse(e);
  if (e.type === 'chat.ran') return ranInverse(e);
  const task = taskInverse(e, lines);
  if (task !== null) return task;
  if (e.type === 'memory.forgotten') return forgetInverse(e);
  // A project that left briefy (E7). The row and the chat leaving started again are the whole of what leaving did, so
  // putting both back is the whole of the inverse (task row 104) — and where `remove` also gave briefy's own checkouts
  // back, this says so rather than letting "undone" imply they are coming with it. Nothing here asks git for anything.
  if (e.type === 'repo.left') return { kind: 'call', method: 'repo.restore', params: { path: e.path, ...(e.chat === undefined ? {} : { chat: e.chat }) }, says: backSays(e), confirm: '' };
  // **An answer briefy gave a worker instead of asking you** (part E item 3). The inverse is not a git
  // operation: it is telling the worker the answer is withdrawn. Whether it is still *inside* its window is
  // decided by the handler, where a clock already is — giving `lastUndo` a `now` it has no other use for would
  // change its signature for every caller to serve one branch.
  if (e.type === 'decision.made') {
    return {
      kind: 'call',
      method: 'decision.reverse',
      params: { taskId: e.taskId },
      says: `withdraw the answer briefy gave #${e.taskId}`,
      confirm: `Withdraw briefy's answer to #${e.taskId}? The worker is told it no longer stands and to undo anything that depended on it; the question comes back to you.`,
    };
  }
  return null;
};

/** A goal's merge with no commit Briefy made here to revert: named, so `^Z` says why instead of doing nothing or reaching
 *  past it to older work. A review changes nothing, so it is no step at all, nor a merge that landed nothing: `^Z` passes
 *  over either to what came before. */
const cannotTakeBack = (e: Stamped): string | undefined =>
  e.type === 'goal.merged' && (e.sha ?? '') === '' && e.nothing !== true ? `goal ${e.goalId} landed with no commit Briefy made here — through its pull request, or before Briefy kept one — so take it back where it landed` : undefined;
/** A goal's merge Briefy made, taken back as a task's is: a revert on top, its tasks done again with it (`memory/reversal.ts`). */
const goalInverse = (e: Extract<Stamped, { type: 'goal.merged' }>): Undo | null => {
  if ((e.sha ?? '') === '') return null;
  const n = e.carried?.length ?? 0, parts = n === 0 ? '' : ` and its ${String(n)} task${n === 1 ? '' : 's'}`;
  return { kind: 'call', method: 'task.revert', params: { taskId: e.goalId }, says: `undo the merge of goal ${e.goalId}${parts}`,
    confirm: `Undo the merge of goal ${e.goalId}${parts}? What it landed is reverted on top of ${e.into ?? 'your branch'}; nothing is rewritten.` };
};

const CHANGED: ReadonlySet<string> = new Set(['goal.dropped', 'task.merged', 'task.failed', 'memory.forgotten', 'goal.merged', 'repo.left', 'repo.renewed', 'decision.made', 'task.created', 'chat.edited', 'chat.ran', 'files.copied']);


type Made = Extract<Stamped, { readonly type: 'decision.made' }>;
/** **A withdrawal spends its question**: every decision of it before the `decision.reversed`, since the question is the
 *  user's again. A decision made on it after the withdrawal stands. */
const decisionKey = (e: { readonly taskId: string; readonly question: string }): string => `decision:${e.taskId}\n${e.question}`;

/** Every decision in `tail` that no withdrawal after it spent, oldest first: those the digest counts as decided. */
export const standingDecisions = (tail: readonly Stamped[]): readonly Made[] => {
  const spent = new Set<string>(), standing: Made[] = [];
  for (const e of [...tail].reverse()) {
    if (e.type === 'decision.reversed') spent.add(decisionKey(e));
    else if (e.type === 'decision.made' && !spent.has(decisionKey(e))) standing.push(e);
  }
  return standing.reverse();
};

/** The task's newest decision that no withdrawal spent, of `question` where it is given: what `decision.reverse` takes
 *  back, and what `^Z` offers (`lastUndo`), read by the same rule. */
export const standingDecision = (tail: readonly Stamped[], taskId: string, question?: string): Made | undefined =>
  standingDecisions(tail).findLast((e) => e.taskId === taskId && (question === undefined || e.question === question));

/** What a newer event has already put back, keyed as `isSpent` reads it: a chat edit by its `chat.unedited`, and a
 *  project that left by its row coming back (task row 104) — a second `^Z` restored the chat again over any `/clear`
 *  made since, and reopened the folder's thread for nothing. */
const spends = (e: Stamped, spent: Set<string>): void => {
  if (e.type === 'undo.answered' && e.ok) spent.add(`seq:${String(e.step)}`);
  // A task running again, however it was resumed, uses its stop up.
  if (e.type === 'task.resumed') spent.add(`task:${e.taskId}`);
  if (e.type === 'chat.unedited') spent.add(e.id);
  if (e.type === 'chat.unran') spent.add(`ran:${e.id}`);
  if (e.type === 'task.reverted') spent.add(`merge:${e.taskId}`);
  if (e.type === 'goal.reverted') spent.add(`merge:${e.goalId}`);
  if (e.type === 'repo.joined') spent.add(`row:${e.path}`);
  if (e.type === 'decision.reversed') spent.add(decisionKey(e));
};
/** **A line taken back is spent whole, wherever its events fall**: the stop the undo made may land after its
 *  `line.undone`, so these are read over the whole tail first — that stop is never offered as a restart. */
const lineSpends = (e: Stamped, spent: Set<string>): void => {
  if (e.type !== 'line.undone') return;
  if ((e.left ?? []).length === 0) spent.add(`line:${e.line}`);
  for (const id of e.tasks) spent.add(`task:${id}`);
};
/** A merge's key, a task's or a goal's, as its revert spends it. */
const mergedKey = (e: Stamped): string | null => {
  if (e.type === 'task.merged') return `merge:${e.taskId}`;
  return e.type === 'goal.merged' ? `merge:${e.goalId}` : null;
};
/** The key a thing put back is spent under, or null for a thing nothing spends. */
const spentKey = (e: Stamped): string | null => {
  if (e.type === 'chat.edited') return e.id;
  if (e.type === 'chat.ran') return `ran:${e.id}`;
  if (e.type === 'repo.left') return `row:${e.path}`;
  const merged = mergedKey(e);
  if (merged !== null) return merged;
  if (e.type === 'decision.made') return decisionKey(e);
  if (e.type === 'task.created' || e.type === 'files.copied') return e.line === undefined ? null : `line:${e.line.id}`;
  return e.type === 'task.failed' ? `task:${e.taskId}` : null;
};
const isSpent = (e: Stamped, spent: ReadonlySet<string>): boolean => {
  const key = spentKey(e);
  return spent.has(`seq:${String(e.seq)}`) || (key !== null && spent.has(key));
};

/** A birth Briefy made for a line: a project made for it, or a safety net set up for it. */
const birthOf = (e: Extract<Stamped, { type: 'repo.initialised' }>, made: Map<string, MadeFor>, born: Map<string, BornFor>): void => {
  if (e.made?.key !== undefined) made.set(e.made.key, { folder: e.folder, place: e.made.place, copies: e.made.copies ?? [], ignore: e.made.ignore ?? '' });
  if (e.setup !== undefined) born.set(e.setup.line, { folder: e.folder, ignore: e.setup.ignore });
};

/** Every line's tasks, and every line already taken back, read over the whole tail before the walk. */
const linesOf = (tail: readonly Stamped[], spent: Set<string>): Lines => {
  const tasks = new Map<string, string[]>();
  const of = new Map<string, Line>();
  const made = new Map<string, MadeFor>();
  const born = new Map<string, BornFor>();
  const copied = new Map<string, CopiedFor[]>();
  for (const e of tail) {
    lineSpends(e, spent);
    if (e.type === 'repo.initialised') birthOf(e, made, born);
    if (e.type === 'files.copied' && e.line !== undefined) {
      copied.set(e.line.id, [...(copied.get(e.line.id) ?? []), { folder: e.folder, commit: e.commit, files: e.files }]);
    }
    if (e.type !== 'task.created' || e.line === undefined) continue;
    tasks.set(e.line.id, [...(tasks.get(e.line.id) ?? []), e.taskId]);
    of.set(e.taskId, e.line);
  }
  return { tasks, of, made, born, copied };
};

/** **What taking a line back takes, read from the log** (the review of 2026-11-30): its tasks, and the project made or the
 *  safety net set up for it — never from the request that asks, which `line.undo` does not trust (`undo-door.ts`). */
export const lineBack = (tail: readonly Stamped[], line: string): { readonly tasks: readonly string[]; readonly made?: MadeFor; readonly born?: BornFor; readonly copied: readonly CopiedFor[] } => {
  const lines = linesOf(tail, new Set());
  const made = lines.made.get(line);
  const born = lines.born.get(line);
  return { tasks: lines.tasks.get(line) ?? [], ...(made === undefined ? {} : { made }), ...(born === undefined ? {} : { born }), copied: lines.copied.get(line) ?? [] };
};

/** **The rest of a turn's edits behind its newest, newest first** — up to the first other thing `^Z` would take back or
 *  name, so one step takes what that many presses took, in the same order. A turn is its chat's run and its number in
 *  it (`chat.edited` `run`): an edit that names no run stands alone, as every edit did before 2026-12-09. */
const turnEdits = (newest: Edited, older: readonly Stamped[], sofar: ReadonlySet<string>, lines: Lines): readonly [Edited, ...Edited[]] => {
  const spent = new Set(sofar);
  const edits: [Edited, ...Edited[]] = [newest];
  for (const e of older) {
    spends(e, spent);
    if (!CHANGED.has(e.type) || isSpent(e, spent)) continue;
    if (e.type === 'chat.edited' && newest.run !== undefined && e.run === newest.run && e.turnId === newest.turnId) edits.push(e);
    else if (isNamed(e) || inverseOf(e, lines) !== null) break;
  }
  return edits;
};

/** How far back `^Z` reads: the newest this many events an undo could be about. */
export const UNDO_TAIL = 200;
/** The events an undo could be about; anything else is noise between them. */
export const UNDOABLE: readonly string[] = ['task.merged', 'task.reverted', 'goal.reverted', 'task.failed', 'task.created', 'line.undone', 'repo.initialised', 'files.copied', 'memory.forgotten', 'goal.merged', 'repo.left', 'repo.joined', 'repo.renewed', 'decision.made', 'decision.reversed', 'undo.answered', 'task.resumed', 'goal.dropped', 'chat.edited', 'chat.unedited', 'chat.ran', 'chat.unran'];

/** One walk of a tail, newest first, with what a newer event put back and every line's tasks read over it first. */
type Walk = { readonly spent: Set<string>; readonly lines: Lines; readonly newestFirst: readonly Stamped[] };
const walkOf = (tail: readonly Stamped[]): Walk => {
  const spent = new Set<string>();
  return { spent, lines: linesOf(tail, spent), newestFirst: [...tail].reverse() };
};
/** **The steps `^Z` meets, newest first**: each change nothing newer in the tail put back, with its place in the walk. A
 *  step nothing can take back (`cannotTakeBack`) is met and ends the walk: `^Z` names it, nothing spends it, and pressed
 *  again it names it again, so nothing older is ever reached. */
function* stepsMet(w: Walk): Generator<{ readonly e: Stamped; readonly at: number }> {
  for (const [at, e] of w.newestFirst.entries()) {
    spends(e, w.spent);
    if (!CHANGED.has(e.type) || isSpent(e, w.spent)) continue;
    yield { e, at };
    if (cannotTakeBack(e) !== undefined) return;
  }
}

/** **What `^Z` would still take back in this tail**, by seq: each step it meets that has an inverse. Pressed again and
 *  again, `^Z` takes them newest first; a step behind one it cannot take back, or older than the tail it reads, it never
 *  reaches, and whatever put a step in the tail back is newer than the step, so in the tail too. */
export const stillUndoable = (tail: readonly Stamped[]): ReadonlySet<number> => {
  const w = walkOf(tail), seqs = new Set<number>();
  for (const { e } of stepsMet(w)) if (inverseOf(e, w.lines) !== null) seqs.add(e.seq);
  return seqs;
};

/** The last thing worth undoing, from the tail of the event log — newest first, so what put a thing back is met
 *  before the thing. */
export const lastUndo = (tail: readonly Stamped[]): Undo => {
  const w = walkOf(tail);
  for (const { e, at } of stepsMet(w)) {
    const named = cannotTakeBack(e);
    if (named !== undefined) return { kind: 'none', says: named, ...(e.type === 'goal.merged' ? { short: `the merge of goal ${e.goalId}, which ^Z cannot take back` } : {}) };
    if (e.type === 'goal.dropped' && e.by === 'user') return goalDropped(e, w.newestFirst.toReversed());
    if (e.type === 'chat.edited') return turnInverse(turnEdits(e, w.newestFirst.slice(at + 1), w.spent, w.lines));
    const inverse = inverseOf(e, w.lines);
    if (inverse !== null) return inverse;
  }
  return { kind: 'none', says: 'nothing to undo' };
};
