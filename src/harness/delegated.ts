// The one door a task is filed through: the composer's `+` line and a `delegate:` line come here from `front.ts`, the
// model's `delegate` tool through `ToolContext.file`, so each gets the same intent, hash and contract.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { EventBus } from '../core/events.js';
import { withoutCancellation } from '../core/abort.js';
import { hashOf } from '../core/prefix.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import type { Plan } from '../core/goal.js';
import { ackOf, briefLine, compileIntent, structuredIntent, type Intent, type Mode } from '../core/intent.js';
import { ASKS_FIRST, ownDial } from '../core/profile.js';
import { paidCard, stopsIt } from './openings.js';
import type { IssueRef, Origin, Store } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import type { Asker } from './ask.js';
import type { MadeAt, Offer } from './offer-init.js';
import { takenInto, type Copy } from './project-files.js';
import { briefyMade, lineUndone, madeNamed, madeNames } from './made-project.js';
import { finderWords, newProjectName } from '../core/project-place.js';
import { repoKey } from '../core/same-path.js';
import { inForce } from './shadow.js';
import { declaredChecks } from './checks.js';
import { WAITS_FOR_START } from '../core/words.js';
import { alreadyFiled, fileTask } from './identity.js';
import { taskRows, taskIn, goalIn } from '../memory/store.js';
import { commitsSeparate } from '../memory/task-filing.js';
import { landingSaid, wayFor } from './merge-way.js';
import { compileMemory } from '../memory/compile.js';
import { dependencyGoal } from './goal-stack.js';
import { ensureCommitIdentity, gitIn, IDENTITY_FAILED } from '../workers/worktree.js';
import { preparing } from './preparing.js';
import { CANCELLED } from './dispatch.js'; import type { Off } from '../core/cut-off.js';

/** What filing needs of the front: the repo, its store and bus, the runner, the asker for a plan card, and the
 *  offer to make a bare folder a repo. */
export type Filing = {
  readonly parentRequest?: RequestIdentity;
  /** **The turn's stop** (`front-grow.ts growingDoor`): stopped before its row is written, the line is not filed and the
   *  call answers `tool call cancelled` — the "nothing came of it" its stop line says (walk 7: Esc while the folder became
   *  a repo said so, and the filing went on and filed #7). A copy-in a card went on with is the card's (`cards`). */
  readonly stopped?: () => boolean; /** Why it is not filed, a card's too. */ readonly off?: Off | undefined;
  readonly cwd: string;
  readonly repo: string;
  readonly store: Store;
  readonly bus: EventBus;
  readonly tasks: TaskControls;
  readonly asker: Asker;
  readonly offer: Offer;
  /** **Where a filing whose setup outlives its answer says how setup ended** (front-door E1): the `+` and `say --task`
   *  door's, answered once the row exists (`preparing.ts`). Absent — the chat's delegate, the daemon's own filings —
   *  the answer waits for setup, as it always has. */
  readonly news?: (line: string) => Promise<void> | void;
  /** **The same door once the folder is a repo** (item 17): a filing that raised the git card and was answered yes waits
   *  on the folder's growth (`boot.ts grow`) and files again here — the same line, in the same turn. Its stop ends the wait
   *  as `tool call cancelled`, nothing filed; a growth that failed says why. Absent, the birth is said and nothing more. */
  readonly moved?: () => Promise<Result<Filing, string>>;
  /** **The daemon's door into another folder** (`boot.ts Shared.fileIn`): a line a project was made for — or taken to — is
   *  filed there, in the same call (`filedThere`). Absent — a test, an eval — and it is said, never filed. */
  readonly fileIn?: FileIn;
};

/** That door: the folder's own filing of a line, answered as it answers. */
export type FileIn = (folder: string, line: string, said: Said) => Promise<string>;
export const NO_DOOR = 'not filed: Briefy has no door into that folder here';

/** The row's own line for something worth saying about a task that is not an error: a parked task that has not
 *  started, or a fact about its checks. */
type Tell = 'no-start' | 'declared';
/** Said on the row, for the next client, and on the bus, for the one that is open. A `no-start` carries its reason twice:
 *  `detail` is the row's line, and `why` is what the room asks for before it draws one at all (`ui/forms.ts`). */
const saidOnRow = (o: Filing, taskId: string, why: string, tell: Tell = 'no-start'): void => {
  o.store.updateTask(taskId, { lastAction: why });
  o.bus.emit({ type: 'task.alert', taskId, kind: tell, detail: why, ...(tell === 'no-start' ? { why } : {}) });
};

/** What a filed task forks with: the commit it must start from. */
type Fork = { readonly start: { readonly from?: string } };

type Filed = { readonly id: string; readonly input: string; readonly line: string };

const rowState = (o: Filing, id: string): string | undefined => taskRows(o.store).find((r) => r.id === id)?.state;

/** **Money is yours**: work the chat chose, whose first worker bills a key per call, starts only from your answer below
 *  full-auto; everything else starts at once, its ack naming `/kill`. A stop withdraws the card, and a task stopped or
 *  started another way while it was being set up raises none. */
const paidFork = (o: Filing, intent: Intent, task: Filed, fork: Fork): string => {
  const now = rowState(o, task.id);
  if (now !== undefined && now !== 'queued') return `task #${task.id} ${now === 'running' ? 'has already started' : 'was stopped before it started'} — nothing is waiting on you`;
  // Started another way (`/resume`): the card comes down, so the running task is not read as waiting on it.
  const started = new AbortController();
  const off = o.bus.subscribe((e) => {
    if (e.type === 'task.started' && e.taskId === task.id) started.abort();
  });
  const asked = o.asker.ask(paidCard(task.id, intent), ['start', 'not yet'], { taskId: task.id, kind: 'plan', stopsWithTask: true, signal: started.signal });
  void asked.then((answer) => {
    off();
    if (answer !== 'start') return;
    // The card stays open until it is answered, and `/resume` can start the same task in the meantime — two
    // workers on one worktree, with the first lease lost (R20 review). The row is the record of what happened.
    const state = rowState(o, task.id);
    if (state !== undefined && state !== 'queued') return;
    startFork(o, intent, task, fork);
  });
  return waiting(o, intent, task);
};

/** **Work the chat chose, waiting on its card**: the one way to start it, and it is on screen, so the row and the chat
 *  say only that it waits. */
const waiting = (o: Filing, intent: Intent, task: Filed): string => {
  saidOnRow(o, task.id, WAITS_FOR_START);
  return `→ ${intent.mode} #${task.id} · ${WAITS_FOR_START} on its card`;
};

/** Whether a task that may run with no sandbox asks where the dial would not: the user has not set it here (`core/profile.ts ownDial`). */
const asksFirst = (o: Filing, id: string): boolean => {
  const dial = o.tasks.profile();
  return ownDial(dial, { here: o.tasks.dialledHere() }) !== dial && taskIn(o.store, id)?.origin?.facts?.mayOpen === true;
};

/** Every dial, plan and manual included (the owner, 2026-11-30): the task starts now — its ack ends with the one
 *  command that always stops it. */
const startFork = (o: Filing, intent: Intent, task: Filed, fork: Fork): string => {
  const asks = asksFirst(o, task.id);
  if (asks) saidOnRow(o, task.id, ASKS_FIRST, 'declared');
  o.tasks.start(task.id, task.line, intent.mode, fork.start);
  return `${ackOf(intent, { said: task.input, id: task.id })} · ${stopsIt(task.id)}${asks ? `\n${ASKS_FIRST}` : ''}`;
};

/** Filed but deliberately not running yet: the reason a row waits belongs on the row, not only in the
 *  conversation (AUDIT §2, M11.5) — one shape for "not started", not a second one per reason. */
const parked = (o: Filing, intent: Intent, task: { readonly id: string; readonly input: string }, why: string): string => {
  saidOnRow(o, task.id, why);
  return `${ackOf(intent, { said: task.input, id: task.id })}\n${why}`;
};

/** The contract a task is judged by is read at the commit it forks from, never from the branch (`checks.ts`), so a worker
 *  cannot supply it from inside its own task. **Nothing declared is said, never written**: no card and no commit, the row
 *  saying how to declare checks. Only a declaration that does not parse parks the task. */
const contracted = async (o: Filing, taskId: string): Promise<Result<Fork['start'], string>> => {
  const checks = await declaredChecks(o.cwd, '');
  if (checks.source === 'malformed') return err(`${checks.note}: fix it and commit it`);
  if (checks.source === 'none') saidOnRow(o, taskId, checks.note, 'declared');
  const identity = await ensureCommitIdentity(o.cwd);
  return identity.ok ? ok({}) : err(`${IDENTITY_FAILED}: ${identity.error.message}`);
};

/** The folder became a repo under this filing — the card answered yes, born unasked at full-auto, or found born (the
 *  offer's `''`, T32) — and what its birth said, which goes after the ack of the line filed again on it. */
type Born = { readonly born: string };
/** What a filing under a line already taken back with `^Z` answers: nothing filed. */
const TAKEN_BACK = 'nothing was filed: the person took this line back with ^Z, so its work is stopped. Say so; do not call delegate again for this line';
/** Said where no door files again (`moved` absent): the birth, and that the line has to be sent once more. */
const SEND_AGAIN = 'this folder is a repo now — send the line again to file it there';

/** The words a filing reads for the files dropped: the owner's line first — what goes again in a project made for it —
 *  then the brief, where it says more. */
const wordsOf = (input: string, said: Said): readonly string[] => (said.owner === undefined || said.owner === input ? [input] : [said.owner, input]);

/** The call a card names, where its long copy says how far it is, and who sent the line when no terminal did. */
const callOf = (said: Said): { readonly callId?: string; readonly progress?: (text: string) => void; readonly from?: string; readonly own?: true; readonly atMachine?: true } => ({ ...(said.origin.facts?.ranAsPerson === true ? { own: true } : {}), ...(said.callId === undefined ? {} : { callId: said.callId }), ...(said.progress === undefined ? {} : { progress: said.progress }), ...(said.from === undefined ? {} : { from: said.from }), ...(said.atMachine === true ? { atMachine: true } : {}) });

/** What the offer for this folder settled on, or why it could not be raised. */
const offerSettled = async (o: Filing, how: Parameters<Offer>[1]): Promise<Result<string, string>> => {
  const raised = await o.offer(o.cwd, how);
  return raised.ok ? raised.value.settled : raised;
};

/** Nothing is filed on a folder git has never seen, for a worker needs a branch. Once it is a repo the line is filed
 *  again on it (`refiled`). A project made for the line is where it is filed (`filedThere`), and only a person's line asks
 *  for one: an issue or a schedule filing where no project lives is refused. */
const needsRepo = async (o: Filing, input: string, said: Said): Promise<string | Born> => {
  const told: { at: MadeAt | null } = { at: null };
  const settled = await offerSettled(o, { ...(said.person === true ? { words: wordsOf(input, said), made: (at: MadeAt) => { told.at = at; }, ...(said.line === undefined ? {} : { line: said.line.id }) } : {}), ...callOf(said) });
  if (!settled.ok) return settled.error;
  if (told.at !== null) return filedThere(o, told.at, { input, said }, settled.value);
  if (o.moved !== undefined) return { born: settled.value };
  return settled.value === '' ? SEND_AGAIN : `${settled.value} · ${SEND_AGAIN}`;
};

/** **The line filed in the project made for it** (the owner, 2026-11-30): in the same call, through the daemon's door into
 *  that folder, its ack first — the `+` tab reads the arrow — then what was made. The window that sent it moves there once
 *  it is filed (`repo.chosen`, `filed`), after its turn, with nothing sent again; a phone's line is filed too. Stopped
 *  before it filed, what was made for it is taken back, and nothing is filed. */
const filedThere = async (o: Filing, at: MadeAt, line: { readonly input: string; readonly said: Said }, made: string): Promise<string> => {
  if (o.stopped?.() === true) return `${CANCELLED} — ${await at.takeBack()}`;
  const ack = await (o.fileIn?.(at.folder, line.input, line.said) ?? Promise.resolve(NO_DOOR));
  if (ack.startsWith('→ ')) o.bus.emit({ type: 'repo.chosen', folder: at.folder, place: at.place, asked: hashOf(line.said.owner ?? line.input), filed: true });
  return `${ack}\n${made}`;
};

/** **The line filed again on the repo the folder became** (item 17), in the same call: the ack first — `+`'s tab reads
 *  the arrow — then the birth. The door it files on has no `moved` of its own, so a folder that is still no repo is said,
 *  never waited on twice. Stopped meanwhile, nothing is filed: the call says it was cancelled. */
const refiled = async (o: Filing, input: string, said: Said, { born }: Born): Promise<string> => {
  const moved = await (o.moved?.() ?? Promise.resolve(err(SEND_AGAIN)));
  if (!moved.ok) return moved.error === CANCELLED ? o.off?.() ?? CANCELLED : [born, moved.error].filter((line) => line !== '').join(' — ');
  const ack = await delegated(moved.value, input, said);
  return born === '' ? ack : `${ack}\n${born}`;
};

/** What the one who filed already decided: the delegate tool names a mode, lists the pieces of a goal, and hands its
 *  done-when and constraints as fields (row 4) — never prose the compiler re-splits. A mode nobody named is
 *  `implement`, never read off the words. */
export type Said = {
  /** The door this line came through and its turn, kept with every row it files (`memory/work-origin.ts`). */ readonly origin: Origin;
  /** Original owner words, carried by the filing door rather than recovered from its rewritten task. */
  readonly owner?: string;
  /** The tracker issue it is filed for, from the issue intake (`issues.ts`, `linear.ts`): kept with its row. */
  readonly issue?: IssueRef;
  /** The person asked for this work to be reviewed in depth (`delegate` `review`). */
  readonly review?: 'full';
  /** The person asked for the work to land as separate commits (`delegate` `commits`). */
  readonly commits?: 'separate';
  readonly mode?: Mode;
  /** The declared checks the work is to turn green, by name (`delegate` `checks`); a plan's are on its pieces. */
  readonly checks?: readonly string[];
  /** The pieces the chat listed for a line of several (its `delegate` `tasks`): two or more are a goal's linked tasks. */
  readonly plan?: Plan;
  readonly onGoal?: string;
  readonly dependsOn?: readonly string[];
  readonly spec?: { readonly doneWhen: readonly string[]; readonly constraints: readonly string[] };
  /** **The chat chose this work** (its `delegate` tool, `front.ts`): nobody typed it as a task. Below full-auto it waits on
   *  a card for your start only where its worker bills a key per call (`paidFork`). Your own task line, a goal's plan (its
   *  own card) and an automation (issues, schedules) never wait on this. */
  readonly waits?: boolean;
  /** **The line you sent** (`front.ts`): its turn's id and its words. Every task it files carries it on `task.created`, so
   *  `^Z` takes the whole line back in one confirm (`core/undo.ts`). Absent for the daemon's own filings. */
  readonly line?: { readonly id: string; readonly text: string };
  /** The front's call that filed it (`dispatch.ts forCall`): a card filing raises — the git card — names the call it
   *  holds up, so the call's row says it waits on you rather than that it runs (task row 100). */
  readonly callId?: string;
  /** Where that call says how far a long step is (`tool.progress`): a copy of dropped files from another disk. */
  readonly progress?: (text: string) => void;
  /** **A person's own line** (`front.ts`: the composer's `+` and the chat's `delegate`): the files they dropped into it are
   *  copied into the project, and where no project lives it starts one (`project-files.ts`, `offer-init.ts`). Never the
   *  daemon's own filings — an issue, a Linear ticket, a schedule, the supervisor — where nobody dropped anything. */
  readonly person?: true;
  /** Who sent that line when it was not a terminal's composer (`front-actions.ts lineFrom`: the phone, a script): no
   *  terminal moves into a project made for it, so the model is told the line was not sent again there. */
  readonly from?: string;
  /** The user typed it at this machine: a project made for it keeps the settings of the folder it was typed in. */
  readonly atMachine?: true;
  /** **Where the work belongs** (the delegate's `project`, piece 5 of the cards step): a project Briefy made, by name, or
   *  `new` for a project of its own — a line for another client typed in this one's folder — and `new: <name>` names its
   *  folder. Absent, it is filed here. */
  readonly project?: string;
};

/** Whether the line names the folder it was typed in, as whole words: then `new` is not for it. Quotes and case aside —
 *  never a part of a word (the read of #546: a project called "app" was named by every "application"). */
const namesHere = (line: string, folder: string): boolean => {
  // Home is no project, and a dropped file's `@path` names its folders, not the work.
  if (repoKey(folder) === repoKey(homedir())) return false;
  const words = (text: string): readonly string[] => text.toLowerCase().replace(/[’']/gu, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');
  const name = words(basename(folder)).join(' ');
  return name !== '' && ` ${words(line.replace(/(?<=^|\s)@\S+/gu, ' ')).join(' ')} `.includes(` ${name} `);
};

/** A project of its own for the line, made where it was typed, and the line filed there — the filer's choice, also where
 *  the line names this one: that is said beside the ack, never a refusal (the owner, 2026-12-05). Its folder is called
 *  what the chat named it (`new: <name>`, `project-place.ts newProjectName`), else by the day. */
const newProject = async (o: Filing, l: { readonly input: string; readonly said: Said; readonly here: Said; readonly typedIn: string }): Promise<string> => {
  const note = namesHere(l.said.owner ?? l.input, l.typedIn) ? `\nnote: the line names ${basename(l.typedIn)}, the project it was typed in` : '';
  const told: { at: MadeAt | null } = { at: null };
  const settled = await offerSettled(o, { anew: true, name: newProjectName(l.said.project ?? '') ?? '', words: wordsOf(l.input, l.said), made: (at: MadeAt) => { told.at = at; }, ...(l.said.line === undefined ? {} : { line: l.said.line.id }), ...callOf(l.said) });
  if (!settled.ok) return settled.error;
  return `${told.at === null ? settled.value : await filedThere(o, told.at, { input: l.input, said: l.here }, settled.value)}${note}`;
};

/** **The line filed in the project its delegate named** (piece 5): a project of its own for `new` (`new: <name>` names
 *  it), made as one where no project lives is, or one Briefy made before, by name — from anywhere, its drops copied in
 *  there. Null: here. */
const namedProject = async (o: Filing, input: string, said: Said): Promise<string | null> => {
  const { project, ...here } = said;
  if (project === undefined || said.person !== true) return null;
  const typedIn = o.repo === '' ? o.cwd : o.repo;
  if (newProjectName(project) !== null) return newProject(o, { input, said, here, typedIn });
  const folder = await madeNamed(o.store, project);
  if (folder === null) return project.trim().toLowerCase() === basename(typedIn).toLowerCase() ? null : `not filed: Briefy made no project called “${project}” — made so far: ${madeNames(o.store).join(', ') || 'none'}`;
  if (repoKey(folder) === repoKey(typedIn)) return null;
  const place = finderWords(folder, homedir());
  return filedThere(o, { folder, place, takeBack: () => Promise.resolve(`${place} stays: it was made before`) }, { input, said: here }, `filed in ${place}, a project made before`);
};

/** The compiled intent: the fields as fields where the delegate gave them (row 4), else the line read as typed. */
const intentOf = (input: string, said: Said): Intent => (said.spec === undefined ? compileIntent(input, said.mode) : structuredIntent({ task: input, ...said.spec, mode: said.mode }));

/** **A goal is the pieces the chat listed, never a guess at the words** (wave 7): two or more pieces are linked tasks on
 *  one goal; one piece, a composer's line or a `delegate:` line is one task, and its worker plans it. */
const isPlan = (said: Said): boolean => (said.plan?.tasks.length ?? 0) > 1;

/** Said on a `browse` task filed where no worker can be granted a page: it is filed all the same. */
export const NO_BROWSER_HERE = 'note: the brief needs a page and this machine grants no browser to a worker yet — `briefy setup browser` installs the one the daemon runs';

/** **HEAD, one read for every filing asking at once**: a burst of filings joins the read in flight, for each start of git
 *  holds the daemon's loop. None is kept past it, so a commit landed since is the next one's base. */
const heads = new Map<string, Promise<Result<string, Error>>>();
const headOf = (repo: string): Promise<Result<string, Error>> => {
  const asked = heads.get(repo) ?? gitIn(repo, ['rev-parse', 'HEAD']).finally(() => { heads.delete(repo); });
  heads.set(repo, asked);
  return asked;
};

/** **Files the line names from outside the project are copied in first** (Track 1, the owner 2026-11-29; with no card,
 *  2026-11-30), in a repo Briefy made, and committed — so the commit the task forks from has them, and the line and the
 *  brief name them by their place in the project, never where the originals live. In your own repo they are read where
 *  they are (`project-files.ts`). `carded`: the copy-in went ahead, so the rest of the filing is the copy's (`cards`). */
type Taken = { readonly input: string; readonly said: Said; readonly carded?: true };
const copiedFor = async (o: Filing, input: string, said: Said): Promise<Result<Taken, string>> => {
  if (said.person !== true) return ok({ input, said });
  const words = wordsOf(input, said);
  const heard = { carded: false };
  // The copies kept go on the project's stream with the line's key, so `^Z` on the line takes them back (`files.copied`).
  const copied = (commit: string, files: readonly Copy[]): void => { o.bus.emit({ type: 'files.copied', folder: o.repo, commit, files: [...files], ...(said.line === undefined ? {} : { line: said.line }) }); };
  const taken = await takenInto({ repo: o.repo, home: homedir(), asker: o.asker, made: briefyMade(o.store, o.repo), ...callOf(said), carded: () => { heard.carded = true; }, copied }, words);
  if (!taken.ok) return taken;
  return ok(namedIn(taken.value, { input, said, words: words.length }, heard));
};

/** The line and brief as the copy-in named them, its going ahead carried on. */
const namedIn = (named: readonly string[], line: { readonly input: string; readonly said: Said; readonly words: number }, heard: { readonly carded: boolean }): Taken => {
  const [owner = line.input, brief = owner] = named;
  const said = line.said.owner === undefined || line.said.owner === owner ? line.said : { ...line.said, owner };
  return { input: line.words === 1 ? owner : brief, said, ...(heard.carded ? { carded: true as const } : {}) };
};

/** **A filing its copy-in went on with is the copy's, not the turn's** (the review of 2026-11-29): a copy committed after its
 *  turn was stopped files the work it was made for. What follows a copy-in runs outside the stopped call. */
const cards = <T>(t: { readonly carded?: true }, work: () => T): T => (t.carded === true ? withoutCancellation(work) : work());

/** Where a filing lands: its goal's branch, else HEAD. */
const landsAt = (o: Filing, on: string | null, head: string): string => (on === null ? null : goalIn(o.store, on)?.branch) ?? head;
/** What refuses a check name the project does not declare where the work lands, or ''. */
const unknownChecks = async (o: Filing, said: Said, at: string): Promise<string> => {
  const asked = [said.checks, ...(said.plan?.tasks ?? []).map((t) => t.checks)].flatMap((names) => names ?? []);
  if (asked.length === 0) return '';
  const { checks, note } = await declaredChecks(o.repo, at), names = checks.map((c) => c.name);
  const unknown = asked.filter((name) => !names.includes(name));
  return unknown.length === 0 ? '' : `not filed: no declared check is named ${unknown.join(', ')} — ${names.length === 0 ? note : `the declared checks are ${names.join(', ')}`}`;
};

/** Whether the chat is told how the work lands: only of work it chose, where a piece of it writes files. */
const toldLanding = (said: Said): boolean => said.waits === true && (said.plan?.tasks.map((t) => t.mode) ?? [said.mode ?? 'implement']).includes('implement');

/** What is said beside the ack, or '': a page no worker can be granted, and to the chat, how the work will land and that no
 *  declared check will gate it. The row says that to the person, but only the ack reaches the chat, which tells them what the work lands on. */
const noteOf = async (o: Filing, said: Said, on: string | null, at: string): Promise<string> => {
  if (said.mode === 'browse') return (await o.tasks.capabilities()).browser ? '' : NO_BROWSER_HERE;
  if (!toldLanding(said)) return '';
  // Joined to a goal, it lands as that goal does, whose other tasks may have asked for separate commits.
  const asked = said.commits === 'separate' || on === null ? { separate: said.commits === 'separate' } : commitsSeparate(o.store, on);
  const [lands, { source, checks, note }] = await Promise.all([landingSaid(o.repo, { kind: isPlan(said) || on !== null ? 'goal' : 'task', ...asked }), declaredChecks(o.repo, at)]);
  return source === 'malformed' || checks.length > 0 ? lands : `${lands}\n${note}`;
};

/** What a filing reads before it writes anything: HEAD, the line read as an intent, the goal it joins, and what is said
 *  beside the ack. */
type Read = Taken & { readonly base: string; readonly intent: Intent; readonly on: string | null; readonly note: string };
/** What has to hold before anything is planned or filed: a commit to fork from, a goal's branch as much as a task's, and
 *  check names the project declares. */
const readFor = async (o: Filing, input: string, said: Said): Promise<Result<Read, string | Born>> => {
  if (o.repo === '') return err(await needsRepo(o, input, said));
  const first = await headOf(o.repo);
  if (!first.ok) return err(await needsRepo(o, input, said));
  const on = goalFor(o, said);
  if (!on.ok) return on;
  const unknown = await unknownChecks(o, said, landsAt(o, on.value, first.value));
  if (unknown !== '') return err(unknown);
  const taken = await copiedFor(o, input, said);
  if (!taken.ok) return taken;
  // Files named by their copies were committed just now, or before: HEAD read again is the task's base.
  const head = taken.value.input === input && taken.value.said === said ? first : await cards(taken.value, () => headOf(o.repo));
  if (!head.ok) return err(head.error.message);
  const note = await noteOf(o, said, on.value, landsAt(o, on.value, head.value));
  return ok({ base: head.value, ...taken.value, intent: intentOf(taken.value.input, taken.value.said), on: on.value, note });
};

/** The unmerged goal a task joins (`goal-stack.ts`): only the one the chat named, itself or through the tasks it depends
 *  on. `null`: it is a task of its own. */
const goalFor = (o: Filing, said: Said): Result<string | null, string> => {
  if (isPlan(said)) return (said.dependsOn ?? []).length > 0 ? err('not filed: depends_on belongs to a task on a shared goal branch; file this as one task on that goal') : ok(null);
  const after = dependencyGoal(o.store, said.onGoal, said.dependsOn ?? []);
  if (!after.ok) return err(`not filed: ${after.error}`);
  return ok(after.value === undefined || after.value === '' ? null : after.value);
};
const onGoal = (o: Filing, goalId: string, intent: Intent, { dependsOn = [], origin, checks, commits }: Said): string | (() => Promise<string>) => {
  const joined = o.tasks.join(goalId, briefLine(intent), intent.mode, { dependsOn, origin, commits, ...(checks === undefined ? {} : { mustPass: checks }), ...(o.parentRequest === undefined ? {} : { parentRequest: o.parentRequest }) });
  return joined.ok ? () => Promise.resolve(joined.value) : `not filed: ${joined.error}`;
};

/** Supplied fields join every goal, including a single-line ask, without rewriting layout or repeating passages. */
const goalBrief = (words: string, spec: Said['spec']): string =>
  [words, ...(spec?.constraints ?? []).filter((c) => !words.includes(c)).map((c) => `Constraint: ${c}`), ...(spec?.doneWhen ?? []).filter((d) => !words.includes(d)).map((d) => `Done when: ${d}`)].join('\n');

type Written = string | Promise<string> | (() => Promise<string>);
/** The row it writes — a goal, a join, or a task — and what follows it: a task's setup, then its ack. Plain words where
 *  nothing new was filed, so no note says how it lands. */
const written = (o: Filing, r: Read): Written => {
  const { input, said } = r;
  // The chat's pieces are a goal: its card decides (A1).
  const goal = isPlan(said) && said.plan !== undefined ? o.tasks.plan(goalBrief(input, said.spec), said.plan, said.owner, { origin: said.origin, ...(o.parentRequest === undefined ? {} : { parent: o.parentRequest }) }) : null;
  if (goal !== null) return goal.ok ? () => Promise.resolve(goal.value.ack) : goal.error;
  return r.on === null ? fileAlone(o, r) : onGoal(o, r.on, r.intent, said);
};

/** **File one line as a task and say what happened, in the ack's own words** — its reads beside every other filing's.
 *  Its place in line is taken as the line comes, before anything is awaited, so the board holds them in the order sent. */
export const delegated = async (o: Filing, input: string, said: Said): Promise<string> => {
  // **A line taken back stays taken back** (the review of 2026-11-30): its undo spends the whole line (`core/undo.ts`), so a
  // task its turn filed after it could never be taken back by `^Z`. Nothing more is filed under it, and the chat is told.
  if (said.line !== undefined && lineUndone(o.store, said.line.id)) return TAKEN_BACK;
  const there = await namedProject(o, input, said);
  if (there !== null) return there;
  const read = readFor(o, input, said);
  // A folder that is no repo is its own line: a card in one never holds another folder's filing.
  const next = await oneAtATime(`filing:${o.repo === '' ? o.cwd : o.repo}`, async () => {
    const r = await read;
    if (!r.ok) return r.error;
    // Asked before the stop, which a cut-off sets as well: the answer says why.
    const off = o.off?.() ?? null; if (off !== null) return off;
    if (r.value.carded !== true && o.stopped?.() === true) return CANCELLED;
    // After a copy-in, the row and its setup are the card's too (`cards`).
    const row = cards(r.value, () => written(o, r.value)), noted = (ack: string): string => (r.value.note === '' ? ack : `${ack}\n${r.value.note}`);
    return typeof row === 'function' ? (): Promise<string> => cards(r.value, row).then(noted) : row;
  });
  // Out of the bare folder's slot before filing again: the repo's filings queue on their own.
  if (typeof next === 'object') return refiled(o, input, said, next);
  return typeof next === 'string' ? next : next();
};

/** **The line the person typed, kept with the task the chat filed from it**: the chat's hand-over is its own reading, and
 *  a worker and its reviewer judge by the person's words. Only a person's line, and only where the brief is not it. */
const typedBy = (input: string, said: Said): { readonly owner?: string } => {
  const typed = said.person === true ? (said.owner ?? '').trim() : '';
  return typed === '' || typed === input.trim() ? {} : { owner: typed };
};

/** The task a line already is. The chat is told how that one lands, with its goal where it is part of one, and where that
 *  squashes what this line asked to keep apart, that the request was not on it. */
const filedBefore = async (o: Filing, said: Said, { id, hash }: { readonly id: string; readonly hash: string }): Promise<string> => {
  const ack = alreadyFiled(id, hash);
  if (!toldLanding(said)) return ack;
  const goal = taskIn(o.store, id)?.goalId ?? null, kept = commitsSeparate(o.store, goal ?? id), row = { kind: goal === null ? 'task' : 'goal', ...kept } as const;
  const lost = said.commits === 'separate' && !kept.separate && (await wayFor(o.repo, row)) === 'squash';
  return `${ack}\n${lost ? `#${id} was filed without the separate commits asked for now\n` : ''}${await landingSaid(o.repo, row)}`;
};
/** A task of its own: its row, then its setup. */
const fileAlone = (o: Filing, { input, said, intent, base }: Read): Written => {
  const line = briefLine(intent), { origin, issue, checks: mustPass, line: sent, review, commits } = said;
  // What actually made this task, hashed: the same line on the same base *is* the task that already exists, and
  // filing it twice — a relay retry, a second client, a re-sent phone message — now costs nothing (§5).
  const compiled = compileMemory(o.store, o.repo);
  const filed = fileTask(o.store, { origin, repoRoot: o.repo, ...(o.parentRequest === undefined ? {} : { parentRequest: o.parentRequest }), base, brief: line, rulesHash: hashOf(compiled.rules), cardHash: hashOf(compiled.card), ...(issue === undefined ? {} : { issue }), ...(mustPass === undefined ? {} : { mustPass }) }, intent.mode);
  if (!filed.ok) return `could not file the task: ${filed.error.message}`;
  if (filed.value.existing) return filedBefore(o, said, filed.value);
  const id = filed.value.id;
  o.bus.emit({ type: 'task.created', taskId: id, brief: line, ...typedBy(input, said), compiled: { task: intent.task, constraints: [...intent.constraints], doneWhen: [...intent.doneWhen], mode: intent.mode }, ...(sent === undefined ? {} : { line: sent }), review, commits });
  return () => {
    const setup = setUp(o, intent, { id, input, line }, said);
    return o.news === undefined ? setup.then((r) => (r.ok ? r.value : r.error)) : preparing({ store: o.store, bus: o.bus, news: o.news }, { id, ack: ackOf(intent, { said: input, id }) }, setup);
  };
};

/** A filed row's setup, and the one way it fails (front-door E1): a contract it cannot read, or a throw anywhere in it,
 *  parks the row — its brief kept — with the one command that starts it again; never a row left preparing for ever. */
const setUp = async (o: Filing, intent: Intent, task: Filed, said: Said): Promise<Result<string, string>> => {
  const ran = await tryCatch(() => forked(o, intent, task, said));
  return ran.ok ? ran.value : err(parked(o, intent, task, `not started — ${ran.error.message}, then \`/resume ${task.id}\``));
};

/** The contract read at its base, then the fork plan mode or a start: ok for a task started or carded, an error for one
 *  parked with what to fix. */
const forked = async (o: Filing, intent: Intent, task: Filed, { waits }: Said): Promise<Result<string, string>> => {
  const contract = await contracted(o, task.id);
  if (!contract.ok) return err(parked(o, intent, task, `not started — ${contract.error}, then \`/resume ${task.id}\``));
  // The row's base was read before briefy committed the contract; the task forks from that commit, so the base
  // moves with it — or the review reads briefy's own `.briefy.json` as the worker's change (row 15).
  if (contract.value.from !== undefined) o.store.updateTask(task.id, { base: contract.value.from });
  const fork: Fork = { start: contract.value };
  // Work the chat chose on a key paid per call waits for your start on every dial but full-auto really on — shadow asks
  // too (cards2-8); all else starts.
  const asks = waits === true && inForce(o.tasks.profile(), o.tasks.shadow().state) !== 'full-auto' && o.tasks.billedStart(intent.mode);
  return ok(asks ? paidFork(o, intent, task, fork) : startFork(o, intent, task, fork));
};
