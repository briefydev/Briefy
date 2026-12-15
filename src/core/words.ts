// The wording every surface shares. Small on purpose: a rule about English, not about a screen.
import { remembered } from './remembered.js';
import { localTryAgain } from './time.js';

/** The lines of a text that say something. A blank row is not a line anyone reads, and two surfaces that count
 *  lines — what a repo's git output amounts to, what a reply costs the reader — must not disagree about it. */
export const saidLines = (text: string): readonly string[] => text.split('\n').filter((l) => l.trim() !== '');

/** **Whether a line asks** (row 41): a question mark, "whether", not knowing, a request for an answer, or a head that
 *  asks — a question word, or a verb turned before its subject ("should we …", "is it …"). A worker writes "None — …",
 *  "n/a" or a note of what it assumed among its open questions, and each was a card its next leg waited on; one
 *  reading for the card (`answers.ts`) and for the rule that asks, which is never leave (`rules.ts`). */
const ASKING = /[?？؟]|\b(?:whether|not\s+sure|unsure|unclear|undecided)\b/iu;
const ASKS_FIRST = /^[^\p{L}]*(?:who|whom|whose|what|when|where|which|why|how|confirm|clarify|decide|choose|(?:should|shall|can|could|would|will|do|does|did|is|are|was|were|may|might|must|has|have|had)\s+(?:i|we|you|they|it|he|she|there|this|that|these|those|the|a|an|any|our|my|your|their|its))\b/iu;
export const asks = (line: string): boolean => ASKING.test(line) || ASKS_FIRST.test(line);

/** **Where a line says it holds** (task rows 91, 93): this project, every project, or the team — the words leading it
 *  ("in this project, never …", "for the team: …") or ending it ("never … in this repo", "… in every project").
 *  `this` is required for here: "in the repo" names what a rule is about as often as where it holds. One reading for
 *  the router, which must see a rule past the lead; for the grammar, which matches the rule without the tail ("master in
 *  this" matched no merge); for the curator, which keeps the line where it was said to hold; and for the hint under the
 *  composer, which says it before Enter. Each tail opens on one character, so no position is scanned twice. */
export type Where = 'here' | 'everywhere' | 'team';
const HERE = String.raw`(?:in|for|on)\s+this\s+(?:repo|repository|project)`;
const EVERY = String.raw`(?:(?:in|for|on|across)\s+(?:every|all(?:\s+(?:of\s+)?my)?)\s+(?:repos?|repositories|projects?)|everywhere)`;
const TEAM = String.raw`for\s+(?:the|my|our)\s+(?:whole\s+)?team`;
const leads = (place: string): RegExp => new RegExp(String.raw`^${place}(?:\s*[,:;—–-]\s*|\s+)`, 'iu');
const ends = (place: string): RegExp => new RegExp(String.raw`(?:^|[\s,;:—–-])${place}[\s.!]*$`, 'iu');
const PLACES: readonly { readonly where: Where; readonly lead: RegExp; readonly end: RegExp }[] = [
  { where: 'here', lead: leads(String.raw`(?:only\s+)?${HERE}`), end: ends(String.raw`(?:only\s+)?${HERE}(?:\s+only)?`) },
  { where: 'everywhere', lead: leads(EVERY), end: ends(EVERY) },
  { where: 'team', lead: leads(TEAM), end: ends(TEAM) },
];
const STOP_ENDS = /[,:;—–-]$/u;

/** A line without the words that say where it holds, and where they said; `where` is null when it said nowhere. */
export const whereSaid = (text: string): { readonly line: string; readonly where: Where | null } => {
  const said = text.trim();
  for (const place of PLACES) {
    const led = said.replace(place.lead, '');
    const end = place.end.exec(led);
    const line = end === null ? led : led.slice(0, end.index).trimEnd().replace(STOP_ENDS, '').trimEnd();
    if (line !== said) return { line, where: place.where };
  }
  return { line: said, where: null };
};

/** `1 file` · `3 files`. The number is stringified here so a caller never has to, and so the two surfaces that
 *  count things cannot drift apart on how they say it. */
export const plural = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

const KB = 1024;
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
/** **An agent's switch on its way** (task row 122; the owner: "if it takes some time while switching … show something
 *  like progressbar"): each step's row line opens with the one word and says how far it is — `switching · 2/3 · carrying
 *  the chat over` — so the switch's box draws its bar off the row, and a client that attaches mid-switch reads it too. The
 *  last step lasts until the CLI it went to is up, when its own reading takes the row. */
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
 *  answer used to write over the one line that said so, and the bar and the sidebar went back to `working` over a CLI
 *  that was gone (the owner's screenshot, 2026-10-01). */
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
/** **A stop Briefy made itself is never said as yours** (g305, 2026-12-04): an early review no longer wanted read
 *  "killed by you" on a run where the owner stopped nothing. Such a stop's reason opens with this, and so does the
 *  task's ending (`stopWords`). */
export const STOPPED_BY_BRIEFY = 'stopped by Briefy';
/** What a stopped task ends with: its reason where Briefy made the stop, else the words a stop you made ends with. */
export const stopWords = (reason: string | undefined, yours: string): string => (reason?.startsWith(STOPPED_BY_BRIEFY) === true ? reason : yours);
/** Where a verdict's must-fix go when the writer's own session takes them (`task.reviewed` `inSession`), as the news
 *  tells the front (`harness/front-wake.ts reviewedLine`); the room's row leaves it to the session's own line. */
export const OWN_SESSION = 'its own session takes them';

/** What a command still running when it is answered says it is (`harness/front-actions.ts takenLine`): nothing it did
 *  yet can be taken back, so no corner offers `^Z` over it (`engine/say.ts cornerSaid`). */
export const TAKEN = 'accepted · its checks run now, and the result appears here when they finish';
/** A kill you made, as a person reads it (T66 row 2): the row stays `failed` in the store, where a goal and `/resume`
 *  read it, but a stop you asked for is not a failure — the words say `stopped` and how. `killed by you: stopped
 *  with /kill` reads `by you with /kill`; anything that is not a kill reads null. */
export const stoppedBy = (message: string): string | null => {
  // Briefy's own stop is a stop too, never a failure — and said as Briefy's: `by Briefy — its early review …`.
  if (message.startsWith(STOPPED_BY_BRIEFY)) return `by Briefy — ${message.slice(STOPPED_BY_BRIEFY.length).replace(/^:\s*/u, '').trimEnd()}`;
  if (!message.startsWith(KILLED_BY_YOU)) return null;
  const rest = message.slice(KILLED_BY_YOU.length);
  // A reason that is no way of stopping is set off: `killed by you: removed from the crew` reads `by you — removed …`.
  const why = /^:\s*(?!stopped\b)(\S[\s\S]*)$/u.exec(rest)?.[1];
  return why === undefined ? `by you${rest.replace(/^:\s*(stopped\b)?/u, ' ').trimEnd()}`.replace(/ {2,}/gu, ' ') : `by you — ${why.trimEnd()}`;
};
/** **A stop you made offers no resume** (the sixth walk, 2026-11-29: `/kill 23`, then a `Resume #23?` chip under the news
 *  of it): you ended it, so neither the news (`harness/front-wake.ts`) nor the chips (`ui/offer.ts`) name a next step.
 *  `/resume N`, typed, still takes it up. */
export const stoppedByYou = (message: string): boolean => stoppedBy(message) !== null;
/** **What the native Codex door says when new work is refused**: current action authority, the account's included usage, or
 *  a stop you set, or its login switched off — never a fault in the work. g185 (2026-10-28) was filed to find "the root
 *  cause" of two tasks that ended on the first; a failure that begins with one of these is never one (`root-cause.ts`). */
export const NATIVE_REFUSED = {
  authority: 'Native action authority does not permit further work.',
  usage: 'Codex says included usage is unavailable. Check ChatGPT Settings → Usage and wait for its reset, then retry. Briefy has not switched to a key or another login.',
  unread: 'Your optional Codex stop is on, but the current weekly reading is unavailable. Check Usage or switch that stop off in Settings, then retry.',
  chosen: 'You chose “Stop here” for this Codex week. Change the choice in Settings → Models → Own Codex login to keep going, or wait for the reset.',
  reached: 'Your optional Codex stop at ',
  off: 'Briefy’s own Codex login is off. Enable it in Settings and restart Briefy, then retry.',
} as const;
/** An opted-in stop that has no weekly reading, with the vendor's reason when its read failed. Kept a refusal by its start. */
export const nativeUnread = (reason: string | null): string => reason === null ? NATIVE_REFUSED.unread : `${NATIVE_REFUSED.unread} Codex said: ${reason}`;
export const nativeRefused = (message: string): boolean => Object.values(NATIVE_REFUSED).some((said) => message.startsWith(said));
/** **How a failure opens when the fault is Briefy's own**: a brief its own code could not build, no worker's fault and
 *  no check's. Said so nobody looks for it in their project, and never read as a failure of the work (`root-cause.ts`):
 *  g3 (the third walk, 2026-11-28) was filed in a user's repo to "find and fix the root cause" of four reviews that
 *  failed on a size check of Briefy's, spent four investigations to say so, and ended red with nothing to commit.
 *  **Never put on an error just because it was thrown**: a pause is thrown too, and is read by how it opens (`pausedBy`).
 *  A hold on a correction, thrown at a resume, was said as "a fault in Briefy…" and drawn as a failure (the fourth walk,
 *  2026-11-29). */
export const OWN_FAULT = 'a fault in Briefy, not in your work: ';
export const ownFault = (message: string): boolean => message.startsWith(OWN_FAULT);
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

/** The verifier's check on the tester's files (P10): the verifier names it, and `/decisions` and a finished task's
 *  line find its verdict by it — one spelling, here, where the client can read it without the verifier's git (R7). */
export const TESTS_KEPT = 'the tester’s tests';

/** **A finish no check ran** (row 41, 2026-10-01): the verifier's contract says it, and the task's row says it in
 *  place of `verified` — the word a gate earns. One spelling for both (R7). */
/** What a session silent past its limit says, as the leg's error: the limit it met and where its work is. The runner then
 *  goes on from that checkout in a fresh session (`harness/legs.ts fromCheckout`), and this is never shown; it is the
 *  task's word only when that did not happen — and it said "a checkpoint is taken and the task carries on" on a task
 *  that had failed (step 4, #173). */
const MS_PER_MIN = 60_000;
export const ranLong = (ms: number): string => `the turn ran past its ${String(Math.max(1, Math.round(ms / MS_PER_MIN)))}-minute limit and stopped there — what it changed is still in its worktree`;

export const UNGATED = 'ungated — no checks ran';
/** **A finish where only the task's own checks ran** (the read of the second build of added checks): the checks its own
 *  `.briefy.json` added beside the project's ran, and none of the project's did, so "no checks ran" stood beside a green
 *  `render-short`. Those prove the new work and never vouch for it (`harness/verify.ts gatedBy`). */
export const UNGATED_OWN = 'ungated — none of the project’s checks ran';
/** **A finish over red checks** (step 4, #179): the verifier refused, the judge took the report anyway (`recourse.ts`),
 *  and the row, the chat and the board said only `done`. Said beside the state wherever `UNGATED` is. */
export const acceptedOverRed = (failing: readonly string[]): string => `accepted over red checks: ${failing.join(', ')}`;
/** **A finish whose only red is a test already failing on the branch it lands on** (the third 17-job matrix, 2026-11-30):
 *  the throw-probe found every case the change fails failing the same way on the base (`throw-probe.ts based`), and the
 *  screen still said "not done" and "accepted over red checks". It is said as what it is, the base's failures apart. */
export const passedApartFromBase = (on: { readonly tests: number; readonly branch: string }): string => `passed apart from ${plural(on.tests, 'test')} already failing on ${on.branch}`;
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
/** Why a task stopped at its checkpoint while a newer Briefy waited to start (task row 128): taken up by the next daemon. */
export const FOR_AN_UPDATE = 'for an update';
/** Why a task stopped as you paused the goal it works for (`goal-pause.ts`), before that goal's id. */
export const WITH_GOAL = 'with goal';
/** Why a task whose agent run was never confirmed ended is held (`reopen.ts claimPause`): its attempt stands as it was. */
export const CLAIM_HELD = 'because an earlier agent run of it was never confirmed ended, and another could do its work twice';
/** What a resume refused for good says (`retry-limits.ts resumeBar`): no record of the work lets a run take it up. */
export const CANNOT_GO_ON = 'nothing can carry it on from where it stopped';
/** A correction whose outcome no record settles (`retry-limits.ts`): no resume takes it up, so its pause never names one.
 *  **In words a person can act on** (the fourth walk, 2026-11-29): it read "Correction outcome or remaining allowance is
 *  unresolved; ordinary resume cannot replenish it. — only your own new request carries on", a "Resume?" stood under it,
 *  and the chat, asked to carry on, resumed the task and said so while nothing ran. After `paused `, as the news says it. */
export const CORRECTION_HELD = `as ${CANNOT_GO_ON}`;
/** What does carry such work on: the same ask, made again, is a task of its own with an allowance of its own. */
export const ASK_AGAIN = 'ask for the work again: it is filed as a new task';
/** The hold as rows written before these words said it: still read as the hold it is. */
const CORRECTION_HELD_ONCE = 'Correction outcome or remaining allowance is unresolved; ordinary resume cannot replenish it.';
/** Whether a pause's why is that hold itself, in either words: a pause that leaves the attempt as it was. */
export const correctionHeld = (why: string): boolean => why.startsWith(CORRECTION_HELD) || why.startsWith(CORRECTION_HELD_ONCE);
export const PAUSE_ENDS: readonly string[] = ['/resume to continue', ASK_AGAIN, 'only your own new request continues it'];
export const pauseLift = (why: string, taskId: string): string => (noResume(why) ? ASK_AGAIN : resumeLift(taskId));
export const pauseEnd = (why: string): string => (noResume(why) ? ASK_AGAIN : '/resume to continue');
/** A start that stayed silent through every try it had: the allowance for those is spent, and no resume gives it back
 *  (it read "…allowance is exhausted; /resume to continue", and that resume was held at once). */
export const STARTUP_SPENT = 'no start attempts are left';
/** A start whose correction was granted, then ended before any record settled it (`retry-limits.ts endedStartup`). */
export const STARTUP_UNSETTLED = 'its last start ended before Briefy could tell whether it worked';
/** A correction asked for past the task's allowance (`retry-limits.ts grantRefusal`). */
export const RETRIES_SPENT = 'no fix attempts are left';
/** These holds as rows written before the words above said them: still read as the holds they are. */
const SAID_ONCE: readonly string[] = [CORRECTION_HELD_ONCE, 'remaining startup correction allowance is exhausted', 'startup correction outcome remains unresolved', 'the task correction retries are spent'];
const NO_RESUME_SAID: readonly string[] = [CORRECTION_HELD, STARTUP_SPENT, STARTUP_UNSETTLED, RETRIES_SPENT, ...SAID_ONCE];
/** Whether a pause's own words — its why, or the row's summary that holds it — say that no resume carries it on. */
export function noResume(said: string): boolean {
  return NO_RESUME_SAID.some((words) => said.includes(words));
}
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
/** **A row that ended waiting on your word**: its checks ended it, or it named a conflict nobody settled. Its refused
 *  report is unsettled on record, so a resume with no words is never admitted (`retry-limits.ts resumeBar`) — the screen
 *  offers none — and one with your words is the answer its card waited for (`answerHeld`). */
export function awaitsYourWord(summary: string): boolean {
  return endedAtChecks(summary) || summary.startsWith(`${CONFLICT_WORD}: `);
}
/** How a goal says on a task's row that it settled that task's conflict (`goal-block.ts`): the word its resume carries. */
const CONFLICT_SETTLED = `${CONFLICT_WORD} settled by `;
const SETTLED_BY = ': ';
export const conflictSettled = (by: string, answer: string): string => `${CONFLICT_SETTLED}${by}${SETTLED_BY}${answer}`;
export function settledByGoal(summary: string): boolean {
  return summary.startsWith(CONFLICT_SETTLED);
}
/** The answer such a row gives, after who gave it: '' for any other row. */
export const settledAnswer = (summary: string): string => {
  const at = settledByGoal(summary) ? summary.indexOf(SETTLED_BY, CONFLICT_SETTLED.length) : -1;
  return at < 0 ? '' : summary.slice(at + SETTLED_BY.length).trim();
};
/** The resume the owner's own words make, as a line to fill in. */
export const resumeWith = (taskId: string): string => `/resume ${taskId} <what holds>`;
/** **What a stopped row's own words say a resume of it needs**, one reading for every screen that offers one (the fourth
 *  walk, 2026-11-29: the board's `try again`, the bar and the shell each named a bare `/resume` the door refused):
 *  `word` where it ended waiting on yours, `none` where no resume carries it on, null where a plain one may. The daemon's
 *  doors read the attempt itself (`retry-limits.ts resumeBar`); a screen has the row alone. */
export const resumeHold = (summary: string): 'word' | 'none' | null => (awaitsYourWord(summary) ? 'word' : noResume(summary) ? 'none' : null);
/** The line that carries a stopped row on, as that reading says it. */
export const resumeNext = (taskId: string, summary: string): string => {
  const hold = resumeHold(summary);
  return hold === 'word' ? resumeWith(taskId) : hold === 'none' ? ASK_AGAIN : resumeLift(taskId);
};
/** What carries a goal on past a step no resume carries on: the command that lets it go without the step, and the ask. */
export const goOnWithout = (command: string, taskId: string): string => `${command} ${taskId} lets the goal go on without it, and asking for the work again redoes it`;

/** **A bare yes or no, typed on a card** (an allow/deny card read a typed `y` as a refusal): the words alone, in any case,
 *  with any trailing punctuation. Anything longer is the person's own sentence, and the card reads it as theirs. */
export const YES_WORDS: readonly string[] = ['y', 'yes', 'ok', 'okay', 'sure', 'allow it', 'go ahead'];
export const NO_WORDS: readonly string[] = ['n', 'no', 'nope'];
const PUNCT = /\p{P}/u;
const bareOf = (text: string): string => {
  let said = text.trim();
  while (said !== '' && PUNCT.test(said.slice(-1))) said = said.slice(0, -1).trimEnd();
  return said.split(/\s+/u).join(' ').toLowerCase();
};
/** Whether a text says one of `words` and nothing else: `Yes.` says `yes`; `no, use the worktree` says none of them. */
export const saysOnly = (text: string, words: readonly string[]): boolean => words.includes(bareOf(text));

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

/** A request that asks for a pull request: "open a PR", "and create the pull request", "A PR is open with the change" —
 *  never one that refuses it, "never open a PR", "don't make a pull request". */
const ASKS_PR = /\b(?:open|opens|opening|create|make|raise|file|send|submit)\s+(?:(?:a|an|the|its|this|one|new|draft)\s+)*(?:PR|pull request)\b|\b(?:PR|pull request) is (?:open|opened|up)\b/giu;
const REFUSES = /\b(?:never|not|don['’]?t|dont|no|without)\b[^.\n]{0,24}$/iu;
/** How far before an ask a refusal of it is looked for. */
const REFUSED_WITHIN = 40;
export const asksForPr = remembered((request: string): boolean =>
  [...request.matchAll(ASKS_PR)].some((m) => !REFUSES.test(request.slice(Math.max(0, m.index - REFUSED_WITHIN), m.index))));
