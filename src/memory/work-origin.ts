// **Where a piece of work came from, kept with it when it is filed.** What a task is for — a person's line, the chat's
// hand-over, a fix Briefy filed for a conflict — was read back off the words of its brief, which anyone can type; and the
// turn that filed it was known only to the daemon's memory. The door that files a row says both, once, and every reader
// asks the row.
//
// Made beside the schema, as `store-issues.ts` is, not by a version step: an older Briefy still opens this store. What it
// files there has no origin, and reads as unknown here, as every row filed before this table does.
import { randomUUID } from 'node:crypto';
import { atWindow, type Who } from '../core/hello.js';
import type { Door, Via } from '../core/relay.js';
import { isGoalId, workLabel } from '../core/goal.js';
import { z } from 'zod';
import { attempt, err, type Result } from '../core/result.js';
import { schemaChange, type Db } from './db.js';
import type { RequestIdentity } from './invocation-usage.js';
import type { TerminalEnvironment } from '../workers/terminal-env.js';

/** Every door work is filed through. A line somebody sent is named by where it was sent from. */
const ORIGIN_KINDS = [
  'typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'program', 'delegated',
  'issue', 'schedule', 'command', 'tour',
  'goal', 'goal-gap', 'queue-fix', 'land', 'merge-fix', 'pr-fix', 'pr-review', 'review', 'answer', 'race', 'room', 'browse', 'probe',
] as const;
export type OriginKind = (typeof ORIGIN_KINDS)[number];

/** The door, and the id of what caused the filing there: the line's turn, the goal, the issue, the pull request, the task
 *  it answers — '' where the door has none. */
export type Origin = {
  readonly kind: OriginKind; readonly ref: string; readonly facts?: OriginFacts;
  /** The environment of the terminal its line was typed in (`OwnWork.asPersonIn`): never written with the row, only held for it in
   *  memory (`OriginStore.terminalOf`), so an origin read back has none. */
  readonly terminal?: TerminalEnvironment;
};

/** What the door knew as it filed the row and its readers ask again: the tip of the branch a land fix brings in, the
 *  paths a merge conflicted in, how many attempts a race has and which worker runs this one. `title`: the few words a
 *  goal's plan calls it by. `carries`: the task whose rest this one is, on rows an earlier version filed. `ranAsPerson`:
 *  the turn it was filed on ran as the person, which only the door that ran it says (`AsPerson`). `mayOpen`: the
 *  person's own work could open in the repo that filed it (`workers/sandbox-for.ts`), settled then and never since. `others`: somebody but
 *  the person at this machine said something to it since, which nothing takes back. `coming`: such words are on their way,
 *  and may have been taken, by the daemon it names (`LIFE`); `true` on a row marked before the mark named one. `opened`: a session of it
 *  was asked for with no sandbox, until what that left running was stopped. `phone`: a phone's turn or call filed it, where the
 *  door does not say so. `open`: whether each worker that changed its work so far ran with no sandbox. */
const factsSchema = z.object({ title: z.string(), carries: z.string(), ranAsPerson: z.boolean(), phone: z.boolean(), mayOpen: z.boolean(), others: z.boolean(), coming: z.union([z.string(), z.literal(true)]), opened: z.boolean(), open: z.boolean(), tip: z.string(), files: z.array(z.string()).readonly(), attempts: z.number().int().positive(), by: z.string() }).partial();
type OriginFacts = Readonly<z.infer<typeof factsSchema>>;

/** Who files a goal: the door and its turn, and the request it spends. */
export type PlanFrom = { readonly origin: Origin; readonly parent?: RequestIdentity };

/** The door a line came through, by what its client said of itself (`core/rpc.ts turnParams`): the relay's is the phone's
 *  unless the client there named itself; a line with neither is the composer's where it came from a window (`atWindow`),
 *  and a program's where it did not. */
export const lineSender = (p: { readonly door?: Door | undefined; readonly via?: Via | undefined }, who: Who | undefined): OriginKind =>
  p.door === 'remote' ? (p.via === 'slack' || p.via === 'telegram' ? p.via : 'phone') : p.via === 'say' || p.via === 'mcp' ? p.via : atWindow(who) ? 'typed' : 'program';

/** Whether a row was filed through one of these doors; a row with no origin kept came through none that is known. */
export const isFrom = (row: { readonly origin?: Origin | undefined }, ...kinds: readonly OriginKind[]): boolean => row.origin !== undefined && kinds.includes(row.origin.kind);
/** A repair of a conflict, whose review reads only its resolutions: into your branch (`land`) or a goal's (`merge-fix`). */
export const readsResolution = (row: { readonly origin?: Origin | undefined }): boolean => isFrom(row, 'land', 'merge-fix');

/** What a filed row is, as its `task.created` says it: its door, what for, the title its goal's plan gave it, and its mode. */
export const filedAs = (row: { readonly origin?: Origin | undefined; readonly mode: string } | undefined): { readonly origin?: Pick<Origin, 'kind' | 'ref' | 'facts'>; readonly mode?: string } =>
  row?.origin === undefined ? {} : { origin: { kind: row.origin.kind, ref: row.origin.ref, ...(row.origin.facts?.title === undefined ? {} : { facts: { title: row.origin.facts.title } }) }, mode: row.mode };

/** **Whether a filing asks a check that was red before it to pass**, known when it is filed: `nothing`, a brief Briefy
 *  wrote that asks no check to pass; `words`, one whose words only a reading answers (`harness/recourse.ts setApart`):
 *  somebody's own, or a fix's, which asks only the reds it names. Every door says which, so a new one is a decision. */
export const ASKS_OF_RED: Readonly<Record<OriginKind, 'nothing' | 'words'>> = {
  typed: 'words', say: 'words', mcp: 'words', phone: 'words', slack: 'words', telegram: 'words', program: 'words', delegated: 'words',
  issue: 'words', schedule: 'words', goal: 'words', 'pr-review': 'words', race: 'words', room: 'words', browse: 'words',
  'goal-gap': 'words', 'queue-fix': 'words', 'pr-fix': 'words',
  command: 'nothing', tour: 'nothing', land: 'nothing', 'merge-fix': 'nothing', review: 'nothing', answer: 'nothing', probe: 'nothing',
};
/** What a task asks of a red: its filing's, unless the user has said something to this task itself (`spoken`, never its
 *  goal's words), or nothing says where it came from. */
export const asksOfRed = (origin: Origin | undefined, spoken: string): (typeof ASKS_OF_RED)[OriginKind] => (origin === undefined || spoken !== '' ? 'words' : ASKS_OF_RED[origin.kind]);

/** The doors a line comes through: their `ref` is the id of that line's turn. */
const LINE_KINDS: readonly OriginKind[] = ['typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'program', 'delegated'];

/** The doors whose `ref` is the work a row was filed for. */
const FOR_WORK: ReadonlySet<OriginKind> = new Set(['goal', 'goal-gap', 'queue-fix', 'land', 'merge-fix', 'pr-fix', 'review', 'answer']);
type Kept = { readonly origin?: Origin | undefined; readonly goalId?: string | null; readonly mode?: string; /** Null until a worker was started on it. */ readonly branch?: string | null };
/** A review or an answer, which only reads the work it is for. */
const changesNone = ({ mode, origin }: Kept): boolean => mode === 'review' || origin?.kind === 'answer';
/** How a worker of a task was started: with no sandbox, or in it. */
export type RanAs = 'open' | 'sandboxed';
type Said = Result<unknown, string>;
/** What is said to a task or a goal, on its way there: what `then` answers, as it answers it, or why it was not passed on. */
export type Heard = <R extends Said | Promise<Said>>(id: string, then: () => R) => R | Result<never, string>;
/** The person's own words, which change nothing. */
export const asItIs: Heard = (_id, then) => then();

/** Who said something, as the person reads it: by the door of a line, or by what the daemon's check made of a connection (`core/hello.ts
 *  whoOf`): one it was never asked of is the relay's, and so the phone's. */
export type Speaker = OriginKind | Exclude<Who, 'here'>;
const SPOKE: Partial<Readonly<Record<Speaker, string>>> = {
  phone: 'your phone', slack: 'Slack', telegram: 'Telegram', say: '`briefy say`', mcp: 'an agent, over MCP', program: 'another program on this machine', child: 'a program Briefy started',
  window: 'a window Briefy could not check as your own terminal', typed: 'a window Briefy could not check as your own terminal', delegated: 'the chat, while it ran in the sandbox',
};

/** The doors the person's own turn files by, and the one an agent of theirs opens through. */
const TURN_KINDS: ReadonlySet<OriginKind> = new Set(['typed', 'delegated', 'race', 'room']);
/** Whether a row began on a turn of theirs, by its own word. */
const begun = ({ kind, facts }: Origin): boolean => TURN_KINDS.has(kind) && facts?.ranAsPerson === true;

/** An origin as the repo that files its row keeps it: only there is it known whether the person's own work may open, and the
 *  turn may have run in another folder. */
export const filedWhere = (origin: Origin, mayOpen: (() => boolean) | undefined): Origin =>
  (mayOpen === undefined || !begun(origin) ? origin : { ...origin, facts: { ...origin.facts, mayOpen: mayOpen() ? true : undefined } });
/** Whether a row of the person's own was filed where their work may not open. */
export const filedForSandbox = (origin: Origin | undefined): boolean => origin !== undefined && begun(origin) && origin.facts?.mayOpen !== true;

/** An origin as a turn that runs as the person files a row with it, which says so (`OriginFacts.ranAsPerson`). */
export type AsPerson = ((origin: Origin) => Origin) & { readonly phone?: never };
/** The same of a phone's turn or call. Neither stands for the other: who is given an `AsPerson` takes the person to be here. */
export type ByPhone = ((origin: Origin) => Origin) & { readonly phone: true };
const ranAsPerson: AsPerson = (origin) => ({ ...origin, facts: { ...origin.facts, ranAsPerson: true } });
const asPersonIn = (terminal: TerminalEnvironment | undefined): AsPerson => (terminal === undefined ? ranAsPerson : (origin) => ({ ...ranAsPerson(origin), terminal }));
/** The same for a call that is no turn, by who the daemon found on its connection and the environment of the terminal there:
 *  only the person at this machine gets one. */
export const asPersonFor = (who: Who | undefined, terminal?: TerminalEnvironment): AsPerson | undefined => (who === 'here' ? asPersonIn(terminal) : undefined);

/** An origin as a phone's turn or call files a row with it. */
export const byPhone: ByPhone = Object.assign((origin: Origin): Origin => ({ ...origin, facts: { ...origin.facts, phone: true } }), { phone: true } as const);

/** What the checks that stand for work as a whole run with (`workers/shared-checks.ts`): the environment of the terminal it
 *  was asked for in, or why they run in the sandbox though its workers had none. Null: in the sandbox, as every such check. */
export type SharedRun = { readonly terminal: TerminalEnvironment } | { readonly boxed: string } | null;
/** Where some of its workers ran with none. */
const MIXED = 'not every task it stands for runs outside it';
const NOT_HELD = 'the environment of the terminal its work was typed in is not available: Briefy was restarted since, or its lines were typed in terminals whose variables differ';

export type OwnWork = {
  /** Whether a task or a goal leads back to a line or a call of a phone's. */
  readonly fromPhone: (id: string) => boolean;
  /** For the door that sees a turn run as the person: only this files work as theirs. */
  readonly asPerson: AsPerson;
  /** …and with what it files, the environment the turn's line was typed in, where the daemon holds one. */
  readonly asPersonIn: (terminal: TerminalEnvironment | undefined) => AsPerson;
  /** Whether a task or a goal leads back to a turn that ran as the person, door by door. */
  readonly traced: (id: string) => boolean;
  /** Whether work of another sender, or their words to it, are recorded for a task, a goal or work it rests on. Not for words
   *  still on their way in this daemon, nor where a row or its origin is not known. `ownContext` asks what its workers may be told, which
   *  the settings as it was filed bear on and words that may have come do not; this, whether what ran open may run on. */
  readonly shared: (id: string) => boolean;
  /** Whether `traced` of a task reads this other work: where it does not, nothing said to that work bears on the task. */
  readonly restsOn: (id: string, on: string) => boolean;
  /** **Whether what its workers are told is the person's alone** (`OriginFacts.mayOpen`): every root it leads back to was filed
   *  as theirs and able to open, and nobody else's words are known to be taken since. The same for all its workers, a
   *  sandboxed one included, and so where a row that could say otherwise cannot be read. Words on their way change
   *  nothing yet, nor do those a daemon stopped on, which its row says are coming and not whether they came: its workers
   *  are sandboxed then (`traced`), and told no more than before. */
  readonly ownContext: (id: string) => boolean;
  /** **Words for a task or a goal from anybody but the person here**: once they were taken, and not where they were refused, it
   *  is no longer theirs alone, which is kept with it and said once. */
  readonly heard: (from: Speaker) => Heard;
  /** Why a task or a goal, or the goal it is part of, stopped being theirs alone; undefined where nothing said to it did that. */
  readonly why: (id: string) => string | undefined;
  /** The one environment all of this work was asked for in, each read at the row its chain begins with. Undefined where any
   *  of it is not theirs, was asked for with other variables, or was filed before this daemon started. */
  readonly terminalOf: (ids: readonly string[]) => TerminalEnvironment | undefined;
  /** A worker that may change this task's work was started, with no sandbox or in it. */
  readonly started: (id: string, as: RanAs) => void;
  /** Whether a sandboxed one was, for this work or any that bears on it (`shared`), which holds for good: its checkout can
   *  hold what that one wrote. So too where a worker was started and the row does not say how, or a row cannot be read. */
  readonly ranSandboxed: (id: string, but?: ReadonlySet<string>) => boolean;
  /** What the checks of all of this work run with, asked at each run: open only where every task in it, beside it, or filed
   *  for it is the person's own and was worked on by no sandboxed worker. */
  readonly sharedRun: (ids: readonly string[]) => SharedRun;
};
/** This daemon, by the mark it leaves on work that words are on their way to. */
const LIFE = randomUUID();
/** Whether words were on their way as an earlier daemon ended: nothing can say now that they were refused. */
const leftComing = (facts: OriginFacts | undefined): boolean => facts?.coming !== undefined && facts.coming !== LIFE;
/** What another sender's words to a row change. An agent's own session is in the sandbox either way. */
const changing = (row: Kept | null | undefined): string => (row?.origin?.kind === 'room' ? 'work filed for it' : 'what comes of it');

/** **Whose work it is, read to its root.** Work of any other root — an issue, a pull request's comment, a schedule, a line of
 *  another's — is not the person's, and neither is work whose origin is not known, work another sender said something to
 *  (`others`), or any part of a goal that holds such work. `row`, `tasks`: null where they cannot be read. `keep`:
 *  whether that somebody else spoke to it is kept with the row. `coming`, `refused`: such words are on their way to it, and it took none of
 *  them, kept too, so a daemon that stops in between leaves it nobody's. `say`: hears it once, as the person reads it. `moves`:
 *  puts running work that is no longer theirs in the sandbox, answering what it moved of the work the words were for; each row is told by it (`workers/sandbox-move.ts`). Its `left` hears of such work once the words are
 *  recorded, to stop what an open session of it left running. */
export const ownWork = (o: { readonly row: (id: string) => Kept | null | undefined; readonly tasks: (goalId: string) => readonly string[] | null; readonly keep: (id: string) => boolean; readonly coming: (id: string) => boolean; readonly refused: (id: string) => void; readonly say: (id: string, line: string) => void; readonly moves?: { readonly input: (on: string, why: (taskId: string, how: 'on' | 'again') => string) => readonly string[]; readonly left: (on: string) => void } | undefined; /** What `OriginStore.terminalOf` holds for a row. */ readonly terminal: (id: string) => TerminalEnvironment | undefined; /** `OriginStore.filedFor`, null where it cannot be read. */ readonly filedFor: (id: string) => readonly string[] | null; /** Keeps with the row how a worker of it was started: whether that was kept. */ readonly ran: (id: string, as: RanAs) => boolean }): OwnWork => {
  const whys = new Map<string, string>();
  /** Work words are on their way to: nobody's until it is known. */
  const unsure: string[] = [];
  /** Work that took another's words which its row does not say: they could not be kept with it, or it cannot be read. */
  const lost = new Set<string>();
  /** Work marked `coming` here, where `unsure` says how it stands: any other mark is another daemon's or another front's. */
  const marked = new Set<string>();
  /** The goal it is or is part of, and that goal's tasks. */
  const beside = (id: string): readonly string[] | null => {
    const goal = isGoalId(id) ? id : o.row(id)?.goalId ?? '', tasks = goal === '' ? [] : o.tasks(goal);
    return tasks === null || goal === '' ? tasks : [goal, ...tasks];
  };
  /** Whether another sender's words reached it, or may have. */
  const spokenTo = (id: string, facts: OriginFacts | undefined): boolean => facts?.others === true || (facts?.coming !== undefined && !marked.has(id));
  /** Whether every root a row leads back to is one of `is.root`, with no row on the way that `is.not`. */
  const leadsTo = (is: { /** What a row answers that cannot be read, which is null, or whose origin is not known. */ readonly unknown: (id: string, row: Kept | null | undefined) => boolean; readonly root: (origin: Origin) => boolean; readonly not: (id: string, facts: OriginFacts | undefined) => boolean }): ((id: string) => boolean) => {
    const root = (id: string, seen: ReadonlySet<string>): boolean => {
      if (seen.has(id)) return false;
      const row = id === '' ? undefined : o.row(id), origin = row?.origin;
      if (origin === undefined) return is.unknown(id, row);
      if (is.not(id, origin.facts)) return false;
      return FOR_WORK.has(origin.kind) ? root(origin.ref, new Set([...seen, id])) : is.root(origin);
    };
    // A chain that has a root ends there, so the work each row was filed for is followed no further than it.
    const all = (id: string): boolean => {
      const origin = o.row(id)?.origin;
      return root(id, new Set()) && (beside(id)?.every((each) => root(each, new Set())) ?? is.unknown(id, null)) && (origin === undefined || !FOR_WORK.has(origin.kind) || all(origin.ref));
    };
    return all;
  };
  const traced = leadsTo({ unknown: () => false, root: begun, not: (id, facts) => lost.has(id) || unsure.includes(id) || spokenTo(id, facts) });
  const ownContext = leadsTo({ unknown: (_id, row) => row === null, root: (origin) => begun(origin) && origin.facts?.mayOpen === true, not: (id, facts) => lost.has(id) || facts?.others === true });
  const alone = leadsTo({ unknown: (id) => !lost.has(id), root: begun, not: (id, facts) => lost.has(id) || facts?.others === true || leftComing(facts) });
  /** A piece of work, then what each was filed for, as far back as the rows say. */
  const chain = (id: string, seen: readonly string[] = []): readonly string[] => {
    if (id === '' || seen.includes(id)) return seen;
    const origin = o.row(id)?.origin, read = [...seen, id];
    return origin !== undefined && FOR_WORK.has(origin.kind) ? chain(origin.ref, read) : read;
  };
  /** All the work whose rows `traced` of a piece of work reads. */
  const rests = (id: string): readonly string[] => chain(id).flatMap((each) => [each, ...(beside(each) ?? [])]).flatMap((one) => chain(one));
  const restsOn = (id: string, on: string): boolean => o.row(id) !== undefined && rests(id).includes(on);
  const fromPhone = (id: string): boolean => chain(id).some((each) => { const origin = o.row(each)?.origin; return origin?.kind === 'phone' || origin?.facts?.phone === true; });
  const goalOf = (id: string): string => (isGoalId(id) ? '' : o.row(id)?.goalId ?? '');
  const sender = (from: Speaker): string => SPOKE[from] ?? 'somebody but you';
  /** What a task whose worker is moved is told: the one spoken to, and one beside it. */
  const movedBy = (from: Speaker, id: string) => (taskId: string, how: 'on' | 'again'): string => {
    const goal = goalOf(id);
    if (how === 'again') return `words${taskId === id ? '' : ` for ${workLabel(id)}`} came from ${sender(from)}, so this starts again: what its session left running without the sandbox is stopped first`;
    return taskId === id ? `words came from ${sender(from)}, so it goes on in the sandbox${goal === '' ? '' : `, and so does the rest of ${goal}`}` : `words for ${workLabel(id)} came from ${sender(from)}, so this goes on in the sandbox too`;
  };
  const terminalOf = (ids: readonly string[]): TerminalEnvironment | undefined => {
    const [first, ...rest] = ids.map((id) => (traced(id) ? o.terminal(chain(id).at(-1) ?? id) : undefined));
    return first !== undefined && rest.every((each) => each?.sameAs(first) === true) ? first : undefined;
  };
  /** Tasks a sandboxed worker was started on here, whether or not their rows could say so. */
  const boxed = new Set<string>();
  /** Those whose row could not say so yet, tried again at the next start of any: a restart forgets `boxed`. */
  const unsaved = new Set<string>();
  /** This work and all that bears on it: each goal's tasks, what each was filed for, and what was filed for each. Null where
   *  any of that cannot be read. */
  const withAll = (ids: readonly string[]): readonly string[] | null => {
    const all = new Set(ids);
    for (const id of all) {
      const near = beside(id), filed = o.filedFor(id);
      if (o.row(id) === null || near === null || filed === null) return null;
      for (const each of [...near, ...chain(id), ...filed]) all.add(each);
    }
    return [...all];
  };
  /** Whether no sandboxed worker changed this work. A goal, a review and an answer change none; a task none was started on
   *  has none yet. */
  const ranOpen = (id: string): boolean => {
    const row = o.row(id);
    if (row === undefined || row === null || boxed.has(id)) return false;
    return isGoalId(id) || changesNone(row) || (row.origin?.facts?.open ?? (row.branch ?? null) === null);
  };
  const sharedRun = (ids: readonly string[]): SharedRun => {
    const all = ids.length === 0 ? null : withAll(ids);
    if (all?.every(traced) !== true) return null;
    if (!all.every((id) => ownContext(id) && ranOpen(id))) return all.some((id) => !boxed.has(id) && o.row(id)?.origin?.facts?.open === true) ? { boxed: MIXED } : null;
    const terminal = terminalOf(all);
    return terminal === undefined ? { boxed: NOT_HELD } : { terminal };
  };
  const started: OwnWork['started'] = (id, as) => {
    if (as === 'sandboxed') boxed.add(id);
    for (const each of unsaved) if (o.ran(each, 'sandboxed')) unsaved.delete(each);
    // An open start that is not kept leaves a row that says nothing, which counts as the sandbox.
    if (!o.ran(id, as) && as === 'sandboxed') unsaved.add(id);
  };
  const taken = (from: Speaker, id: string, moved: readonly string[]): void => {
    const theirs = traced(id), goal = goalOf(id), why = `took words from ${sender(from)}`;
    // Kept or not, a row that cannot be read does not say so.
    if (!o.keep(id) || o.row(id) === null) lost.add(id);
    o.moves?.left(id);
    if (!theirs) return;
    whys.set(id, `${workLabel(id)} ${why}`);
    if (!moved.includes(id)) o.say(id, `${why}, so ${changing(o.row(id))}${goal === '' ? '' : ` and of ${goal}`} runs in the sandbox`);
  };
  const heard = (from: Speaker): Heard => (named, then) => {
    const id = named.replace(/^#/u, '');
    // By its id alone: a front hears words for work of a repo whose rows it cannot read.
    if (!unsure.includes(id) && !lost.has(id)) {
      if (!o.coming(id)) return err(`the words for ${workLabel(id)} could not be recorded as another sender’s; they were not passed on`);
      marked.add(id);
    }
    unsure.push(id);
    // Before the words are passed on, so no worker open on this work, or on work beside it, is there to read them.
    // Once a worker moved, words the work then refused count as taken: the move is what refuses an answer to its prompt. That is
    // recorded first, as the program that starts next reads it.
    const settle = (): void => { unsure.splice(unsure.indexOf(id), 1); }, moved = o.moves?.input(id, movedBy(from, id)) ?? [], moves = moved.length > 0;
    if (moves) { settle(); taken(from, id, moved); }
    const over = (end: 'took' | 'refused'): void => { if (moves) return; settle(); if (end === 'took') taken(from, id, moved); else if (!unsure.includes(id) && !lost.has(id) && marked.delete(id)) o.refused(id); };
    // One that throws may have reached the work, so its words count as taken.
    const told = attempt(then);
    if (!told.ok) { over('took'); throw told.error; }
    const said = told.value, ended = (r: Said): void => { over(r.ok ? 'took' : 'refused'); };
    if (said instanceof Promise) void said.then(ended, () => { over('took'); }); else ended(said);
    return said;
  };
  return { asPerson: ranAsPerson, asPersonIn, fromPhone, traced, shared: (id) => !alone(id), restsOn, ownContext, heard, terminalOf, started, ranSandboxed: (id, but) => withAll([id])?.every((each) => but?.has(each) === true || ranOpen(each)) !== true, sharedRun, why: (id) => [id, ...(beside(id) ?? [])].flatMap((each) => whys.get(each) ?? [])[0] };
};

type Work = 'task' | 'goal';
const TABLES: Readonly<Record<Work, string>> = { task: 'tasks', goal: 'goals' };

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS work_origins (work TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, facts TEXT NOT NULL DEFAULT \'\', PRIMARY KEY (work, id))',
  'CREATE INDEX IF NOT EXISTS work_origins_ref ON work_origins (ref)',
];
/** The table, made on a writable open before any row is read through it. The first version of it held no facts: the
 *  column and what the rows before it say come together, under the write lock, so two openers never both add it. */
export const originSchema = (db: Db): void => {
  if (hasFacts(db)) return;
  schemaChange(db, () => {
    if (hasFacts(db)) return;
    db.exec(SCHEMA.join(';'));
    if (!hasFacts(db)) db.exec("ALTER TABLE work_origins ADD COLUMN facts TEXT NOT NULL DEFAULT ''");
    factsFromBriefs(db);
  });
};

/** The lines Briefy itself ended a brief with before facts were kept, each with the doors that wrote it. */
const OLD_LINES: readonly { readonly like: string; readonly line: RegExp; readonly from: (kind: unknown) => boolean; readonly facts: (m: RegExpExecArray) => OriginFacts }[] = [
  { like: '%Race r% · attempt %', line: /^Race r\d+ · attempt \d+ of (\d+) · (\S+)$/mu, from: (kind) => kind === 'race', facts: (m) => ({ attempts: Number(m[1]), by: m[2] ?? '' }) },
  { like: '%Conflicting paths: %', line: /^Conflicting paths: (.+)\.$/mu, from: (kind) => kind === 'merge-fix', facts: (m) => ({ files: (m[1] ?? '').split(', ') }) },
  { like: '%Carries on task #%', line: /^Carries on task #(\d+)\b/mu, from: (kind) => kind === 'goal' || kind === null, facts: (m) => ({ carries: m[1] ?? '' }) },
];
/** Read once, as the column is made: a race or a goal under way settles by its facts alone from then on. */
const factsFromBriefs = (db: Db): void => {
  const keep = db.prepare("INSERT INTO work_origins (work, id, at, kind, ref, facts) VALUES ('task', ?, ?, 'goal', ?, ?) ON CONFLICT (work, id) DO UPDATE SET facts = excluded.facts WHERE at = excluded.at");
  for (const { like, line, from, facts } of OLD_LINES) {
    const rows = db.prepare("SELECT t.id, t.at, t.goal_id, t.brief, o.kind FROM tasks t LEFT JOIN work_origins o ON o.work = 'task' AND o.id = t.id AND o.at = t.at WHERE t.brief LIKE ?").all(like);
    for (const r of rows) {
      const m = from(r['kind'] ?? null) ? line.exec(String(r['brief'])) : null;
      if (m !== null) keep.run(String(r['id']), Number(r['at']), typeof r['goal_id'] === 'string' ? r['goal_id'] : '', JSON.stringify(facts(m)));
    }
  }
};
const hasFacts = (db: Db): boolean => db.prepare('PRAGMA table_info(work_origins)').all().some((c) => c['name'] === 'facts');

/** A store only read, last written before the table was made, holds none: every row there reads as unknown. */
const kept = (db: Db): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'work_origins'").get() !== undefined;

/** One row and its origin's columns. The creation stamp is compared, so an id filed again never reads the origin
 *  of the row it replaced. `also`: one more column, read of `w`. */
export const selectWithOrigin = (db: Db, work: Work, also = ''): string =>
  kept(db)
    ? `SELECT w.rowid AS rid, w.*, o.kind AS origin_kind, o.ref AS origin_ref, ${hasFacts(db) ? 'o.facts' : "''"} AS origin_facts${also === '' ? '' : `, ${also}`} FROM ${TABLES[work]} w LEFT JOIN work_origins o ON o.work = '${work}' AND o.id = w.id AND o.at = w.at`
    : `SELECT w.rowid AS rid, w.*${also === '' ? '' : `, ${also}`} FROM ${TABLES[work]} w`;

/** The facts kept with an origin; absent where none were kept, or none this version can read. */
const factsIn = (kept: unknown): Pick<Origin, 'facts'> => {
  const read = typeof kept !== 'string' || kept === '' ? null : attempt(() => factsSchema.parse(JSON.parse(kept)));
  return read?.ok === true ? { facts: read.value } : {};
};

/** The origin a row was filed with; absent where none was kept, or where a later Briefy named a door this one does not know. */
export const originIn = (row: Record<string, unknown>): { readonly origin?: Origin } => {
  const kind = ORIGIN_KINDS.find((k) => k === row['origin_kind']);
  return kind === undefined ? {} : { origin: { kind, ref: typeof row['origin_ref'] === 'string' ? row['origin_ref'] : '', ...factsIn(row['origin_facts']) } };
};

export type OriginWriter = {
  /** Kept in the transaction that files the row, read off the row's own creation stamp; a row filed with none keeps none. */
  readonly keep: (work: Work, id: string, origin: Origin | undefined) => void;
  readonly forget: (work: Work, id: string) => void;
  /** The row is gone: what memory alone held for it goes too. */
  readonly release: (id: string) => void;
  readonly others: (id: string) => void;
  readonly coming: (id: string) => void;
  readonly refused: (id: string) => void;
  readonly opened: (id: string) => void;
  readonly ended: (id: string) => void;
  /** The ids of everything a line's turn filed: its tasks, then its goals. */
  readonly from: (ref: string) => readonly string[];
  readonly ran: (id: string, as: RanAs) => void;
  readonly filedFor: (id: string) => readonly string[];
};

/** The terminal environment each row was filed with, by its id, for every reader of one open store. */
const terminals = new WeakMap<Db, Map<string, TerminalEnvironment>>();
const terminalsIn = (db: Db): Map<string, TerminalEnvironment> => {
  const held = terminals.get(db) ?? new Map<string, TerminalEnvironment>();
  terminals.set(db, held);
  return held;
};

export const originWriter = (db: Db): OriginWriter => {
  const has = kept(db), held = terminalsIn(db);
  // A store only read may hold a table from before its facts: nothing is written there.
  const st = has && hasFacts(db) ? {
    task: db.prepare("INSERT INTO work_origins (work, id, at, kind, ref, facts) SELECT 'task', id, at, ?, ?, ? FROM tasks WHERE id = ? ON CONFLICT (work, id) DO UPDATE SET at = excluded.at, kind = excluded.kind, ref = excluded.ref, facts = excluded.facts"),
    goal: db.prepare("INSERT INTO work_origins (work, id, at, kind, ref, facts) SELECT 'goal', id, at, ?, ?, ? FROM goals WHERE id = ? ON CONFLICT (work, id) DO UPDATE SET at = excluded.at, kind = excluded.kind, ref = excluded.ref, facts = excluded.facts"),
    forget: db.prepare('DELETE FROM work_origins WHERE work = ? AND id = ?'),
    others: db.prepare("UPDATE work_origins SET facts = json_remove(json_set(CASE facts WHEN '' THEN '{}' ELSE facts END, '$.others', json('true')), '$.coming') WHERE id = ?"),
    // A row marked already waits on words of another front's or of a daemon that stopped, which may have been taken: it is settled as if they were.
    coming: db.prepare("UPDATE work_origins SET facts = CASE WHEN facts = '' THEN json_object('coming', ?1) WHEN json_extract(facts, '$.coming') IS NULL THEN json_set(facts, '$.coming', ?1) ELSE json_set(facts, '$.others', json('true')) END WHERE id = ?2 RETURNING json_extract(facts, '$.others') AS others"),
    // How this start runs is not known until its holder has said, so what an earlier one kept no longer says that all of them ran open.
    opened: db.prepare("UPDATE work_origins SET facts = json_set(CASE WHEN facts = '' THEN '{}' WHEN json_extract(facts, '$.open') THEN json_remove(facts, '$.open') ELSE facts END, '$.opened', json('true')) WHERE work = 'task' AND id = ?"),
    ended: db.prepare("UPDATE work_origins SET facts = COALESCE(NULLIF(json_remove(facts, '$.opened'), '{}'), '') WHERE work = 'task' AND id = ? AND facts <> ''"),
    // A sandboxed start wins for good, whichever came first.
    sandboxed: db.prepare("UPDATE work_origins SET facts = json_set(CASE facts WHEN '' THEN '{}' ELSE facts END, '$.open', json('false')) WHERE id = ?"),
    open: db.prepare("UPDATE work_origins SET facts = json_insert(CASE facts WHEN '' THEN '{}' ELSE facts END, '$.open', json('true')) WHERE id = ?"),
    refused: db.prepare("UPDATE work_origins SET facts = COALESCE(NULLIF(json_remove(facts, '$.coming'), '{}'), '') WHERE id = ? AND facts <> ''"),
  } : null;
  const byRef = has ? db.prepare(`SELECT work, id FROM work_origins WHERE ref = ? AND kind IN (${LINE_KINDS.map((k) => `'${k}'`).join(', ')}) ORDER BY at`) : null;
  const forWork = has ? db.prepare(`SELECT id FROM work_origins WHERE ref = ? AND kind IN (${[...FOR_WORK].map((k) => `'${k}'`).join(', ')})`) : null;
  return {
    keep: (work, id, origin) => {
      // Cleared first: an id whose filing was rolled back is given to the next row.
      held.delete(id);
      if (origin === undefined) return;
      if (st === null) throw new Error('this store is open for reading: nothing is filed in it');
      if (Number(st[work].run(origin.kind, origin.ref, origin.facts === undefined ? '' : JSON.stringify(origin.facts), id).changes) !== 1) throw new Error(`the origin of ${work} ${id} was not kept`);
      if (origin.terminal !== undefined) held.set(id, origin.terminal);
    },
    forget: (work, id) => { st?.forget.run(work, id); },
    release: (id) => { held.delete(id); },
    // A row with no origin kept is nobody's already.
    // Work another sender spoke to is never the person's alone again, so nothing asks for its terminal any more.
    others: (id) => { st?.others.run(id); held.delete(id); },
    coming: (id) => { if (Boolean(st?.coming.get(LIFE, id)?.['others'])) held.delete(id); },
    refused: (id) => { st?.refused.run(id); },
    opened: (id) => { if (Number(st?.opened.run(id).changes) !== 1) throw new Error(`the session of task ${id} was not recorded`); },
    ended: (id) => { st?.ended.run(id); },
    from: (ref) => {
      const rows = ref === '' || byRef === null ? [] : byRef.all(ref);
      const of = (work: Work): string[] => rows.filter((r) => r['work'] === work).map((r) => String(r['id']));
      return [...of('task'), ...of('goal')];
    },
    ran: (id, as) => { st?.[as].run(id); },
    filedFor: (id) => (forWork?.all(id) ?? []).map((r) => String(r['id'])),
  };
};

export type OriginStore = {
  /** The ids of the tasks and goals a line's turn filed, by that turn's id (`LINE_KINDS`). */
  readonly workFrom: (ref: string) => Result<readonly string[], Error>;
  /** A task or a goal somebody but the person at this machine said something to (`OriginFacts.others`). */
  readonly heardOthers: (id: string) => Result<void, Error>;
  /** Their words are on the way to it (`OriginFacts.coming`)… */
  readonly othersComing: (id: string) => Result<void, Error>;
  /** …and it took none of them. */
  readonly othersRefused: (id: string) => Result<void, Error>;
  /** A session of this task is about to be asked for with no sandbox (`OriginFacts.opened`)… */
  readonly sessionOpens: (id: string) => Result<void, Error>;
  /** …nothing of it runs any more… */
  readonly sessionEnded: (id: string) => Result<void, Error>;
  /** …and the tasks where something of one may. */
  readonly sessionsOpened: () => Result<ReadonlySet<string>, Error>;
  /** The terminal environment the row itself was filed with, held in memory since; whose work it is now is `ownWork`'s to say. */
  readonly terminalOf: (id: string) => TerminalEnvironment | undefined;
  /** A worker that may change this task's work was started, with no sandbox or in it (`OriginFacts.open`). */
  readonly taskRan: (id: string, as: RanAs) => Result<void, Error>;
  /** The work filed for this one (`FOR_WORK`). */
  readonly filedFor: (id: string) => Result<readonly string[], Error>;
};
export const originStore = (db: Db): OriginStore => {
  const origins = originWriter(db);
  return { workFrom: (ref) => attempt(() => origins.from(ref)), heardOthers: (id) => attempt(() => { origins.others(id); }), othersComing: (id) => attempt(() => { origins.coming(id); }), othersRefused: (id) => attempt(() => { origins.refused(id); }), sessionOpens: (id) => attempt(() => { origins.opened(id); }), sessionEnded: (id) => attempt(() => { origins.ended(id); }),
    sessionsOpened: () => attempt(() => new Set((hasFacts(db) ? db.prepare("SELECT id FROM work_origins WHERE work = 'task' AND facts <> '' AND json_extract(facts, '$.opened') IS NOT NULL").all() : []).map((r) => String(r['id'])))), terminalOf: (id) => terminalsIn(db).get(id), taskRan: (id, as) => attempt(() => { origins.ran(id, as); }), filedFor: (id) => attempt(() => origins.filedFor(id)) };
};
