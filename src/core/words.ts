// The wording every surface shares. Small on purpose: a rule about English, not about a screen.
import { localTryAgain } from './time.js';
import { REVIEW } from './budgets.js';
import { shownOf } from './fit.js';
import type { Since } from './red-since.js';

/** The lines of a text that say something. A blank row is not a line anyone reads, and two surfaces that count
 *  lines — what a repo's git output amounts to, what a reply costs the reader — must not disagree about it. */
export const saidLines = (text: string): readonly string[] => text.split('\n').filter((l) => l.trim() !== '');

/** `1 file` · `3 files`. The number is stringified here so a caller never has to, and so the two surfaces that
 *  count things cannot drift apart on how they say it. */
export const plural = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;
/** Items as one list: `a`, `a and b`, `a, b and c`. */
export const listed = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`);

/** Things said of several, each said once with every one it is true of, in the order first said. */
export const saidOnce = (said: readonly { readonly of: string; readonly what: string }[]): readonly { readonly what: string; readonly of: readonly string[] }[] =>
  [...Map.groupBy(said, (s) => s.what)].map(([what, all]) => ({ what, of: [...new Set(all.map((s) => s.of))] }));

export const KB = 1024;
const BYTES_PER_MB = KB * KB;
const MB_DIGITS = 1;

/** Megabytes, one decimal (E7). A person deciding whether to give a directory back is deciding about megabytes,
 *  never about 431,753,216 — and the card that asks and the toast that reports have to say the same number the
 *  same way, which is why there is one of these and not one per surface. */
export const megabytes = (bytes: number): string => `${(bytes / BYTES_PER_MB).toFixed(MB_DIGITS)} MB`;

/** A file's size as a person reads one: whole kilobytes under a megabyte — a 44 KB clip is not `0.0 MB` — megabytes
 *  to a gigabyte, gigabytes past it. What a kept file says on its check's line (`ui/verification.ts`). */
export const fileSize = (bytes: number): string =>
  bytes < BYTES_PER_MB ? `${String(Math.max(1, Math.round(bytes / KB)))} KB` : bytes < BYTES_PER_MB * KB ? megabytes(bytes) : `${(bytes / (BYTES_PER_MB * KB)).toFixed(MB_DIGITS)} GB`;

/** **A check that passed and did not keep what it is declared to keep** (`harness/kept.ts`): how its evidence begins,
 *  and the miss read back off it for the line that sums a task's checks up (`ui/verification.ts`) — seen live,
 *  2026-11-28: a film refused for its length read `✗ render` on its report, and the reason stood only in the store. */
const KEPT_MISS = ' passed, and ';
export const keptMiss = (name: string, miss: string): string => `${name}${KEPT_MISS}${miss}`;
export const keptMissOf = (name: string, evidence: string): string | null => {
  // The first line, or the one under the command a whole run's evidence begins with (`verify.ts wholeRun`): never a
  // line further down, which is the run's own output and could say anything in these words.
  const [first = '', second = ''] = evidence.split('\n');
  const line = first.startsWith('$ ') ? second : first;
  return line.startsWith(`${name}${KEPT_MISS}`) ? line.slice(name.length + KEPT_MISS.length) : null;
};

const SECONDS_DIGITS = 1;
/** A film's length as a check's line and a missed declaration both say it: `3.0 s`. */
export const secondsSaid = (seconds: number): string => `${seconds.toFixed(SECONDS_DIGITS)} s`;
/** Whether a film carries sound, as both say it. */
export const soundSaid = (film: { readonly sound: boolean }): string => (film.sound ? 'sound' : 'no sound');

/** What a task's row says while its worker has given its process back and waits on you (P15), and once the answer
 *  is in and its session is being opened again. One spelling: the runner writes them on the board, and a client
 *  that attaches mid-park reads the restored row by them rather than by a reading of prose. */
export const PARKED_ROW = 'waiting on you · parked';
export const RESUMING_ROW = 'resuming';
/** What a typed line waits for before its turn, on the status row: git runs one command at a time on a repository. */
export const WAITS_FOR_GIT = 'waiting for git in this repository';
/** Where the checkout stands, for a turn that went on without git's answer. */
export const CHECKOUT_UNREAD = 'not read: git did not answer in time, so another git command may still be running here; read it before you say where it stands';
/** **A task on its way to its worker** (row 59): its slot is taken, and its spec and its worker are being made. Every
 *  step's line opens with the one word, so the board, the crew and a client that attaches mid-start read the phase
 *  off the row by it. Until this the row said nothing for the 15 s a spec takes, and no worker row stood in the crew. */
export const STARTING_ROW = 'starting';
const STEP = `${STARTING_ROW} · `;
/** A starting row: the step, a few words a narrow crew row holds whole (`stepOf`), then what it says of itself where it
 *  says more — the start card draws that under the step (`stepSaidOf`). A sentence put where the step goes was cut to
 *  `checking Brie · 0m10s` in the sidebar (walk 2, 2026-11-28). */
export const startingRow = (step: string, said = ''): string => `${STEP}${step}${said === '' ? '' : ` · ${said}`}`;
export const isStartingRow = (line: string): boolean => line === STARTING_ROW || line.startsWith(STEP);
/** The step a starting row names — `writing its spec` — or '' for the bare word. Only the step: what the row keeps
 *  after it (an assumption, `openings.ts saysAssumed`) is the detail's to say, not a narrow crew row's. */
export const stepOf = (line: string): string => (line.startsWith(STEP) ? (line.slice(STEP.length).split(' · ')[0] ?? '') : '');
/** What a starting row says after its step, or '' where it says nothing more. */
export const stepSaidOf = (line: string): string => {
  const head = `${startingRow(stepOf(line))} · `;
  return isStartingRow(line) && line.startsWith(head) ? line.slice(head.length) : '';
};
/** **An agent's switch on its way**: each step's row line opens with the one word and says how far it is — `switching ·
 *  2/3 · carrying the chat over` — so the switch's box draws its bar off the row, and a client that attaches mid-switch
 *  reads it too. The last step lasts until the CLI it went to is up, when its own reading takes the row. */
export const SWITCHING_ROW = 'switching';
export const SWITCH_STEP = { closing: 1, carrying: 2, starting: 3 } as const;
export const SWITCH_STEPS = SWITCH_STEP.starting;
export const switchingRow = (n: number, step: string): string => `${SWITCHING_ROW} · ${String(n)}/${String(SWITCH_STEPS)} · ${step}`;
const SWITCH_LINE = /^switching · (\d+)\/(\d+) · (.+)$/u;
export const switchStepOf = (line: string): { readonly n: number; readonly of: number; readonly step: string } | null => {
  const m = SWITCH_LINE.exec(line);
  return m === null ? null : { n: Number(m[1]), of: Number(m[2]), step: m[3] ?? '' };
};

/** …and the step most of that wait is: the spec, compiled before any worker is started on it. */
export const SPEC_ROW = startingRow('writing its spec');
/** **…and which part of it, as it happens** (S205): the judge sizing the line, the model writing the spec, the pass for
 *  what it left out. Said straight after the step — `starting · writing its spec · sizing` — so `stepOf` still reads
 *  the step, and what the filing assumed stays after it. */
export const SPEC_PHASES = ['sizing', 'writing', 'coverage'] as const;
export type SpecPhase = (typeof SPEC_PHASES)[number];
const SPEC_AT = `${SPEC_ROW} · `;
/** The phase a spec row says, or '' where it says none. */
export const specPhaseOf = (line: string): SpecPhase | '' => {
  const word = line.startsWith(SPEC_AT) ? (line.slice(SPEC_AT.length).split(' · ')[0] ?? '') : '';
  return SPEC_PHASES.find((p) => p === word) ?? '';
};
/** A spec row saying `phase` in place of the one it said, keeping what follows it. */
export const specPhased = (line: string, phase: SpecPhase): string => {
  const had = specPhaseOf(line);
  const rest = line.startsWith(SPEC_ROW) ? line.slice(had === '' ? SPEC_ROW.length : `${SPEC_AT}${had}`.length) : '';
  return `${SPEC_AT}${phase}${rest}`;
};
/** **A goal's task waiting on the tasks it builds on** (row 59): `after #131`, `after #132, #133`. It said `queued`, the
 *  word a slot's wait wears, for the whole of its predecessors' run. The ids read back for the board's short word. */
const AFTER = 'after ';
export const afterRow = (ids: readonly string[]): string => `${AFTER}${ids.map((id) => `#${id}`).join(', ')}`;
export const afterOf = (line: string): readonly string[] => (line.startsWith(`${AFTER}#`) ? line.slice(AFTER.length).split(', ').map((id) => id.slice(1)) : []);
/** A room whose CLI ended — closed by you (`/exit`, ^C twice), or that failed to come back — as its row's head word.
 *  While a room is closed every line it says starts with it (`rooms.ts say`): the room's checks, `/done` and a draft
 *  answer must not write over the one line that says so, or the bar and the sidebar go back to `working` over a CLI
 *  that is gone. */
export const CLOSED_ROW = 'closed';
/** A room whose CLI shows its own login screen (sign in on the fly, 2026-10-05): its row's line until it is opened again
 *  or asked anything — the bar reads it to offer the sign-in every room uses (`ui/status.ts`). */
export const SIGNED_OUT_ROW = 'not signed in';
/** A room row's head word — its reading (`idle`, `working`, `needs you`, …), `resuming` or `closed` — the one reading
 *  of it the bar, the sidebar, the breakpoint, the diff pane's turn key and a daemon's revive all share. */
export const roomHead = (lastAction: string): string => lastAction.split(' · ')[0] ?? '';
/** How every kill's failure message opens, from the board, a goal or a parked wait: what tells a stop you made from a
 *  failure. */
export const KILLED_BY_YOU = 'killed by you';
/** Why a call whose card was not a yes did not run: a person's no, or what the card closed with where nobody said no. */
export const cardRefused = (answer: string, tool: string): string =>
  ['n', 'deny'].includes(answer) ? `denied by user: ${tool}` : `not allowed: ${tool}. Its card closed with “${answer}”`;
/** **A stop Briefy made itself is never said as yours**: an early review no longer wanted is not "killed by you" where
 *  the user stopped nothing. Such a stop's reason opens with this, and so does the task's ending (`stopWords`). */
export const STOPPED_BY_BRIEFY = 'stopped by Briefy';
/** Whether Briefy made this stop, read from its reason: every surface says whose a stop was by this alone. */
export const stoppedByBriefy = (reason: string | undefined): boolean => reason?.startsWith(STOPPED_BY_BRIEFY) === true;
/** What a stopped task ends with: its reason where Briefy made the stop, else the words a stop you made ends with. */
export const stopWords = (reason: string | undefined, yours: string): string => (reason !== undefined && stoppedByBriefy(reason) ? reason : yours);
/** Where a verdict's must-fix go when the writer's own session takes them (`task.reviewed` `inSession`), as the news
 *  tells the front (`harness/front-wake.ts reviewedLine`); the room's row leaves it to the session's own line. */
export const OWN_SESSION = 'its own session takes them';

/** A merge the project's checks held back, in the words every surface says it with. */
export const redSaid = (red: { readonly into: string; readonly checks: readonly string[] }): string => `${red.checks.join(', ')} red on the merge into ${red.into}`;

/** What a command still running when it is answered says it is (`harness/front-actions.ts takenLine`): nothing it did
 *  yet can be taken back, so no corner offers `^Z` over it (`engine/say.ts cornerSaid`). */
export const TAKEN = 'accepted · its checks run now, and the result appears here when they finish';
/** Why a finished task got no review: waived, the dial off, or nothing in it to read — `unchanged`, its branch holds its
 *  landing fork's files, so there is nothing to land either; `quiet`, only files no review reads, a lock file's alone;
 *  `clean`, a repair whose merges met no conflict, so it resolved nothing. */
export type Unread = 'waived' | 'off' | 'unchanged' | 'quiet' | 'clean' | 'kind' | 'unread';
/** A change with nothing a review reads, as its ending says it. */
export const NOTHING_TO_READ: Readonly<Record<Exclude<Unread, 'waived' | 'off'>, string>> = {
  unchanged: 'nothing read this: its branch changes no file',
  quiet: 'nothing read this: its branch changes no file a review reads',
  clean: 'nothing read this: its merge met no conflict, so there was nothing to resolve',
  kind: 'nothing read this: no review reads work of its kind',
  unread: 'not reviewed: its review gave no verdict, and none when asked again',
};
/** **A review Briefy ended on a change that held nothing to read** (`harness/review-size.ts endNothingToReview`): its words,
 *  on its row and its `task.failed`, which also carries `noChanges` for programs that read events. No failure of the work and nothing `/resume` takes up, so every surface says it as Briefy's
 *  stop (`stoppedBy`). Its room card, reached only where git could not say what the branch holds, is not known clean and asks. */
export const NO_CHANGES = 'review: none · no changes to review';
export const NO_CHANGE_READ = 'nothing read this: its review found no change, and git could not say what its branch holds';
export const endedEmpty = (message: string): boolean => message === NO_CHANGES;

/** A kill you made, as a person reads it (T66 row 2): the row stays `failed` in the store, where a goal and `/resume`
 *  read it, but a stop you asked for is not a failure — the words say `stopped` and how. `killed by you: stopped
 *  with /kill` reads `by you with /kill`; anything that is not a kill reads null. */
export const stoppedBy = (message: string): string | null => {
  if (endedEmpty(message)) return 'by Briefy — there was no change to review';
  // Briefy's own stop is a stop too, never a failure — and said as Briefy's: `by Briefy — its early review …`.
  if (message.startsWith(STOPPED_BY_BRIEFY)) return `by Briefy — ${message.slice(STOPPED_BY_BRIEFY.length).replace(/^:\s*/u, '').trimEnd()}`;
  if (!message.startsWith(KILLED_BY_YOU)) return null;
  const rest = message.slice(KILLED_BY_YOU.length);
  // A reason that is no way of stopping is set off: `killed by you: removed from the crew` reads `by you — removed …`.
  const why = /^:\s*(?!stopped\b)(\S[\s\S]*)$/u.exec(rest)?.[1];
  return why === undefined ? `by you${rest.replace(/^:\s*(stopped\b)?/u, ' ').trimEnd()}`.replace(/ {2,}/gu, ' ') : `by you — ${why.trimEnd()}`;
};
/** **A stop you made offers no resume** (the sixth walk, 2026-11-29: `/kill 23`, then a `Resume #23?` chip under the news
 *  of it): you ended it, so neither the news as drawn (`harness/front-wake.ts`) nor the chips (`ui/offer.ts`) name a next
 *  step. The box that asked said `/resume` takes it up (`stopResumes`), and the chat is told the same. */
export const stoppedByYou = (message: string): boolean => stoppedBy(message) !== null;
/** How stopped work is taken up again, one spelling for the stop box, the chat's news and what a stopped task left. */
export const stopResumes = (taskId = ''): string => `/resume${taskId === '' ? '' : ` ${taskId}`} goes on`;
/** **What the native Codex door says when new work is refused**: current action authority, the account's included usage, or
 *  a stop you set, or its login switched off — never a fault in the work. g185 (2026-10-28) was filed to find "the root
 *  cause" of two tasks that ended on the first. */
export const NATIVE_REFUSED = {
  authority: 'Native action authority does not permit further work.',
  usage: 'Codex says included usage is unavailable. Check ChatGPT Settings → Usage and wait for its reset, then retry. Briefy has not switched to a key or another login.',
  unread: 'Your optional Codex stop is on, but the current weekly reading is unavailable. Check Usage or switch that stop off in Settings, then retry.',
  chosen: 'You chose “Stop here” for this Codex week. Change the choice in Settings → Models → Own Codex login to keep going, or wait for the reset.',
  reached: 'Your optional Codex stop at ',
  off: 'Briefy’s own Codex login is off. Enable it in Settings and restart Briefy, then retry.',
} as const;
/** What a call of a closed worker is told. */
export const MOVED_CALL = 'this session was ended: the task goes on in the sandbox, in a new session — stop here and do nothing else';
/** A call of a session with no sandbox that got no answer from Briefy. */
export const NOT_ANSWERING = 'Briefy is not answering, so this call was not made — try it again';
/** The row of a session with no sandbox, once such a call went on without Briefy's answer. */
export const SLOW = 'Briefy is slow to answer: a call in which it finds no publish, secret or deletion goes on after half a minute without the answer';
/** The row of a session that moved as it started on text the user sent; the text follows. */
export const MAYBE_UNREAD = 'this may not have been read before the session moved to the sandbox, so send it again if you need to';
/** What became of text sent to a session whose start was given up: no program had it, or one that was closed as it started. */
export type TextFate = 'lost' | 'unread';
const FATES: Readonly<Record<TextFate, string>> = { lost: 'was not delivered', unread: 'may not have been read' };
/** That, on the row of the session, and on the row of its next start. */
export const textRow = (fate: TextFate): string => `the text sent to it ${FATES[fate]}`;
/** An opted-in stop that has no weekly reading, with the vendor's reason when its read failed. Kept a refusal by its start. */
export const nativeUnread = (reason: string | null): string => reason === null ? NATIVE_REFUSED.unread : `${NATIVE_REFUSED.unread} Codex said: ${reason}`;
/** **How a failure opens when the fault is Briefy's own**: a brief its own code could not build, no worker's fault and
 *  no check's. Said so nobody looks for it in their project, and never read as a failure of the work:
 *  g3 (the third walk, 2026-11-28) was filed in a user's repo to "find and fix the root cause" of four reviews that
 *  failed on a size check of Briefy's, spent four investigations to say so, and ended red with nothing to commit.
 *  **Never put on an error just because it was thrown**: a pause is thrown too, and is read by how it opens (`pausedBy`).
 *  A hold on a correction, thrown at a resume, was said as "a fault in Briefy…" and drawn as a failure (the fourth walk,
 *  2026-11-29). */
export const OWN_FAULT = 'a fault in Briefy, not in your work: ';
const MINUTE_MS = 60_000;
/** The usage refusal with the reset the account's own reading names, rounded up to the minute: `harness/quota.ts
 *  resetIn` reads it back, so the hold lasts to the reset, never a 5-minute retry (2026-10-30). */
export const usageUntil = (resets: number | null): string =>
  resets === null ? NATIVE_REFUSED.usage : `${NATIVE_REFUSED.usage} Try again at ${localTryAgain(Math.ceil(resets / MINUTE_MS) * MINUTE_MS)}.`;
/** A task's conclusion in a goal report and its judge's evidence: retain its failure reason, or name your stop. */
export const taskOutcome = (task: { readonly state: string; readonly summary: string }): string => {
  const by = task.state === 'failed' ? stoppedBy(task.summary) : null;
  return by === null ? `${task.state}: ${task.summary}` : `stopped ${by}`;
};
/** A task's state as its row says it: `stopped` for a kill you made — `closed` for a room's, your own CLI you closed,
 *  which read `failed` to you and to the chat (step 4, #160 #162 #164) — the store's own word for anything else. A
 *  room is the tree's `true` or the store's session id. */
export const taskWord = (task: { readonly state: string; readonly summary: string; readonly room?: boolean | string } | undefined): string => {
  if (task === undefined) return '';
  if (task.state !== 'failed' || stoppedBy(task.summary) === null) return task.state;
  return task.room === true || (typeof task.room === 'string' && task.room !== '') ? 'closed' : 'stopped';
};

/** **A finish no check ran** (row 41, 2026-10-01): the verifier's contract says it, and the task's row says it in
 *  place of `verified` — the word a gate earns. One spelling for both (R7). */
/** What a session silent past its limit says, as the leg's error: the limit it met and where its work is. The runner then
 *  goes on from that checkout in another worker (`harness/legs.ts fromCheckout`), and this is never shown; it is the
 *  task's word only when that did not happen — and it said "a checkpoint is taken and the task carries on" on a task
 *  that had failed (step 4, #173). */
const MS_PER_MIN = 60_000;
export const ranLong = (ms: number): string => `the turn ran past its ${String(Math.max(1, Math.round(ms / MS_PER_MIN)))}-minute limit and stopped there — what it changed is still in its worktree`;

export const UNGATED = 'ungated — no checks ran';
/** **A finish where only the task's own checks ran** (the read of the second build of added checks): the checks its own
 *  `.briefy.json` added beside the project's ran, and none of the project's did, so "no checks ran" stood beside a green
 *  `render-short`. Those prove the new work and never vouch for it (`harness/verify.ts gatedBy`). */
export const UNGATED_OWN = 'ungated — none of the project’s checks ran';
/** A finish of work that no check runs on, an investigation or a review: what its verdict holds is no pass. */
export const NOT_CHECKED = 'not checked — no checks run on work of this kind';
/** **A finish over red checks** (step 4, #179): the verifier refused, the judge took the report anyway (`recourse.ts`),
 *  and the row, the chat and the board said only `done`. Said beside the state wherever `UNGATED` is. */
export const acceptedOverRed = (failing: readonly string[]): string => `accepted over red checks: ${failing.join(', ')}`;
/** A finish whose only red was red the same way on the branch it lands on: still red, never said as done or a pass. */
/** What `/merge` does with work a verdict holds: its checks run again, and it lands only on green (`merge-into.ts gated`). */
export const heldMerge = (id: string): string => `/merge ${id} checks it again and lands it if green, /drop ${id} discards it`;
export const redAsBefore = (on: { readonly tests: number; readonly branch: string }): string => `still red, as before: ${plural(on.tests, 'test')} already failing on ${on.branch}`;
/** Why two red runs of one check could not be told apart (`red-since.ts`). */
export const SINCE_CUT = 'a run was cut short, so its whole output was not kept to compare';
export const SINCE_DIFFERS = 'the two runs printed different output and do not name every failure they count';
const exitWord = (code: number | null | undefined): string => (typeof code === 'number' ? `with ${String(code)}` : 'with no exit code');
export const sinceExits = (now: number | null | undefined, then: number | null | undefined): string => `the two runs printed the same, but one exited ${exitWord(now)} and the other ${exitWord(then)}`;
/** A refused check read against the commit its task began from, as the worker is told it beside what failed: the new
 *  failures apart from the old, or why the two runs could not be told apart. '' where that adds nothing. */
const sinceTold = (name: string, s: Since): string => {
  if (s.kind === 'unread') return `- ${name} was red on the commit this task began from too, and the two runs could not be told apart: ${s.why}${s.then === '' ? '' : `; the last lines it printed there:\n${s.then.split('\n').map((line) => `    ${line}`).join('\n')}`}`;
  return s.kind === 'new' && s.old.length > 0 ? `- ${name}: new since this task began: ${s.new.join(', ')}; failing before it too, and not this task's to fix: ${s.old.join(', ')}` : '';
};
/** Every such line, each on a line of its own after what failed. */
/** What a retry adds where every red left could not be told apart from the same check's red before the task: said once
 *  in the task's life (`recourse.ts unreadOnce`). */
export const UNREAD_ASK = 'Each check still red failed on the commit this task began from too, and the two runs could not be told apart; what it printed there is above. Fix only what your change caused. If none of it is yours, say so in your report and change nothing.';
/** The card such reds raise once that retry is spent: held for the user, never failed. */
export const unreadHeld = (names: readonly string[]): string => `${notToldApart(names)}; it was sent back once with both, so it waits on you`;
/** Reds not told apart from the same checks' reds on the commit the task began from, by name. */
export const notToldApart = (names: readonly string[]): string => `${names.join(', ')} failed here and on the commit this task began from, and the two runs could not be told apart`;
export const toldSince = (all: readonly { readonly name: string; readonly since: Since }[]): string => all.map((s) => sinceTold(s.name, s.since)).filter((line) => line !== '').map((line) => `\n${line}`).join('');
/** How the events of a taken refusal are worded (`recourse.ts`), one spelling with the pull request that reads them back
 *  (`pr-publication-evidence.ts`): who took it, and on what. */
export const ACCEPTED_OVER = 'accepted the report over';
export const OWNER_ACCEPTED = 'the owner accepted it';
export const SCOPED_PASSED = 'its scoped checks passed';
export const SET_ASIDE = 'aside as unrelated to the change';
/** **A task the chat chose, waiting on its card** (the glass chat, 2026-10-14): what its row says, how the card's edge knows
 *  to say `needs your ok`, and the one no-start the room draws in the accent — a park asked for, not a failure. */
export const WAITS_FOR_START = 'waits for your start';
/** **A filing whose setup outlives its answer** (front-door E1): its row, while its checks are read and its checkout made
 *  ready before its worker (`harness/preparing.ts`), and what the line that filed it is answered with meanwhile. */
export const PREPARING_ROW = 'preparing';
export const PREPARING_SAID = `${PREPARING_ROW} · setting up its checkout and checks, then its worker starts · if setup fails, you’ll see why and how to start it again`;
/** A run with no test in it (`harness/nothing-ran.ts`), as the verdict's evidence opens and the task's timeline says it. */
export const RAN_NOTHING = 'ran nothing';
/** The shell's own exits for a program it could not start (POSIX `sh`): not found, and found but not run. */
const NOT_FOUND_EXIT = 127, NOT_RUN_EXIT = 126;
export const couldNotStart = (exit: number | null | undefined): boolean => exit === NOT_FOUND_EXIT || exit === NOT_RUN_EXIT;
export const COULD_NOT_START = 'could not start: a program it runs was not found, or could not be run, from inside the sandbox (one installed with nvm, volta, asdf or Homebrew can)';
/** A run killed at its time cap (`checkLimitMs`), as the row and the task's timeline say it: no word about the work. */
export const TIMED_OUT = 'timed out';

/** **A pause, said the one way** (2026-09-22 drive, row 3). Four surfaces were each building `paused <why> —
 *  <lift>` out of the event's two halves, and the restart wrote a fifth sentence of its own on the row — so the
 *  store said "interrupted by a restart; /resume 4" while every screen that read the row said something else, or
 *  nothing. The runner, the restart and the client tree all write the line from here now, and the command that
 *  lifts it is spelled once: a task's id is all anyone needs to know to say it. */
export const resumeLift = (taskId: string): string => `/resume ${taskId}`;
export const pausedLine = (why: string, lift: string): string => `paused ${why} — ${lift}`;

/** **A line of the news for the front alone** (the first-time walk, 2026-11-28): the user's own words for a waiting goal
 *  ride the news so the front can settle what they never wrote (plan step 3), and the chat said them back to the user,
 *  pasted into the news line. A news line opening with this is the front's to read and is never drawn. */
export const FRONT_ONLY = 'for you, not to say: ';
/** The news as the chat draws it: every line but the front's own (`FRONT_ONLY`). */
export const shownNews = (text: string): string => text.split('\n').filter((line) => !line.startsWith(FRONT_ONLY)).join('\n');
/** What a restart writes on a row whose worker died with the daemon that leased it. */
export const BY_A_RESTART = 'by a restart';
/** The same, where the daemon went because the user stopped Briefy on purpose (`core/stop-mark.ts`). */
export const BY_YOUR_STOP = 'by your stop of Briefy';
/** Whether a pause is the daemon's going, whoever caused it: every reader that treats a restart's pause asks this. */
export const daemonWent = (why: string): boolean => why.startsWith(BY_A_RESTART) || why.startsWith(BY_YOUR_STOP);
/** Why a task stopped at its checkpoint while a newer Briefy waited to start (task row 128): taken up by the next daemon. */
export const FOR_AN_UPDATE = 'for an update';
/** Why a task stopped as you paused the goal it works for (`goal-pause.ts`), before that goal's id. */
export const WITH_GOAL = 'with goal';
/** Why a task whose agent run was never confirmed ended is held (`reopen.ts claimPause`): its attempt stands as it was. */
export const CLAIM_HELD = 'because an earlier agent run of it was never confirmed ended, and another could do its work twice';
/** A run that found another run's correction still open on its task. A resume starts it over (`retry-limits.ts`). */
export const CORRECTION_HELD = 'as an earlier run of it had not closed';
/** What a pause ends with. The last two are on rows written while a resume could be refused: still read as pauses. */
export const PAUSE_END = '/resume to continue';
export const PAUSE_ENDS: readonly string[] = [PAUSE_END, 'ask for the work again: it is filed as a new task', 'only your own new request continues it'];
/** A correction asked for past the task's allowance (`retry-limits.ts grantRefusal`). */
export const RETRIES_SPENT = 'no fix attempts are left';
/** A pause's lift as the news says it: a resume is what carries it on; any other lift says what to do itself. */
export const liftSaid = (lift: string): string => (lift.startsWith('/resume') ? `${lift} carries on` : lift);
/** How a task's checks end it: held with the evidence unresolved (`recourse.ts`), or refused (`verify.ts`). */
export const CHECKS_HELD = 'held: ';
export const CHECKS_REFUSED = 'verifier: ';
/** A row its checks ended, by its summary. */
export function endedAtChecks(summary: string): boolean {
  return summary.startsWith(CHECKS_HELD) || summary.startsWith(CHECKS_REFUSED);
}
/** What a task that stopped on a contradiction in its own brief is called, on its row and everywhere it is read. */
export const CONFLICT_WORD = 'conflict';
/** How a goal says on a task's row that it settled that task's conflict (`goal-block.ts`): the word its resume carries. */
const CONFLICT_SETTLED = `${CONFLICT_WORD} settled by `;
const SETTLED_BY = ': ';
export const conflictSettled = (by: string, answer: string): string => `${CONFLICT_SETTLED}${by}${SETTLED_BY}${answer}`;
/** A permission card's answers, and the key that takes each on every surface that answers one (`ui/card-model.ts`). */
export const PERMISSION_KEYS: Readonly<Record<string, string>> = { allow: 'y', session: 'r', project: 'a', always: 'a', deny: 'n' };
/** **Which of a card's own answers a typed line is**: an option's exact text, or the key that takes it. Any other line
 *  is the person's own words and none of the card's answers, however much it reads like one. */
export const optionSaid = (text: string, options: readonly string[], keys: Readonly<Record<string, string>> = {}): string | undefined => {
  const said = text.trim();
  return options.find((o) => o === said || keys[o] === said);
};

/** Words without their markdown (task row 107): a card is no renderer, and `**The …` stood raw on one. */
export const unmarked = (text: string): string => text.replace(/\*\*|__|`/gu, '');

const wordsIn = (line: string): ReadonlySet<string> => new Set(line.toLowerCase().split(/\W+/u).filter((w) => w !== ''));
/** How alike two lines are: the share of words they have in common, over the shorter: a page's line changed between
 *  two sessions (`session-diff.ts`). Never which plan task a line is — shared words are not one task (`plan-doc.ts`). */
export const alike = (a: string, b: string): number => {
  const wa = wordsIn(a);
  const wb = wordsIn(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared / Math.min(wa.size, wb.size);
};

/** What a card marked `cliOwn` says of who asks, on every screen that draws one. */
/** Who did what a command the chat's CLI began on its own did, in the words every screen uses for it. */
export const CLI_OWN_WORK = 'the chat’s own reminder or background work';
export const CLI_OWN_ASKS = `Asked by ${CLI_OWN_WORK}, not by your line.`;

/** A finding as the words about a change nobody asked for read it. */
type Marked = { readonly path: string; readonly line: number; readonly severity?: string; readonly claim: string; readonly unasked?: string | undefined; readonly effect?: string | undefined; readonly superseded?: string | undefined; readonly fixed?: string | undefined };
const UNASKED_SHOWN = 3;
/** The findings that change behaviour nobody asked for (`workers/report.ts UNASKED_MARK`). */
export const changesUnasked = <F extends Marked>(findings: readonly F[]): readonly F[] => findings.filter((f) => f.unasked === 'changes-behaviour' && f.superseded === undefined && f.fixed === undefined);
/** **What changed that nobody asked for, said whole and first**, never folded into a count: each with its place and its
 *  effect, or its claim, unconfirmed, where its reviewer named no input; past three, the cut said, with the command that
 *  shows them all and starts nothing. '' for none. */
export const unaskedSaid = (findings: readonly Marked[], taskId: string): string => {
  const changed = changesUnasked(findings);
  const each = changed.slice(0, UNASKED_SHOWN).map((f) => `${f.path === '' ? 'the whole change' : `${f.path}:${String(f.line)}`} — ${(f.effect ?? '').trim() === '' ? `unconfirmed, as its reviewer named no input: ${f.claim}` : (f.effect ?? '')}`);
  const more = changed.length > UNASKED_SHOWN ? ` · ${String(changed.length - UNASKED_SHOWN)} more — /report ${taskId} shows them all` : '';
  return changed.length === 0 ? '' : `changes behaviour nobody asked for: ${each.join(' · ')}${more}`;
};
/** The rest of a verdict's findings, counted from its whole count: a note said whole above is not counted again. An
 *  event stored without `found` whose list is full gives only a floor, said as one. '' for none. */
export const notesSaid = (e: { readonly findings: readonly Marked[]; readonly found?: number | undefined }, blocking: number): string => {
  const floor = e.found === undefined && e.findings.length >= REVIEW.findingsShown, left = (e.found ?? e.findings.length) - blocking - changesUnasked(e.findings).filter((f) => f.severity === 'nit').length;
  return left <= 0 ? '' : ` · ${floor ? 'at least ' : ''}${plural(left, 'note')}`;
};
/** …on a take, with the one way back that holds today: `^Z`, while the merge is the newest thing done. */
export const unaskedTaken = (findings: readonly Marked[], taskId: string): string => { const said = unaskedSaid(findings, taskId); return said === '' ? '' : `${said} · ^Z takes the merge back while it is the newest thing done`; };

/** A finished row from before a start, said on the row (`harness/disposition.ts resumeFinished`): never taken by itself. */
export const finishedBefore = (id: string, ahead = ''): string => `finished earlier, and full-auto does not take it on its own — ${ahead === '' ? `/merge ${id} lands it,` : `${ahead} ·`} /diff ${id} reads it`;
/** What `/merge` would meet where its last try was red on the same two commits (`harness/land-fix.ts conflictsAhead`). */
export const redAgain = (id: string, checks: readonly string[]): string => `the last try was red on these same two commits: ${checks.join(', ')} — /merge ${id} tries it again`;
/** How many rows the one line of news for all of them names. */
const FINISHED_NAMED = 10;
/** …and the one line of news for all of them. */
export const finishedBeforeNews = (ids: readonly string[], met = 0): string => {
  const one = ids.length === 1, cut = ids.length > FINISHED_NAMED ? ` ${shownOf({ shown: FINISHED_NAMED, total: ids.length, unit: 'tasks', more: 'the board lists them all' })}` : '';
  return `${String(ids.length)} finished ${one ? 'task' : 'tasks'} from earlier ${one ? 'is' : 'are'} not taken on ${one ? 'its' : 'their'} own · #${ids.slice(0, FINISHED_NAMED).join(', #')}${cut} — ${met === ids.length ? 'each row says what /merge meets' : '/merge N lands one'}`;
};

/** The fix that settles a landing's conflict now (`harness/land-fix.ts nextFix`). */
export type NextFix = { readonly kind: 'going'; readonly id: string } | { readonly kind: 'file' | 'yours' };
/** How many of a conflict's paths its line names before it counts the rest. */
const CONFLICT_SHOWN = 8;
export const conflictPaths = (files: readonly string[]): string => `${files.slice(0, CONFLICT_SHOWN).join(', ')}${files.length > CONFLICT_SHOWN ? ` and ${String(files.length - CONFLICT_SHOWN)} more` : ''}`;
/** Who settles the conflict, in the words the refusal ends on. */
export const settledBy = (row: { readonly id: string; readonly kind: 'task' | 'goal'; readonly branch: string }, onto: string, next: NextFix): string => {
  if (next.kind !== 'going') return `it is yours: \`git merge ${row.branch}\` in your checkout and keep both sides — /diff ${row.id} reads it`;
  // The command closes the line, so the chat's chip is the fix's merge, never the refused one (the sixth walk, 2026-11-29).
  const lands = row.kind === 'goal' ? `; goal ${row.id} checks itself again, then /merge ${row.id}` : ` — /merge ${next.id} lands both once it is checked and reviewed`;
  return `task #${next.id} brings ${onto} into it and keeps both sides${lands}`;
};
