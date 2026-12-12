// The one door a task is filed through (fix 2, 2026-09-16). The composer's `+` line and a `delegate:` line come
// here from `front.ts`; the model's `delegate` tool comes here through `ToolContext.file`. It used to have a door
// of its own — `store.addTask` and `tasks.start`, no compiled intent, no hash, no contract commit, no plan card —
// which was harmless while the router filed almost every task itself, and became the main road the day the
// model was made the router: a task filed that way on a repo with nothing declared failed the `checks` gate every
// round, the fight `contracted` was written to end (R27, the owner, live: $4.74 and eleven minutes).
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { EventBus } from '../core/events.js';
import { withoutCancellation } from '../core/abort.js';
import { hashOf } from '../core/prefix.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { isGoal } from '../core/goal.js';
import { ackOf, briefLine, compileIntent, DEFAULT_DONE, kindAssumed, scopedBrief, structuredIntent, type Intent, type Mode } from '../core/intent.js';
import { assumedLine, openingsOf, paidCard, stopsIt, type Opening } from './openings.js';
import type { Store } from '../memory/store.js';
import type { TaskControls } from '../tools/types.js';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import type { Asker } from './ask.js';
import type { MadeAt, Offer } from './offer-init.js';
import { takenInto, type Copy } from './project-files.js';
import { briefyMade, lineUndone, madeNamed } from './made-project.js';
import { finderWords, newProjectName } from '../core/project-place.js';
import { repoKey } from '../core/same-path.js';
import { inForce } from './shadow.js';
import { declaredChecks, refreshChecks } from './checks.js';
import { WAITS_FOR_START } from '../core/words.js';
import { alreadyFiled, fileTask } from './identity.js';
import { compileMemory } from '../memory/compile.js';
import { dependencyGoal, holderOf } from './goal-stack.js';
import { ensureCommitIdentity, gitIn, IDENTITY_FAILED } from '../workers/worktree.js';
import { KILL } from '../core/budgets.js';
import { repoFilesIn, sizedIn } from './estimate.js';
import { preparing } from './preparing.js';
import { CANCELLED } from './dispatch.js';

/** What filing needs of the front: the repo, its store and bus, the runner, the asker for a plan card, and the
 *  offer to make a bare folder a repo. */
export type Filing = {
  readonly parentRequest?: RequestIdentity;
  /** **The turn's stop** (`front-grow.ts growingDoor`): stopped before its row is written, the line is not filed and the
   *  call answers `tool call cancelled` — the "nothing came of it" its stop line says (walk 7: Esc while the folder became
   *  a repo said so, and the filing went on and filed #7). A copy-in a card went on with is the card's (`cards`). */
  readonly stopped?: () => boolean;
  readonly cwd: string;
  readonly repo: string;
  readonly store: Store;
  readonly bus: EventBus;
  readonly tasks: TaskControls;
  readonly asker: Asker;
  readonly offer: Offer;
  /** The limits this repo runs under (P14): the leg cap a brief is sized against before it is filed. Absent — a test,
   *  an eval — the cap is the default one. */
  readonly fleet?: () => { readonly view: { readonly limits: { readonly legs: number } } };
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

/** The store write seeds the next client; only the bus reaches the one that is open (R16) — without the
 *  event the row said "waiting for a worker" for as long as the client stayed up, while the reason sat in
 *  the store and the chat (R29, found live: #9 and #10 queued five minutes with the fix printed nowhere). */
/** The row's own line for something worth saying about a task that is not an error. `started` distinguishes the
 *  two callers: a parked task genuinely has not started, and an assumption is written on a task that is about to
 *  — emitting `no-start` for both said the opposite of what was happening (R20 review). */
type Tell = 'no-start' | 'declared' | 'row-only';
/** A `no-start` carries its reason twice on purpose: `detail` is the row's line, and `why` is what the room asks
 *  a `no-start` for before it draws one at all (`ui/forms.ts`). Without it a task parked on purpose — a contract
 *  it cannot read, a plan card waiting on an answer — said nothing anywhere a person was looking: the ack that
 *  carries the same words is dropped whole by the room, and a silent park reads as a death (D6, R29). The gate's
 *  own waits stay bare: a queue position is not a reason, and it is already moving. */
const saidOnRow = (o: Filing, taskId: string, why: string, tell: Tell = 'no-start'): void => {
  o.store.updateTask(taskId, { lastAction: why });
  if (tell === 'row-only') return;
  o.bus.emit({ type: 'task.alert', taskId, kind: tell, detail: why, ...(tell === 'no-start' ? { why } : {}) });
};

/** What a filed task forks with: the questions its line left open, and the commit it must start from. */
type Fork = { readonly open: readonly Opening[]; readonly start: { readonly from?: string } };

type Filed = { readonly id: string; readonly input: string; readonly line: string };

const rowState = (o: Filing, id: string): string | undefined => {
  const rows = o.store.tasks();
  return rows.ok ? rows.value.find((r) => r.id === id)?.state : undefined;
};

/** **Money is yours** (the owner, 2026-11-30: "a paid-per-call route keeps one start card"): work the chat chose, whose
 *  first worker bills a key per call, starts only from your answer below full-auto. Everything else starts at once, on
 *  every dial — the owner's "done build yet" (meant "dont", 2026-10-13) is answered by `/kill`, said in every ack.
 *  **The card goes with its task** (walk 7, 2026-11-29): a stop withdraws it (`tasks.ts stopNow`), and an answer after
 *  says the card is closed. Stopped (or started by `/resume`) while it was still being set up: no card for it. */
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

/** **Work the chat chose, waiting on its card** (the owner, 2026-10-14: the chat said the open card again and argued with
 *  it — "is queued… Type /resume 186"). The card is the one way to start it, and it is on screen, so nothing else names
 *  another: the row says only that it waits, and the chat is handed one line, which its reply repeats at most — and a
 *  reply is drawn as the model wrote it. */
const waiting = (o: Filing, intent: Intent, task: Filed): string => {
  saidOnRow(o, task.id, WAITS_FOR_START);
  return `→ ${intent.mode} #${task.id} · ${WAITS_FOR_START} on its card`;
};

/** Every dial, plan and manual included (16.3; the owner, 2026-11-30): what the line left open is assumed and said on the
 *  row, and the task starts now — its ack ends with the one command that always stops it. */
const startFork = (o: Filing, intent: Intent, task: Filed, fork: Fork): string => {
  if (fork.open.length > 0) saidOnRow(o, task.id, assumedLine(fork.open), 'row-only');
  o.tasks.start(task.id, task.line, intent.mode, fork.start);
  return `${ackOf(intent, { said: task.input, id: task.id })} · ${stopsIt(task.id)}`;
};

/** Filed but deliberately not running yet: the reason a row waits belongs on the row, not only in the
 *  conversation (AUDIT §2, M11.5) — one shape for "not started", not a second one per reason. */
const parked = (o: Filing, intent: Intent, task: { readonly id: string; readonly input: string }, why: string): string => {
  saidOnRow(o, task.id, why);
  return `${ackOf(intent, { said: task.input, id: task.id })}\n${why}`;
};

/** The contract a task is judged by is read at the commit it forks from — the verifier reads it there, never from
 *  the branch (checks.ts), so a worker cannot supply it from inside its own task. A repo with nothing declared and
 *  nothing detected used to park the task behind a card asking whether briefy might write the file; the owner, twice:
 *  "briefy should take care of all these things", then "why is it asking me". Then briefy wrote and committed
 *  `{"checks": []}` itself, onto the person's branch under their name (row 41, 2026-10-01): a commit nobody asked
 *  for, and a file that told every teammate who cloned the repo that nothing gates it. **Nothing to run is said, never
 *  written**: no card and no commit, and the task is said `ungated` where it is (a `declared` alert: the row now, the
 *  room's C2 pair, R29). Only a declaration that exists and does not parse is theirs to fix, so only that parks. */
/** **A task no check gates, said in plain words** (the glass chat, 2026-10-14: "ungated · no checks — nothing here to run,
 *  so commit and summary are the gate" read as jargon on its card). What the markers asked for and this machine cannot
 *  run is named; the commit and its summary are what the review reads either way. */
const noChecks = (unrun: readonly string[]): string => `${unrun.length === 0 ? 'no checks in this repo' : `no checks ran · ${unrun.join('; ')}`} · its commit and summary are reviewed`;

const contracted = async (o: Filing, taskId: string): Promise<Result<Fork['start'], string>> => {
  const checks = await declaredChecks(o.cwd, '');
  if (checks.source === 'malformed') return err(`${checks.note}: fix it and commit it`);
  if (checks.source === 'none') saidOnRow(o, taskId, noChecks(checks.unrun ?? []), 'declared');
  // **A declaration of none is re-read against the repo as it is now** (T70): a folder that had nothing to run
  // when briefy first wrote it one, and has a test script today, is gated by it from this task on rather than for
  // ever by that empty note. Said on the row, and the task forks from the commit it made, so this task is the first
  // one the new gate holds.
  const refreshed = checks.source === 'declared' ? await refreshChecks(o.cwd) : ok(null);
  if (!refreshed.ok) return err(refreshed.error);
  if (refreshed.value !== null) {
    saidOnRow(o, taskId, refreshed.value.note, 'declared');
    return ok({ from: refreshed.value.sha });
  }
  const identity = await ensureCommitIdentity(o.cwd);
  return identity.ok ? ok({}) : err(`${IDENTITY_FAILED}: ${identity.error.message}`);
};

/** A task turn never waits for a model (R1 §3): compile, file it on the board, hand it to a warm worker, ack.
 *  The one thing it waits for is git — the contract it will be judged by, read at its base (`contracted`); once, a
 *  repo with nothing declared sent every task into a fight it could not win (R27, the owner, live: $4.74 and eleven
 *  minutes to find out by hand), then behind a card the owner did not want to answer, then past a commit on their
 *  branch they did not ask for. */
/** A folder git has never seen, and a line asking for work in it. **This is the moment the question is about**
 *  (§4b): the pick put the folder in the room and said nothing, chat has worked here since, and only now does
 *  the answer change anything — a worker needs a branch to work on.
 *
 *  Nothing is filed on the bare folder. A task filed here fails on the spot with `this folder is not a git repo`,
 *  and the line the developer typed is gone with it; what comes back instead is the card's own outcome — or, the
 *  folder born, the line filed on the repo it became (`refiled`), or a project made for it elsewhere, where it goes. */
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
const callOf = (said: Said): { readonly callId?: string; readonly progress?: (text: string) => void; readonly from?: string } => ({ ...(said.callId === undefined ? {} : { callId: said.callId }), ...(said.progress === undefined ? {} : { progress: said.progress }), ...(said.from === undefined ? {} : { from: said.from }) });

/** What the offer for this folder settled on, or why it could not be raised. */
const offerSettled = async (o: Filing, how: Parameters<Offer>[2]): Promise<Result<string, string>> => {
  const raised = await o.offer(o.cwd, null, how);
  return raised.ok ? raised.value.settled : raised;
};

/** A folder that is a repo now — born on the card, born unasked at full-auto, or found born — files the line again on it
 *  (`refiled`, item 17), whatever the birth's own sentence was: that sentence alone ("tasks can run here") sent the
 *  model to file the line a second time. A project made for the line, or one it was taken to, is where it is filed
 *  (`filedThere`). Only a person's line asks for one (`person`): an issue, a schedule or the supervisor filing where no
 *  project lives is refused as it always was, never a new project each time it comes. */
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
  if (!moved.ok) return moved.error === CANCELLED ? CANCELLED : [born, moved.error].filter((line) => line !== '').join(' — ');
  const ack = await delegated(moved.value, input, said);
  return born === '' ? ack : `${ack}\n${born}`;
};

/** What the one who filed already decided: the delegate tool names a mode, says whether the brief is a goal, and
 *  hands its done-when and constraints as fields (row 4) — never prose the compiler re-splits; the composer's line
 *  says none of it, and everything is read off the line. */
export type Said = {
  /** Original owner words, carried by the filing door rather than recovered from its rewritten task. */
  readonly owner?: string;
  readonly mode?: Mode;
  readonly goal?: boolean;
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
  /** **Where the work belongs** (the delegate's `project`, piece 5 of the cards step): a project Briefy made, by name, or
   *  `new` for a project of its own — a line for another client typed in this one's folder — and `new: <name>` names its
   *  folder. Absent, it is filed here. */
  readonly project?: string;
};

/** Whether the line names the folder it was typed in, as whole words: then `new` is not for it. Quotes and case aside —
 *  never a part of a word (the read of #546: a project called "app" was named by every "application"). */
const namesHere = (line: string, folder: string): boolean => {
  // Home is no project, and a dropped file's `@path` names its folders, not the work (the walk, 2026-11-30: "the line names
  // vicky" from home, for a line naming no folder at all).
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
  if (folder === null) return `not filed: Briefy made no project called “${project}” — name one the state lists, or delegate again without project`;
  if (repoKey(folder) === repoKey(typedIn)) return null;
  const place = finderWords(folder, homedir());
  return filedThere(o, { folder, place, takeBack: () => Promise.resolve(`${place} stays: it was made before`) }, { input, said: here }, `filed in ${place}, a project made before`);
};

/** The compiled intent: the fields as fields where the delegate gave them (row 4), else the line read as typed. */
const intentOf = (input: string, said: Said): Intent => (said.spec === undefined ? compileIntent(input, said.mode) : structuredIntent({ task: input, ...said.spec, mode: said.mode }));

/** Whether the line is more than one piece of work. The composer's line is read for it; a brief the model
 *  wrote is not — it said `goal` itself, and prose reads as several pieces of work to a rule made for typed
 *  lines: three of four models' one-line asks were planned and carded on the day the model became the router
 *  (live, 2026-09-16). */
const isPlan = (input: string, said: Said): boolean => said.goal ?? isGoal(input);

/** **Too big for one task's legs is a goal too** (the owner, 2026-10-15): #250 was three changes in one brief, and it,
 *  #316 and #321 each ran into the leg cap and waited on a person. A brief sized past two thirds of this repo's cap
 *  (`estimate.ts sizeOf`) is planned as ordered smaller tasks on the plan card — whatever the filer said of `goal`, as
 *  that is a reading of its words and this is a reading of its size. Sized in its own mode: a review, investigate or run
 *  brief edits none of the files it names, so it stays one task. The size line goes with the ack. */
const oversized = async (o: Filing, input: string, said: Said, mode: Mode): Promise<string | null> => {
  const text = [input, ...(said.spec?.doneWhen ?? []).map((d) => `Done when: ${d}`)].join('\n');
  const sized = sizedIn(o.store, o.repo, text, { cap: o.fleet?.().view.limits.legs ?? KILL.maxLegs, mode, inRepo: await repoFilesIn(o.repo, text) });
  return sized.over ? sized.line : null;
};

/** **A brief that needs a page is filed only where a page can be granted** (tasks 2026-09-17 row 2, the filing
 *  rule). "Run it in the browser" was promised and failed eleven minutes later, sixteen launches in, on g1, g3,
 *  #73, #74 and #77: `browse` was a permission profile and no worker had a browser. Read off the line's own words
 *  — a browser, a page that shows or renders, a screenshot, a click — or a mode the delegate named `browse`. */
const NEEDS_BROWSER = /\bin (?:the |a |your )?browser\b|\bopen (?:it |this |the app |the site )?(?:in )?(?:the |a )?(?:browser|page|site|url)\b|\bscreenshots?\b|\bheadless\b|\b(?:page|site|app|ui) (?:shows|renders|loads|displays|looks)\b|\bclick(?:s|ing|ed)? (?:on |the |a )?\w/iu;
export const needsBrowser = (line: string, mode?: Mode): boolean => mode === 'browse' || NEEDS_BROWSER.test(line);
export const NO_BROWSER_HERE = 'note: the brief needs a page and this machine grants no browser to a worker yet — `briefy setup browser` installs the one the daemon runs';

/** What has to hold before anything is planned or filed: the commit to fork from, and the page the line needs.
 *  The git question comes first, and a goal asks it as much as a task does: its branch, then every task's
 *  checkout, wants a commit to fork from. It used to be asked after the planner, so a goal-shaped line on a bare
 *  folder was planned, its card approved, and every task then failed on the spot with `not a git repo` — the
 *  owner's g2 in an empty `f_1`, and the line lost with it (2026-09-16). No HEAD is the same moment as no repo:
 *  `git init` and nothing committed forks no branch either (the owner's #67, 2026-09-15). A line that needs a page
 *  where no worker has a browser is filed with a note saying so — never refused (the owner, 2026-12-05). */
/** **HEAD, one read for every filing asking at once** (E171, 2026-10-28): with their reads side by side, a burst of 13
 *  started 13 `git` in the same instant, and each start holds the daemon's loop. A filing joins the read in flight; none is
 *  kept past it, so a commit landed since is always the next one's base. */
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
type Taken = { readonly base: string; readonly input: string; readonly said: Said; readonly carded?: true; /** Said beside the ack. */ readonly note?: string };
const copiedFor = async (o: Filing, input: string, said: Said): Promise<Result<Omit<Taken, 'base'>, string>> => {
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
const namedIn = (named: readonly string[], line: { readonly input: string; readonly said: Said; readonly words: number }, heard: { readonly carded: boolean }): Omit<Taken, 'base'> => {
  const [owner = line.input, brief = owner] = named;
  const said = line.said.owner === undefined || line.said.owner === owner ? line.said : { ...line.said, owner };
  return { input: line.words === 1 ? owner : brief, said, ...(heard.carded ? { carded: true as const } : {}) };
};

/** **A filing its copy-in went on with is the copy's, not the turn's** (the review of 2026-11-29): a copy committed after its
 *  turn was stopped files the work it was made for. What follows a copy-in runs outside the stopped call. */
const cards = <T>(t: { readonly carded?: true }, work: () => T): T => (t.carded === true ? withoutCancellation(work) : work());

const beforeFiling = async (o: Filing, input: string, said: Said): Promise<Result<Taken, string | Born>> => {
  if (o.repo === '') return err(await needsRepo(o, input, said));
  const first = await headOf(o.repo);
  if (!first.ok) return err(await needsRepo(o, input, said));
  const note = needsBrowser(goalWords(input, said).words, said.mode) && !(await o.tasks.capabilities()).browser ? { note: NO_BROWSER_HERE } : {};
  const taken = await copiedFor(o, input, said);
  if (!taken.ok) return taken;
  // Files named by their copies were committed just now, or before: HEAD read again is the task's base.
  const head = taken.value.input === input && taken.value.said === said ? first : await cards(taken.value, () => headOf(o.repo));
  return head.ok ? ok({ base: head.value, ...taken.value, ...note }) : err(head.error.message);
};

/** **A task whose work lives on an unmerged goal joins it** (`goal-stack.ts`, play-test 2026-09-30): named by the
 *  front, or found by a file the brief names that only that goal's branch holds. `null`: it is a task of its own. */
type OnGoal = { readonly goalId: string; readonly path: string };
const goalFor = async (o: Filing, said: Said, intent: Intent, { planned }: { readonly planned: boolean }): Promise<Result<OnGoal | null, string>> => {
  if (planned) return (said.dependsOn ?? []).length > 0 ? err('not filed: depends_on belongs to a task on a shared goal branch; file this as one task on that goal') : ok(null);
  const after = dependencyGoal(o.store, said.onGoal, said.dependsOn ?? []);
  if (!after.ok) return err(`not filed: ${after.error}`);
  const named = after.value ?? '';
  if (named !== '') return ok({ goalId: named, path: '' });
  const on = await holderOf(o.store, o.repo, [intent.task, ...intent.doneWhen, ...intent.constraints]);
  return ok(on === null ? null : { goalId: on.goal.id, path: on.path });
};
const onGoal = (o: Filing, on: OnGoal, intent: Intent, after: readonly string[] | undefined): string => {
  const joined = o.tasks.join(on.goalId, briefLine(intent), intent.mode, o.parentRequest === undefined ? after : { dependsOn: after ?? [], parentRequest: o.parentRequest });
  if (!joined.ok) return `not filed: ${joined.error}`;
  return on.path === '' ? joined.value : `${joined.value} — ${on.path} is only on goal ${on.goalId}, not merged yet`;
};

/** Keep a matching original brief, scoped to this goal in both planner inputs. A short assent remains owner
 *  context for the supplied ask. Task intent continues to use the explicitly supplied fields. */
const goalWords = (input: string, said: Said): { readonly words: string; readonly owner: string | undefined } => {
  if (said.goal !== true || said.owner?.includes('\n') !== true) return { words: input, owner: said.owner };
  const words = scopedBrief(input, said.owner);
  return { words, owner: words };
};

/** Supplied fields join every goal, including a single-line ask, without rewriting layout or repeating passages. */
const goalBrief = (words: string, spec: Said['spec']): string =>
  [words, ...(spec?.constraints ?? []).filter((c) => !words.includes(c)).map((c) => `Constraint: ${c}`), ...(spec?.doneWhen ?? []).filter((d) => !words.includes(d)).map((d) => `Done when: ${d}`)].join('\n');

/** What a filing reads before it writes anything: HEAD, the line read as an intent, whether it is a plan or too big for
 *  one task, the goal it joins, and the goal words a plan is given. */
type Read = Taken & { readonly plan: boolean; readonly intent: Intent; readonly big: string | null; readonly on: OnGoal | null; readonly words: string; readonly owner: string | undefined };
const readFor = async (o: Filing, typed: string, saidTyped: Said): Promise<Result<Read, string | Born>> => {
  const head = await beforeFiling(o, typed, saidTyped);
  return head.ok ? cards(head.value, () => readOn(o, head.value)) : head;
};
const readOn = async (o: Filing, taken: Taken): Promise<Result<Read, string>> => {
  const { input, said } = taken;
  const { words, owner } = goalWords(input, said);
  // More than one piece of work is a goal: the planner answers behind the ack, the plan card decides (A1).
  const plan = isPlan(words, said);
  const intent = intentOf(input, said);
  const big = plan ? null : await oversized(o, input, said, intent.mode);
  const on = await goalFor(o, said, intent, { planned: plan || big !== null });
  return on.ok ? ok({ ...taken, plan, intent, big, on: on.value, words, owner }) : on;
};

/** The row it writes — a goal, a join, or a task — and, for a task, what follows its row: its setup. */
const written = (o: Filing, r: Read): string | (() => Promise<string>) => {
  const { input, said } = r;
  const goal = r.plan || r.big !== null ? o.tasks.plan(goalBrief(r.words, said.spec), r.owner, o.parentRequest) : null;
  if (goal !== null) return goal.ok ? `${goal.value.ack}${r.big === null ? '' : `\nsized: ${r.big} — planned as ordered smaller tasks on the plan card`}` : goal.error;
  const line = briefLine(r.intent);
  return r.on === null ? fileAlone(o, { input, intent: r.intent, line, base: r.base, waits: said.waits === true, guessed: said.mode === undefined, ...typedBy(input, said), ...(said.line === undefined ? {} : { sent: said.line }) }) : onGoal(o, r.on, r.intent, said.dependsOn);
};

/** **File one line as a task and say what happened, in the ack's own words** — its reads beside every other filing's,
 *  its row written in the order the lines came (E171, 2026-10-28): 13 filings at once answered 60–100 ms apart, each
 *  waiting out the one before it for its HEAD, its sizing and its goal lookup, the 13th at 1.6 s. The place in line is
 *  taken as the line comes, before anything is awaited, so the board still holds them in the order they were sent. */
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
    if (r.value.carded !== true && o.stopped?.() === true) return CANCELLED;
    // After a copy-in, the row and its setup are the card's too (`cards`).
    const row = cards(r.value, () => written(o, r.value)), noted = (ack: string): string => (r.value.note === undefined ? ack : `${ack}\n${r.value.note}`);
    return typeof row === 'string' ? noted(row) : (): Promise<string> => cards(r.value, row).then(noted);
  });
  // Out of the bare folder's slot before filing again: the repo's filings queue on their own.
  if (typeof next === 'object') return refiled(o, input, said, next);
  return typeof next === 'string' ? next : next();
};

/** A task of its own, cut from HEAD: the hash, the contract — its row now — then the fork plan mode or a start. */
/** How a row is set up: `waits`, the chat chose it; `guessed`, nobody said its kind, so it was read off the line. */
type How = { readonly waits: boolean; readonly guessed: boolean };
/** **The line the person typed, kept with the task the chat filed from it** (2026-11-29). The chat's hand-over is its own
 *  reading — a task, done-when and limits it wrote — and that was all a worker and its reviewer read: a person's 48
 *  words became a 409-word brief with a title, a clip order and a speed they never said, each one judged as theirs. A
 *  goal has kept its owner's words since S97; a task of its own kept none. Only a person's line, and only where the
 *  brief is not that line itself (the composer's own task line, an event turn's filing). */
const typedBy = (input: string, said: Said): { readonly owner?: string } => {
  const typed = said.person === true ? (said.owner ?? '').trim() : '';
  return typed === '' || typed === input.trim() ? {} : { owner: typed };
};
const fileAlone = (o: Filing, { input, intent, line, base, owner, sent, ...how }: How & { readonly input: string; readonly intent: Intent; readonly line: string; readonly base: string; readonly owner?: string; readonly sent?: Said['line'] }): string | (() => Promise<string>) => {
  // What actually made this task, hashed: the same line on the same base *is* the task that already exists, and
  // filing it twice — a relay retry, a second client, a re-sent phone message — now costs nothing (§5).
  const compiled = compileMemory(o.store, o.repo);
  const filed = fileTask(o.store, { repoRoot: o.repo, ...(o.parentRequest === undefined ? {} : { parentRequest: o.parentRequest }), base, brief: line, rulesHash: hashOf(compiled.rules), cardHash: hashOf(compiled.card) }, intent.mode);
  if (!filed.ok) return `could not file the task: ${filed.error.message}`;
  if (filed.value.existing) return alreadyFiled(filed.value.id, filed.value.hash);
  const id = filed.value.id;
  o.bus.emit({ type: 'task.created', taskId: id, brief: line, ...(owner === undefined ? {} : { owner }), compiled: { task: intent.task, constraints: [...intent.constraints], doneWhen: [...intent.doneWhen], mode: intent.mode }, ...(sent === undefined ? {} : { line: sent }) });
  return () => {
    const setup = setUp(o, intent, { id, input, line }, how);
    return o.news === undefined ? setup.then((r) => (r.ok ? r.value : r.error)) : preparing({ store: o.store, bus: o.bus, news: o.news }, { id, ack: ackOf(intent, { said: input, id }) }, setup);
  };
};

/** A filed row's setup, and the one way it fails (front-door E1): a contract it cannot read, or a throw anywhere in it,
 *  parks the row — its brief kept — with the one command that starts it again; never a row left preparing for ever. */
const setUp = async (o: Filing, intent: Intent, task: Filed, how: How): Promise<Result<string, string>> => {
  const ran = await tryCatch(() => forked(o, intent, task, how));
  return ran.ok ? ran.value : err(parked(o, intent, task, `not started — ${ran.error.message}, then \`/resume ${task.id}\``));
};

/** The contract read at its base, then the fork plan mode or a start: ok for a task started or carded, an error for one
 *  parked with what to fix. */
const forked = async (o: Filing, intent: Intent, task: Filed, { waits, guessed }: How): Promise<Result<string, string>> => {
  const contract = await contracted(o, task.id);
  if (!contract.ok) return err(parked(o, intent, task, `not started — ${contract.error}, then \`/resume ${task.id}\``));
  // The row's base was read before briefy committed the contract; the task forks from that commit, so the base
  // moves with it — or the review reads briefy's own `.briefy.json` as the worker's change (row 15).
  if (contract.value.from !== undefined) o.store.updateTask(task.id, { base: contract.value.from });
  // What the line left open is assumed and said on the row, on every dial (16.3).
  const fork: Fork = { open: openingsOf(intent, { defaults: DEFAULT_DONE[intent.mode], kind: guessed ? kindAssumed(task.input, intent.mode) : null }), start: contract.value };
  // Work the chat chose on a key paid per call waits for your start on every dial but full-auto really on — shadow asks
  // too (cards2-8); all else starts.
  const asks = waits && inForce(o.tasks.profile(), o.tasks.shadow().state) !== 'full-auto' && o.tasks.billedStart(intent.mode);
  return ok(asks ? paidFork(o, intent, task, fork) : startFork(o, intent, task, fork));
};
